import type pg from 'pg';
import { driveTransaction } from '../../db/pool.ts';
import { HttpError } from '../../http/errors.ts';
import { one } from '../drives/changeDrive.ts';
import type { SolveInput } from '../solver/types.ts';

export interface SolveParams {
  slotMinutes: 5 | 15;
  bufferMinutes: number;
  apply: boolean;
}

const MAX_WINDOW_DAYS = 7;

/** A snapshot of the drive taken under its lock, with the event number it belongs to. */
export function loadSolveInput(driveId: string, params: SolveParams): Promise<{ input: SolveInput; baseSeq: number }> {
  return driveTransaction(driveId, async (client: pg.PoolClient) => {
    const rows = async <T extends pg.QueryResultRow>(sql: string) => (await client.query<T>(sql, [driveId])).rows;
    const { baseSeq } = await one<{ baseSeq: number }>(
      client,
      'SELECT last_event_seq AS "baseSeq" FROM drives WHERE id = $1',
      [driveId],
    );

    const companies = await rows<SolveInput['companies'][number]>(
      'SELECT id, priority_weight AS "priorityWeight" FROM companies WHERE drive_id = $1 ORDER BY id',
    );
    const rounds = await rows<SolveInput['rounds'][number]>(
      `SELECT r.id, r.company_id AS "companyId", r.seq, r.duration_min AS "durationMin"
         FROM rounds r JOIN companies c ON c.id = r.company_id WHERE c.drive_id = $1 ORDER BY r.id`,
    );
    const panels = (
      await rows<{ id: string; companyId: string; from: Date; to: Date }>(
        `SELECT p.id, p.company_id AS "companyId", p.available_from AS "from", p.available_to AS "to"
           FROM panels p JOIN companies c ON c.id = p.company_id WHERE c.drive_id = $1 ORDER BY p.id`,
      )
    ).map(({ id, companyId, from, to }) => ({
      id,
      companyId,
      availableFrom: from.toISOString(),
      availableTo: to.toISOString(),
    }));
    if (panels.length === 0) throw new HttpError(422, 'NOTHING_TO_SOLVE', 'This drive has no panels.');

    const start = Math.min(...panels.map((p) => Date.parse(p.availableFrom)));
    const end = Math.max(...panels.map((p) => Date.parse(p.availableTo)));
    if (end - start > MAX_WINDOW_DAYS * 86_400_000) {
      throw new HttpError(422, 'WINDOW_TOO_LONG', `Panel hours span more than ${MAX_WINDOW_DAYS} days.`);
    }
    const window = { start: new Date(start).toISOString(), end: new Date(end).toISOString() };

    const rooms = await rows<{ id: string }>('SELECT id FROM rooms WHERE drive_id = $1 ORDER BY name');
    const shortlists = await rows<SolveInput['shortlists'][number]>(
      `SELECT s.student_id AS "studentId", s.round_id AS "roundId", s.priority_weight AS "priorityWeight"
         FROM shortlists s JOIN rounds r ON r.id = s.round_id JOIN companies c ON c.id = r.company_id
        WHERE c.drive_id = $1 AND s.status = 'pending' ORDER BY s.student_id, s.round_id`,
    );

    // This drive's bookings, plus these students' bookings elsewhere. A no-show still holds its
    // slot but does not count as that round being done, hence the made-up round id.
    const pinned = (
      await client.query<{ studentId: string; roundId: string; panelId: string; roomId: string; from: Date; to: Date }>(
        `SELECT student_id AS "studentId",
                CASE WHEN status = 'no_show' THEN 'no_show:' || id ELSE round_id::text END AS "roundId",
                panel_id AS "panelId", room_id AS "roomId", lower(during) AS "from", upper(during) AS "to"
           FROM interviews
          WHERE status <> 'cancelled' AND during && tstzrange($3, $4, '[)')
            AND (drive_id = $1 OR student_id = ANY($2::uuid[]))`,
        [driveId, shortlists.map((s) => s.studentId), window.start, window.end],
      )
    ).rows.map(({ from, to, ...booking }) => ({ ...booking, startsAt: from.toISOString(), endsAt: to.toISOString() }));

    return { baseSeq, input: { window, ...params, companies, rounds, panels, rooms, shortlists, pinned } };
  });
}
