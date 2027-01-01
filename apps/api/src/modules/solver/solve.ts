import { greedy, greedyOrder, whyUnplaced } from './greedy.ts';
import { buildModel } from './model.ts';
import { localSearch, type SearchOptions } from './search.ts';
import type { Placement, SolveInput, SolveResult } from './types.ts';

/** Mean gap between a student's consecutive interviews, pinned ones included. */
function averageWaitMin(bookings: Placement[]): number {
  const byStudent = new Map<string, Placement[]>();
  for (const b of bookings) byStudent.set(b.studentId, [...(byStudent.get(b.studentId) ?? []), b]);
  let total = 0;
  let gaps = 0;
  for (const own of byStudent.values()) {
    own.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    for (let i = 1; i < own.length; i += 1) {
      total += Math.max(0, Date.parse(own[i]!.startsAt) - Date.parse(own[i - 1]!.endsAt));
      gaps += 1;
    }
  }
  return gaps === 0 ? 0 : total / gaps / 60_000;
}

export function solve(input: SolveInput, options: SearchOptions = {}): SolveResult {
  const began = performance.now();
  const model = buildModel(input);
  greedy(model);
  const iterations = localSearch(model, options);
  const wanted = model.tasks.filter((t) => !t.pinned);
  const placed = wanted.filter((t) => t.slot);
  const placements = placed.map(model.placement);

  return {
    placements,
    unplaced: greedyOrder(model.tasks)
      .filter((t) => !t.slot)
      .map((t) => ({ studentId: t.studentId, roundId: t.roundId, reason: whyUnplaced(model, t) })),
    stats: {
      placedPct: wanted.length === 0 ? 100 : (placed.length / wanted.length) * 100,
      totalScore: placed.reduce((sum, t) => sum + t.weight, 0),
      studentAvgWaitMin: averageWaitMin([...input.pinned, ...placements]),
      runtimeMs: performance.now() - began,
      iterations,
    },
  };
}
