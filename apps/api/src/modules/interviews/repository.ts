import type { Interview } from '@drivegrid/shared';
import type pg from 'pg';
import { ClashError, toClashError } from '../../db/pgErrors.ts';

/** Columns over "interviews i". Every read and RETURNING clause uses these. */
export const INTERVIEW_COLUMNS = `i.id, i.drive_id AS "driveId", i.company_id AS "companyId",
  i.round_id AS "roundId", i.student_id AS "studentId", i.panel_id AS "panelId", i.room_id AS "roomId",
  lower(i.during) AS "startsAt", upper(i.during) AS "endsAt", i.status, i.version`;

export type InterviewRow = Omit<Interview, 'slot'> & { startsAt: Date; endsAt: Date };

export function toInterview<T extends InterviewRow>({ startsAt, endsAt, ...rest }: T) {
  return { ...rest, slot: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() } };
}

/** The resources a write is trying to occupy, used to say which booking is in the way. */
export interface Occupancy {
  interviewId?: string;
  studentId: string;
  panelId: string;
  roomId: string;
  startsAt: string;
  endsAt: string;
}

const RESOURCE_COLUMN = { student: 'student_id', panel: 'panel_id', room: 'room_id' } as const;

/**
 * Runs a write and, if an exclusion constraint rejects it, adds the id of the interview in the way.
 * The savepoint keeps the transaction usable for that lookup. The constraint is still what
 * prevents the double booking; the lookup only describes it. A swap passes both of its targets.
 */
export async function withClashDiagnostics<T>(
  client: pg.PoolClient,
  wanted: Occupancy[],
  write: () => Promise<T>,
): Promise<T> {
  await client.query('SAVEPOINT clash_check');
  try {
    const result = await write();
    await client.query('RELEASE SAVEPOINT clash_check');
    return result;
  } catch (err) {
    const clash = toClashError(err);
    if (!clash) throw err;
    await client.query('ROLLBACK TO SAVEPOINT clash_check');
    const own = wanted.flatMap((target) => target.interviewId ?? []);
    for (const target of wanted) {
      const holder = { student: target.studentId, panel: target.panelId, room: target.roomId }[clash.resource];
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM interviews
          WHERE ${RESOURCE_COLUMN[clash.resource]} = $1 AND status <> 'cancelled'
            AND during && tstzrange($2, $3, '[)') AND id <> ALL($4::uuid[])
          ORDER BY lower(during) LIMIT 1`,
        [holder, target.startsAt, target.endsAt, own],
      );
      if (rows[0]) throw new ClashError(clash.resource, { cause: err, conflictingInterviewId: rows[0].id });
    }
    // No third interview is in the way, so the two swapped ones overlap each other.
    throw new ClashError(clash.resource, { cause: err, conflictingInterviewId: wanted[1]?.interviewId });
  }
}

export async function writeAudit(
  client: pg.PoolClient,
  entry: {
    driveId: string;
    actorId: string;
    action: string;
    interviewId: string;
    before: object | null;
    after: object | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (drive_id, actor_id, action, entity_type, entity_id, before_state, after_state)
     VALUES ($1, $2, $3, 'interview', $4, $5, $6)`,
    [entry.driveId, entry.actorId, entry.action, entry.interviewId, entry.before, entry.after],
  );
}
