import { describe, expect, it } from 'vitest';
import { solve } from '../src/modules/solver/solve.ts';
import type { SolveInput } from '../src/modules/solver/types.ts';
import { findViolations } from '../src/modules/solver/validate.ts';
import { day, largeInput } from './solverFixtures.ts';

/** One company, one panel, one room, two rounds of 30 minutes, 09:00 to 11:00. */
const small = (over: Partial<SolveInput> = {}): SolveInput => ({
  window: { start: day('09:00'), end: day('11:00') },
  slotMinutes: 15,
  bufferMinutes: 0,
  companies: [{ id: 'c', priorityWeight: 1 }],
  rounds: [
    { id: 'r1', companyId: 'c', seq: 1, durationMin: 30 },
    { id: 'r2', companyId: 'c', seq: 2, durationMin: 30 },
  ],
  panels: [{ id: 'p', companyId: 'c', availableFrom: day('09:00'), availableTo: day('11:00') }],
  rooms: [{ id: 'room' }],
  shortlists: [],
  pinned: [],
  ...over,
});
const want = (studentId: string, roundId: string, priorityWeight = 1) => ({ studentId, roundId, priorityWeight });
const starts = (input: SolveInput) =>
  solve(input, { maxIterations: 0 }).placements.map((p) => `${p.studentId}:${p.roundId}@${p.startsAt.slice(11, 16)}`).sort();

describe('greedy solver', () => {
  it('orders rounds and keeps the buffer, even when the later round weighs more', () => {
    const input = small({ bufferMinutes: 15, shortlists: [want('a', 'r2', 9), want('a', 'r1')] });
    expect(starts(input)).toEqual(['a:r1@09:00', 'a:r2@09:45']);
  });

  it('gives scarce capacity to the heaviest entries', () => {
    const shortlists = ['a', 'b', 'c', 'd', 'e'].map((id, i) => want(id, 'r1', i + 1));
    const result = solve(small({ shortlists }));
    expect(result.placements.map((p) => p.studentId).sort()).toEqual(['b', 'c', 'd', 'e']);
    expect(result.unplaced).toEqual([{ studentId: 'a', roundId: 'r1', reason: 'NO_FREE_SLOT' }]);
    expect(result.stats.placedPct).toBe(80);
  });

  it('works around pinned bookings, including off-grid ones', () => {
    const pinned = [
      { studentId: 'z', roundId: 'r1', panelId: 'p', roomId: 'room', startsAt: day('09:10'), endsAt: day('09:40') },
    ];
    const input = small({ pinned, shortlists: [want('a', 'r1'), want('z', 'r2')] });
    expect(starts(input)).toEqual(['a:r1@09:45', 'z:r2@10:15']);
    expect(findViolations(input, solve(input, { maxIterations: 0 }).placements)).toEqual([]);
  });

  it('respects panel hours and never skips a round', () => {
    const panels = [{ id: 'p', companyId: 'c', availableFrom: day('10:30'), availableTo: day('11:00') }];
    const result = solve(small({ panels, shortlists: [want('a', 'r1'), want('a', 'r2'), want('b', 'r1', 5)] }));
    expect(result.placements.map((p) => [p.studentId, p.startsAt])).toEqual([['b', day('10:30')]]);
    expect(result.unplaced.map((u) => u.reason)).toEqual(['NO_FREE_SLOT', 'PREVIOUS_ROUND_UNPLACED']);
  });

  it('places 200+ interviews in under 2 seconds with no violations', () => {
    const input = largeInput();
    expect(input.shortlists.length).toBeGreaterThanOrEqual(200);
    const result = solve(input);
    expect(findViolations(input, result.placements)).toEqual([]);
    expect(result.placements.length + result.unplaced.length).toBe(input.shortlists.length);
    expect(result.stats.runtimeMs).toBeLessThan(2000);
  });

  it('has a checker that really catches bad schedules', () => {
    const input = small({ shortlists: [want('a', 'r1'), want('b', 'r1')] });
    const [first] = solve(input).placements;
    const clash = { ...first!, studentId: 'b' };
    expect(findViolations(input, [first!, clash])).toEqual(
      expect.arrayContaining(['b/r1: panelId overlap', 'b/r1: roomId overlap']),
    );
  });
});
