import { describe, expect, it } from 'vitest';
import { solve } from '../src/modules/solver/solve.ts';
import type { SolveInput } from '../src/modules/solver/types.ts';
import { findViolations } from '../src/modules/solver/validate.ts';
import { day, largeInput } from './solverFixtures.ts';

const base: SolveInput = {
  window: { start: day('09:00'), end: day('10:00') },
  slotMinutes: 15,
  bufferMinutes: 0,
  companies: [{ id: 'c', priorityWeight: 1 }],
  rounds: [{ id: 'r', companyId: 'c', seq: 1, durationMin: 30 }],
  panels: [{ id: 'p', companyId: 'c', availableFrom: day('09:00'), availableTo: day('10:00') }],
  rooms: [{ id: 'room' }, { id: 'room-2' }],
  shortlists: [],
  pinned: [],
};
const want = (studentId: string, priorityWeight = 1) => ({ studentId, roundId: 'r', priorityWeight });
const busy = (studentId: string, from: string, to: string) => ({
  studentId,
  roundId: 'elsewhere',
  panelId: 'other-panel',
  roomId: 'other-room',
  startsAt: day(from),
  endsAt: day(to),
});

describe('local search', () => {
  it('moves a booking aside to fit one that greedy could not place', () => {
    const input = { ...base, shortlists: [want('a', 2), want('b')], pinned: [busy('b', '09:30', '10:00')] };
    expect(solve(input, { maxIterations: 0 }).unplaced).toHaveLength(1);
    const result = solve(input);
    expect(result.unplaced).toEqual([]);
    expect(findViolations(input, result.placements)).toEqual([]);
  });

  it('closes a student’s waiting gap', () => {
    const window = { start: day('09:00'), end: day('12:00') };
    const panels = [{ ...base.panels[0]!, availableTo: day('12:00') }];
    const input = { ...base, window, panels, shortlists: [want('a')], pinned: [busy('a', '11:00', '11:30')] };
    expect(solve(input, { maxIterations: 0 }).stats.studentAvgWaitMin).toBe(90);
    expect(solve(input).stats.studentAvgWaitMin).toBe(0);
  });

  it('balances the panels of a company', () => {
    const window = { start: day('09:00'), end: day('11:00') };
    const panels = ['p', 'q'].map((id) => ({ ...base.panels[0]!, id, availableTo: day('11:00') }));
    const result = solve({ ...base, window, panels, shortlists: ['a', 'b', 'c', 'd'].map((id) => want(id)) });
    expect(result.placements.filter((x) => x.panelId === 'p')).toHaveLength(2);
  });

  it('is reproducible for a seed and iteration count', () => {
    const options = { seed: 3, maxIterations: 2000, maxTimeMs: 60_000 };
    expect(solve(largeInput(), options).placements).toEqual(solve(largeInput(), options).placements);
  });

  it.each([7, 11, 99])('beats greedy on 250 interviews with no violations (seed %i)', (seed) => {
    const input = largeInput(seed);
    const greedy = solve(input, { maxIterations: 0 }).stats;
    const { placements, stats, unplaced } = solve(input);
    expect(findViolations(input, placements)).toEqual([]);
    expect(placements.length + unplaced.length).toBe(input.shortlists.length);
    expect(stats.totalScore).toBeGreaterThanOrEqual(greedy.totalScore);
    expect(stats.studentAvgWaitMin).toBeLessThan(greedy.studentAvgWaitMin);
    expect(stats.runtimeMs).toBeLessThan(2000);
    console.log(
      `seed ${seed}: placed ${greedy.placedPct}% -> ${stats.placedPct}%, ` +
        `wait ${greedy.studentAvgWaitMin.toFixed(0)} -> ${stats.studentAvgWaitMin.toFixed(0)} min, ` +
        `${stats.iterations} iterations in ${stats.runtimeMs.toFixed(0)} ms`,
    );
  });
});
