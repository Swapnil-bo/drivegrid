import type { Interview, InterviewStatus } from '@drivegrid/shared';
import type pg from 'pg';
import { appendDriveEvent } from '../../db/events.ts';
import { pool } from '../../db/pool.ts';
import { ConflictError, NotFoundError, VersionConflictError } from '../../http/errors.ts';
import type { SessionUser } from '../auth/sessions.ts';
import { INTERVIEW_COLUMNS, toInterview, writeAudit, type InterviewRow } from './repository.ts';

/** Only these may change time, panel or room. */
export const MOVABLE: readonly InterviewStatus[] = ['scheduled', 'checked_in'];

/** The drive of these interviews. Missing or another college's both answer 404. */
export async function driveOfInterviews(user: SessionUser, ids: string[]): Promise<string> {
  const { rows } = await pool.query<{ driveId: string }>(
    `SELECT i.drive_id AS "driveId" FROM interviews i
       JOIN drives d ON d.id = i.drive_id JOIN colleges g ON g.id = d.college_id
      WHERE i.id = ANY($1::uuid[]) AND g.domain = $2`,
    [ids, user.collegeDomain],
  );
  const driveId = rows[0]?.driveId;
  if (!driveId || rows.length !== ids.length) throw new NotFoundError('No such interview.');
  if (rows.some((row) => row.driveId !== driveId)) {
    throw new ConflictError('Both interviews must be in the same drive.');
  }
  return driveId;
}

/** Locks in id order, so two swaps of the same pair cannot deadlock each other. */
export async function lockInterviews(client: pg.PoolClient, driveId: string, ids: string[]): Promise<Interview[]> {
  const drive = await client.query<{ status: string }>('SELECT status FROM drives WHERE id = $1', [driveId]);
  const status = drive.rows[0]?.status;
  if (status === 'completed' || status === 'cancelled') throw new ConflictError(`This drive is ${status}.`);

  const { rows } = await client.query<InterviewRow>(
    `SELECT ${INTERVIEW_COLUMNS} FROM interviews i WHERE i.id = ANY($1::uuid[]) ORDER BY i.id ASC FOR UPDATE`,
    [ids],
  );
  return rows.map(toInterview);
}

export function assertVersion(interview: Interview, expected: number): void {
  if (interview.version !== expected) {
    throw new VersionConflictError({ interviewId: interview.id, currentVersion: interview.version });
  }
}

export async function saveInterview(client: pg.PoolClient, next: Interview): Promise<Interview> {
  const { rows } = await client.query<InterviewRow>(
    `UPDATE interviews AS i
        SET during = tstzrange($3, $4, '[)'), panel_id = $5, room_id = $6, status = $7, version = i.version + 1
      WHERE i.id = $1 AND i.version = $2
      RETURNING ${INTERVIEW_COLUMNS}`,
    [next.id, next.version, next.slot.startsAt, next.slot.endsAt, next.panelId, next.roomId, next.status],
  );
  if (!rows[0]) throw new VersionConflictError();
  return toInterview(rows[0]);
}

/** The audit row and the ordered event, in the caller's transaction. */
export async function recordChange(
  client: pg.PoolClient,
  actorId: string,
  action: 'interview.updated' | 'interview.swapped',
  before: Interview,
  after: Interview,
): Promise<void> {
  const { driveId, id, version, companyId, studentId, panelId } = after;
  await writeAudit(client, { driveId, actorId, action, interviewId: id, before, after });
  // previousPanelId lets fanout tell the panel that lost the interview.
  await appendDriveEvent(client, driveId, actorId, action, {
    id,
    version,
    companyId,
    studentId,
    panelId,
    previousPanelId: before.panelId,
  });
}
