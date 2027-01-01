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

const commitHooks = new WeakMap<pg.PoolClient, (() => void)[]>();

/** Runs `hook` only if this client's current transaction commits. */
export function afterCommit(client: pg.PoolClient, hook: () => void): void {
  commitHooks.get(client)?.push(hook);
}

export type TxWork<T> = (client: pg.PoolClient) => Promise<T>;

export async function withTransaction<T>(work: TxWork<T>, db: pg.Pool = pool): Promise<T> {
  const client = await db.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const hooks: (() => void)[] = [];
    commitHooks.set(client, hooks);
    const result = await work(client);
    const commit = await client.query('COMMIT');
    // Postgres answers COMMIT with ROLLBACK if a failed statement was swallowed inside `work`.
    if (commit.command === 'ROLLBACK') {
      throw new Error('Transaction rolled back: a statement failed and its error was ignored');
    }
    for (const hook of hooks) hook();
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw err;
  } finally {
    commitHooks.delete(client);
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

/**
 * Every change to a drive's schedule goes through here. Locking the drive row first makes
 * writers take turns, so simultaneous bookings fail cleanly instead of deadlocking.
 * NO KEY UPDATE still lets other transactions insert rows that reference the drive.
 */
export function driveTransaction<T>(
  driveId: string,
  work: TxWork<T>,
  options?: RetryOptions & { db?: pg.Pool },
): Promise<T> {
  return writeTransaction(async (client) => {
    const { rowCount } = await client.query('SELECT 1 FROM drives WHERE id = $1 FOR NO KEY UPDATE', [driveId]);
    if (rowCount !== 1) throw new Error(`Drive not found: ${driveId}`);
    return work(client);
  }, options);
}
