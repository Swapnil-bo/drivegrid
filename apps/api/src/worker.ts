import { Redis } from 'ioredis';
import { env } from './config/env.ts';
import { pool } from './db/pool.ts';
import { closeBus, SOLVER_QUEUE } from './modules/events/bus.ts';
import { drainQueue } from './modules/solveJobs/run.ts';

// For SOLVER_MODE=worker. Redis only shortens the wait: the queue itself is in Postgres.
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
redis.on('error', (err) => console.error('[redis]', err.message));
let stopping = false;

function shutdown(): void {
  stopping = true;
  redis.disconnect();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

console.log('Solver worker waiting for jobs');
while (!stopping) {
  try {
    await drainQueue();
    await redis.brpop(SOLVER_QUEUE, 5);
  } catch (err) {
    if (stopping) break;
    console.error('[worker]', (err as Error).message);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
closeBus();
await pool.end();
