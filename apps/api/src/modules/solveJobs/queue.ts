import { env } from '../../config/env.ts';
import { wakeSolverWorkers } from '../events/bus.ts';
import { claimJob } from './jobs.ts';
import { runJob } from './run.ts';

let chain: Promise<void> = Promise.resolve();

/**
 * Postgres holds the queue. Inline mode runs the job here, one at a time to spare memory;
 * worker mode only nudges the worker process.
 */
export function enqueue(jobId: string): void {
  if (env.SOLVER_MODE === 'worker') {
    wakeSolverWorkers();
    return;
  }
  chain = chain
    .then(async () => {
      const job = await claimJob(jobId);
      if (job) await runJob(job);
    })
    .catch((err: Error) => console.error('[solver] queue:', err.message));
}

export const inlineQueueIdle = (): Promise<void> => chain;
