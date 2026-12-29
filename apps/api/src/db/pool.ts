import pg from 'pg';
import { env } from '../config/env.ts';
import { toClashError, withDeadlockRetry, type RetryOptions } from './pgErrors.ts';

export function createPool(overrides: pg.PoolConfig = {}): pg.Pool {
  const created = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: env.PG_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ...overrides,
  });
  // Without a listener, an error on an idle connection (Postgres restarting) crashes the process.
  created.on('error', (err) => console.error('[pg] idle client error:', err.message));
  return created;
}

export const pool = createPool();

export type TxWork<T> = (client: pg.PoolClient) => Promise<T>;

export async function withTransaction<T>(work: TxWork<T>, db: pg.Pool = pool): Promise<T> {
  const client = await db.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    const commit = await client.query('COMMIT');
    // Postgres answers COMMIT with ROLLBACK if a failed statement was swallowed inside `work`.
    if (commit.command === 'ROLLBACK') {
      throw new Error('Transaction rolled back: a statement failed and its error was ignored');
    }
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw err;
  } finally {
    client.release(broken);
  }
}

/**
 * The default path for writes: one transaction, rerun from BEGIN on deadlock, with exclusion
 * violations turned into ClashError. `work` can run more than once, so it must not have
 * side effects outside the database.
 */
export async function writeTransaction<T>(
  work: TxWork<T>,
  { db = pool, ...retry }: RetryOptions & { db?: pg.Pool } = {},
): Promise<T> {
  try {
    return await withDeadlockRetry(() => withTransaction(work, db), retry);
  } catch (err) {
    throw toClashError(err) ?? err;
  }
}
