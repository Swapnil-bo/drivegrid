import { parentPort, workerData } from 'node:worker_threads';
import { solve } from './solve.ts';
import type { SolveInput } from './types.ts';

const { input, maxTimeMs } = workerData as { input: SolveInput; maxTimeMs: number };
parentPort!.postMessage(solve(input, { maxTimeMs }));
