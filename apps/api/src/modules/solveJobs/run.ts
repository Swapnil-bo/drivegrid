import { Worker } from 'node:worker_threads';
import { env } from '../../config/env.ts';
import { HttpError } from '../../http/errors.ts';
import type { SolveInput, SolveResult } from '../solver/types.ts';
import { claimJob, failJob, type ClaimedJob } from './jobs.ts';
import { loadSolveInput } from './loadInput.ts';
import { persistResult, StaleScheduleError } from './persist.ts';

/** The search is pure CPU, so it runs on its own thread and requests keep being served. */
function solveInThread(input: SolveInput): Promise<SolveResult> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(new URL('../solver/solveWorker.ts', import.meta.url), {
      workerData: { input, maxTimeMs: env.SOLVER_TIME_MS },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    thread.once('message', resolve);
    thread.once('error', reject);
    thread.once('exit', (code) => reject(new Error(`Solver thread exited with code ${code}`)));
  });
}

export async function runJob(job: ClaimedJob): Promise<void> {
  try {
    const { input, baseSeq } = await loadSolveInput(job.driveId, job.params);
    const result = await solveInThread(input);
    await persistResult(job, result, baseSeq, job.params.apply);
  } catch (err) {
    const expected = err instanceof HttpError || err instanceof StaleScheduleError;
    if (!expected) console.error(`[solver] job ${job.id} failed:`, err);
    await failJob(job.id, expected ? (err as Error).message : 'The solver failed. See the server log.');
  }
}

/** Runs queued jobs one after another until none are left. */
export async function drainQueue(): Promise<void> {
  for (let job = await claimJob(); job; job = await claimJob()) await runJob(job);
}
