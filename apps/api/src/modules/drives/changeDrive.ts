import type pg from 'pg';
import { appendDriveEvent } from '../events/eventStore.ts';
import { driveTransaction } from '../../db/pool.ts';
import { ConflictError, NotFoundError } from '../../http/errors.ts';

export async function one<T extends pg.QueryResultRow>(
  client: pg.PoolClient,
  sql: string,
  params: unknown[],
): Promise<T> {
  const { rows } = await client.query<T>(sql, params);
  if (!rows[0]) throw new NotFoundError();
  return rows[0];
}

/** One change to a drive: its lock, the write and the event are committed together. */
export function changeDrive<T extends { id: string }>(
  driveId: string,
  actorId: string,
  type: string,
  write: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  return driveTransaction(driveId, async (client) => {
    const { status } = await one<{ status: string }>(client, 'SELECT status FROM drives WHERE id = $1', [driveId]);
    if (status === 'completed' || status === 'cancelled') throw new ConflictError(`This drive is ${status}.`);
    const row = await write(client);
    await appendDriveEvent(client, { driveId, actorId, type, payload: { id: row.id } });
    return row;
  });
}
