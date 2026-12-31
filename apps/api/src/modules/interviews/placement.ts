import type pg from 'pg';
import { HttpError } from '../../http/errors.ts';

export const invalid = (code: string, message: string) => new HttpError(422, code, message);

/** The panel belongs to the company and is free for the whole slot; the room belongs to the drive. */
export async function assertPlacement(
  client: pg.PoolClient,
  wanted: { driveId: string; companyId: string; panelId: string; roomId: string; startsAt: string; endsAt: string },
): Promise<void> {
  const { rows } = await client.query<{ inHours: boolean }>(
    `SELECT $3::timestamptz >= available_from AND $4::timestamptz <= available_to AS "inHours"
       FROM panels WHERE id = $1 AND company_id = $2`,
    [wanted.panelId, wanted.companyId, wanted.startsAt, wanted.endsAt],
  );
  if (!rows[0]) throw invalid('UNKNOWN_PANEL', "That panel does not belong to the interview's company.");
  if (!rows[0].inHours) throw invalid('OUTSIDE_PANEL_HOURS', 'The panel is not available for that whole slot.');

  const room = await client.query('SELECT 1 FROM rooms WHERE id = $1 AND drive_id = $2', [
    wanted.roomId,
    wanted.driveId,
  ]);
  if (room.rowCount !== 1) throw invalid('UNKNOWN_ROOM', 'That room is not part of this drive.');
}
