import type { SolveInput } from '../src/modules/solver/types.ts';

export const day = (time: string): string => `2030-01-15T${time}:00.000Z`;

/** Deterministic, so a failing run can be reproduced. */
function random(seed: number) {
  return () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
}

/** 5 companies, 2 rounds each, 15 panels, 12 rooms, 250 interviews. */
export function largeInput(seed = 7): SolveInput {
  const next = random(seed);
  const companies = [1, 2, 3, 4, 5].map((n) => ({ id: `c${n}`, priorityWeight: n }));
  const rounds = companies.flatMap((c) => [
    { id: `${c.id}-r1`, companyId: c.id, seq: 1, durationMin: 20 },
    { id: `${c.id}-r2`, companyId: c.id, seq: 2, durationMin: 30 },
  ]);
  const panels = companies.flatMap((c) =>
    [1, 2, 3].map((n) => ({ id: `${c.id}-p${n}`, companyId: c.id, availableFrom: day('09:00'), availableTo: day('18:00') })),
  );
  const shortlists = companies.flatMap((c) => {
    const students = new Set<string>();
    while (students.size < 35) students.add(`s${Math.floor(next() * 90)}`);
    return [...students].flatMap((studentId, i) => {
      const priorityWeight = 1 + Math.floor(next() * 3);
      const first = { studentId, roundId: `${c.id}-r1`, priorityWeight };
      return i < 15 ? [first, { studentId, roundId: `${c.id}-r2`, priorityWeight }] : [first];
    });
  });
  return {
    window: { start: day('09:00'), end: day('18:00') },
    slotMinutes: 5,
    bufferMinutes: 10,
    companies,
    rounds,
    panels,
    rooms: Array.from({ length: 12 }, (_, i) => ({ id: `room-${i}` })),
    shortlists,
    pinned: [],
  };
}
