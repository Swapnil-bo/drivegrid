import type pg from 'pg';
import { NotFoundError } from '../http/errors.ts';

/**
 * Appends to the drive's ordered log inside the caller's transaction. Updating the counter locks
 * the drive row, so sequence numbers never repeat or skip.
 * Payloads will be streamed to clients, so never put emails or tokens in them.
 */
export async function appendDriveEvent(
  client: pg.PoolClient,
  driveId: string,
  actorId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const { rows } = await client.query<{ seq: number }>(
    'UPDATE drives SET last_event_seq = last_event_seq + 1 WHERE id = $1 RETURNING last_event_seq AS seq',
    [driveId],
  );
  if (!rows[0]) throw new NotFoundError('No such drive.');
  await client.query(
    'INSERT INTO drive_events (drive_id, seq, actor_id, type, payload) VALUES ($1, $2, $3, $4, $5)',
    [driveId, rows[0].seq, actorId, type, payload],
  );
}
