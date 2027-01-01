import type { Interview, InterviewStatus, UpdateInterviewInput } from '@drivegrid/shared';
import type pg from 'pg';
import { driveTransaction } from '../../db/pool.ts';
import { ConflictError, NotFoundError } from '../../http/errors.ts';
import type { SessionUser } from '../auth/sessions.ts';
import { appendInterviewEvent } from '../events/eventStore.ts';
import { assertVersion, driveOfInterviews, auditChange, lockInterviews, MOVABLE, saveInterview } from './mutation.ts';
import { assertPlacement } from './placement.ts';
import { withClashDiagnostics } from './repository.ts';

const NEXT: Record<InterviewStatus, readonly InterviewStatus[]> = {
  scheduled: ['checked_in', 'in_progress', 'no_show', 'cancelled'],
  checked_in: ['in_progress', 'no_show', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  no_show: ['cancelled'],
  cancelled: [],
};

/** Cancelling or a no-show puts the student back in the queue, unless they already have another booking. */
async function syncShortlist(client: pg.PoolClient, { roundId, studentId, status }: Interview): Promise<void> {
  if (status === 'completed') {
    await client.query(`UPDATE shortlists SET status = 'completed' WHERE round_id = $1 AND student_id = $2`, [
      roundId,
      studentId,
    ]);
  } else if (status === 'cancelled' || status === 'no_show') {
    await client.query(
      `UPDATE shortlists SET status = 'pending'
        WHERE round_id = $1 AND student_id = $2 AND status = 'scheduled'
          AND NOT EXISTS (SELECT 1 FROM interviews
                           WHERE round_id = $1 AND student_id = $2 AND status NOT IN ('cancelled', 'no_show'))`,
      [roundId, studentId],
    );
  }
}

export async function updateInterview(
  user: SessionUser,
  interviewId: string,
  version: number,
  input: UpdateInterviewInput,
): Promise<Interview> {
  const driveId = await driveOfInterviews(user, [interviewId]);

  return driveTransaction(driveId, async (client) => {
    const [before] = await lockInterviews(client, driveId, [interviewId]);
    if (!before) throw new NotFoundError('No such interview.');
    assertVersion(before, version);

    const status = input.status ?? before.status;
    if (status !== before.status && !NEXT[before.status].includes(status)) {
      throw new ConflictError(`A ${before.status} interview cannot become ${status}.`);
    }
    const next: Interview = {
      ...before,
      status,
      panelId: input.panelId ?? before.panelId,
      roomId: input.roomId ?? before.roomId,
      slot: input.startsAt && input.endsAt ? { startsAt: input.startsAt, endsAt: input.endsAt } : before.slot,
    };

    const moved = Boolean(input.startsAt || input.panelId || input.roomId);
    if (moved) {
      if (!MOVABLE.includes(before.status)) throw new ConflictError(`A ${before.status} interview cannot be moved.`);
      await assertPlacement(client, { ...next, ...next.slot });
    }

    const after = await withClashDiagnostics(
      client,
      [{ ...next, ...next.slot, interviewId }],
      () => saveInterview(client, next),
    );
    await syncShortlist(client, after);
    await auditChange(client, user.id, 'interview.updated', before, after);
    const cancelled = after.status === 'cancelled' && before.status !== 'cancelled';
    const type = cancelled ? 'INTERVIEW_CANCELLED' : 'INTERVIEW_UPDATED';
    await appendInterviewEvent(client, user.id, type, [{ before, after }]);
    return after;
  });
}
