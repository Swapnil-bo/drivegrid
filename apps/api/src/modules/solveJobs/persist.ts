import { driveTransaction } from '../../db/pool.ts';
import { toClashError } from '../../db/pgErrors.ts';
import { appendDriveEvent } from '../events/eventStore.ts';
import { one } from '../drives/changeDrive.ts';
import type { SolveResult } from '../solver/types.ts';

export class StaleScheduleError extends Error {
  override readonly name = 'StaleScheduleError';
  constructor() {
    super('The drive changed while the solver was running. Run it again.');
  }
}

interface Job {
  id: string;
  driveId: string;
  createdBy: string;
}

interface Created {
  id: string;
  version: number;
  companyId: string;
  studentId: string;
  panelId: string;
}

/** Marks the job done and, if asked, books every placement: all of them or none. */
export async function persistResult(job: Job, result: SolveResult, baseSeq: number, apply: boolean): Promise<void> {
  try {
    await driveTransaction(job.driveId, async (client) => {
      let created: Created[] = [];
      if (apply && result.placements.length > 0) {
        const drive = await one<{ seq: number; status: string }>(
          client,
          'SELECT last_event_seq AS seq, status FROM drives WHERE id = $1',
          [job.driveId],
        );
        // Every change to a drive appends an event under this lock, so an equal number means unchanged.
        if (drive.seq !== baseSeq || drive.status === 'completed' || drive.status === 'cancelled') {
          throw new StaleScheduleError();
        }
        const column = (key: keyof SolveResult['placements'][number]) => result.placements.map((p) => p[key]);
        const inserted = await client.query<Created>(
          `INSERT INTO interviews (drive_id, company_id, round_id, student_id, panel_id, room_id, during)
           SELECT $1, r.company_id, i.round_id, i.student_id, i.panel_id, i.room_id,
                  tstzrange(i.starts_at, i.ends_at, '[)')
             FROM unnest($2::uuid[], $3::uuid[], $4::uuid[], $5::uuid[], $6::timestamptz[], $7::timestamptz[])
                  AS i(round_id, student_id, panel_id, room_id, starts_at, ends_at)
             JOIN rounds r ON r.id = i.round_id
           RETURNING id, version, company_id AS "companyId", student_id AS "studentId", panel_id AS "panelId"`,
          [job.driveId, column('roundId'), column('studentId'), column('panelId'), column('roomId'),
            column('startsAt'), column('endsAt')],
        );
        created = inserted.rows;

        await client.query(
          `UPDATE shortlists s SET status = 'scheduled'
             FROM unnest($1::uuid[], $2::uuid[]) AS i(round_id, student_id)
            WHERE s.round_id = i.round_id AND s.student_id = i.student_id`,
          [column('roundId'), column('studentId')],
        );
        await client.query(
          `INSERT INTO audit_logs (drive_id, actor_id, action, entity_type, entity_id, after_state)
           SELECT drive_id, $2, 'interview.created', 'interview', id, to_jsonb(interviews)
             FROM interviews WHERE id = ANY($1::uuid[])`,
          [created.map((row) => row.id), job.createdBy],
        );
      }

      await client.query(
        `UPDATE solver_jobs SET status = 'succeeded', result = $2, finished_at = now() WHERE id = $1`,
        [job.id, { ...result, applied: apply }],
      );
      await appendDriveEvent(client, {
        driveId: job.driveId,
        actorId: job.createdBy,
        type: 'SOLVE_COMPLETED',
        // Listing the interviews lets the stream send each student only their own.
        payload: {
          jobId: job.id,
          applied: apply,
          ...(created.length > 0 && { interviews: created.map((c) => ({ ...c, previousPanelId: c.panelId })) }),
        },
        targetStudentIds: [...new Set(created.map((c) => c.studentId))],
      });
    });
  } catch (err) {
    // A clash means a booking in another drive took one of these students' slots meanwhile.
    if (toClashError(err)) throw new StaleScheduleError();
    throw err;
  }
}
