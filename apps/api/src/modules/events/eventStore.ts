import type { Interview } from '@drivegrid/shared';
import type pg from 'pg';
import { afterCommit } from '../../db/pool.ts';
import { NotFoundError } from '../../http/errors.ts';
import { publishDriveEvent } from './bus.ts';

export interface NewDriveEvent {
  driveId: string;
  actorId: string;
  type: string;
  /** Will be streamed to clients, so never put emails or tokens in it. */
  payload: Record<string, unknown>;
  targetStudentIds?: string[];
}

export interface DriveEvent extends Required<NewDriveEvent> {
  seq: number;
  at: string;
}

/**
 * Appends to the drive's ordered log inside the caller's transaction, and publishes once that
 * transaction commits. Updating the counter locks the drive row until then, so sequence numbers
 * never skip, and event N is never visible before N-1.
 */
export async function appendDriveEvent(client: pg.PoolClient, input: NewDriveEvent): Promise<DriveEvent> {
  const { driveId, actorId, type, payload, targetStudentIds = [] } = input;
  const counter = await client.query<{ seq: number }>(
    'UPDATE drives SET last_event_seq = last_event_seq + 1 WHERE id = $1 RETURNING last_event_seq AS seq',
    [driveId],
  );
  const seq = counter.rows[0]?.seq;
  if (seq === undefined) throw new NotFoundError('No such drive.');

  const inserted = await client.query<{ at: Date }>(
    `INSERT INTO drive_events (drive_id, seq, actor_id, type, payload, target_student_ids)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING at`,
    [driveId, seq, actorId, type, payload, targetStudentIds],
  );
  const at = inserted.rows[0]!.at.toISOString();
  const event: DriveEvent = { driveId, seq, actorId, type, payload, targetStudentIds, at };
  afterCommit(client, () => publishDriveEvent(event));
  return event;
}

export type InterviewEventType =
  | 'INTERVIEW_CREATED'
  | 'INTERVIEW_UPDATED'
  | 'INTERVIEW_CANCELLED'
  | 'INTERVIEWS_SWAPPED';

/** One event per action. A swap lists both interviews, so the stream must trim it per viewer. */
export function appendInterviewEvent(
  client: pg.PoolClient,
  actorId: string,
  type: InterviewEventType,
  changes: { before?: Interview; after: Interview }[],
): Promise<DriveEvent> {
  return appendDriveEvent(client, {
    driveId: changes[0]!.after.driveId,
    actorId,
    type,
    payload: {
      interviews: changes.map(({ before, after }) => ({
        id: after.id,
        version: after.version,
        companyId: after.companyId,
        studentId: after.studentId,
        panelId: after.panelId,
        // Lets the panel that lost the interview hear about it.
        previousPanelId: before?.panelId ?? after.panelId,
      })),
    },
    targetStudentIds: [...new Set(changes.map(({ after }) => after.studentId))],
  });
}
