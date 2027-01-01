import { describe, expect, it } from 'vitest';
import { replanDelay } from '../src/modules/replan/delayReplanner.ts';
import type { DelayInput, DelayPlan, ReplanInterview } from '../src/modules/replan/types.ts';
import { day } from './solverFixtures.ts';

const panel = (id: string, companyId = 'c1', to = '18:00') => ({
  id,
  companyId,
  availableFrom: day('09:00'),
  availableTo: day(to),
});
const booking = (id: string, from: string, to: string, over: Partial<ReplanInterview> = {}): ReplanInterview => ({
  id,
  studentId: `student-${id}`,
  companyId: 'c1',
  roundId: 'r1',
  panelId: 'p1',
  roomId: 'room1',
  startsAt: day(from),
  endsAt: day(to),
  status: 'scheduled',
  version: 1,
  ...over,
});
const input = (interviews: ReplanInterview[], over: Partial<DelayInput> = {}): DelayInput => ({
  panelId: 'p1',
  delayMinutes: 30,
  effectiveFrom: day('13:00'),
  bufferMinutes: 0,
  panels: [panel('p1'), panel('q1', 'c2')],
  rooms: [{ id: 'room1' }, { id: 'room2' }],
  rounds: [{ id: 'r1', seq: 1 }],
  interviews,
  ...over,
});
const result = (plan: DelayPlan) =>
  Object.fromEntries(
    plan.changes.map((c) => [
      c.interviewId,
      c.after ? `${c.after.panelId} ${c.after.roomId} ${c.after.startsAt.slice(11, 16)}` : 'unplaced',
    ]),
  );

/** The schedule after the plan must have no overlaps at all. */
function clashes(given: DelayInput, plan: DelayPlan): string[] {
  const after = new Map(plan.changes.map((c) => [c.interviewId, c.after]));
  const all = given.interviews.map((i) => ({ ...i, ...after.get(i.id) }));
  const found: string[] = [];
  all.forEach((a, n) => {
    for (const b of all.slice(n + 1)) {
      if (a.startsAt >= b.endsAt || b.startsAt >= a.endsAt) continue;
      for (const field of ['studentId', 'panelId', 'roomId'] as const) {
        if (a[field] === b[field]) found.push(`${a.id}/${b.id} ${field}`);
      }
    }
  });
  return found;
}

describe('delay replanner', () => {
  it('lets gaps absorb the delay and leaves the rest alone', () => {
    const given = input([
      booking('a', '13:00', '13:30'),
      booking('b', '13:30', '14:00'),
      booking('c', '15:00', '15:30'),
      booking('early', '11:00', '11:30'),
    ]);
    const plan = replanDelay(given);
    expect(result(plan)).toEqual({ a: 'p1 room1 13:30', b: 'p1 room1 14:00' });
    expect(plan.summary).toEqual({ interviewsMoved: 2, roomOnlyChanges: 0, timeShifts: 2, unplaced: 0 });
    expect(clashes(given, plan)).toEqual([]);
  });

  it('changes room and keeps the time when only the room is taken', () => {
    const other = booking('x', '13:30', '14:00', { panelId: 'q1', companyId: 'c2' });
    const given = input([booking('a', '13:00', '13:30'), other]);
    const plan = replanDelay(given);
    expect(result(plan)).toEqual({ a: 'p1 room2 13:30' });
    expect(clashes(given, plan)).toEqual([]);
  });

  it('uses a free sibling panel at the original time', () => {
    const given = input([booking('a', '13:00', '13:30')], { panels: [panel('p1'), panel('p2')] });
    const plan = replanDelay(given);
    expect(result(plan)).toEqual({ a: 'p2 room1 13:00' });
    expect(plan.totalCost).toBe(8);
  });

  /** "a" could take x's slot, or wait until the student is free again at `freeAt`. */
  const squeezed = (freeAt: string) => {
    const x = booking('x', '13:30', '14:00', {
      studentId: 'student-a',
      panelId: 'q1',
      companyId: 'c2',
      roomId: 'room2',
    });
    const elsewhere = { studentId: 'student-a', panelId: 'far', roomId: 'room9', status: 'completed' as const };
    return input([booking('a', '13:00', '13:30'), x, booking('wall', '14:00', freeAt, elsewhere)]);
  };

  it('nudges one other interview when there is no other slot', () => {
    const given = squeezed('18:00');
    const plan = replanDelay(given);
    expect(result(plan)).toEqual({ a: 'p1 room1 13:30', x: 'q1 room2 13:00' });
    expect(plan.changes.find((c) => c.interviewId === 'x')?.reason).toBe('STUDENT_CLASH');
    expect(clashes(given, plan)).toEqual([]);
  });

  it('prefers a long wait to disturbing someone else, as the cost table says', () => {
    const plan = replanDelay(squeezed('16:00'));
    expect(result(plan)).toEqual({ a: 'p1 room1 16:00' });
    expect(plan.totalCost).toBe(23);
  });

  it('lets the running interview finish and moves the next user of its room', () => {
    const now = booking('now', '12:45', '13:15', { status: 'in_progress' });
    const next = booking('x', '13:15', '13:45', { panelId: 'q1', companyId: 'c2' });
    const given = input([now, next]);
    const plan = replanDelay(given);
    expect(plan.changes[0]).toMatchObject({ reason: 'RUNNING_OVER', after: { endsAt: day('13:45') } });
    expect(result(plan).x).toBe('q1 room2 13:15');
    expect(plan.summary.roomOnlyChanges).toBe(1);
    expect(clashes(given, plan)).toEqual([]);
  });

  it('reports what cannot fit, and plans around it without clashing', () => {
    const given = input([booking('a', '13:00', '13:30'), booking('b', '13:30', '14:00')], {
      panels: [panel('p1', 'c1', '14:00')],
    });
    const plan = replanDelay(given);
    expect(result(plan)).toEqual({ a: 'unplaced', b: 'unplaced' });
    expect(clashes(given, plan)).toEqual([]);
  });

  /** `perPanel` back-to-back-ish interviews on each panel from 13:00, 25 minutes every 30. */
  function busyAfternoon(panelCount: number, perPanel: number) {
    const ids = Array.from({ length: panelCount }, (_, i) => `p${i + 1}`);
    const time = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const interviews = ids.flatMap((panelId, p) =>
      Array.from({ length: perPanel }, (_, n) =>
        booking(`${panelId}-${n}`, time(780 + n * 30), time(805 + n * 30), {
          panelId,
          companyId: `c${p % 10}`,
          roomId: `room${p}`,
        }),
      ),
    );
    return input(interviews, {
      panels: ids.map((id, p) => ({ ...panel(id, `c${p % 10}`), availableTo: day('23:00') })),
      rooms: Array.from({ length: panelCount + 2 }, (_, i) => ({ id: `room${i}` })),
    });
  }

  it.each([
    [5, 10],
    [50, 16],
  ])('repairs a delay across %i panels of %i interviews in under 500 ms', (panels, each) => {
    const given = busyAfternoon(panels, each);
    const plan = replanDelay(given);
    expect(plan.runtimeMs).toBeLessThan(500);
    expect(plan.summary.unplaced).toBe(0);
    expect(plan.changes.every((c) => c.before.panelId === 'p1')).toBe(true);
    expect(clashes(given, plan)).toEqual([]);
  });
});
