import type { Placement, SolveInput } from './types.ts';

/**
 * Re-checks every hard constraint from the raw times, sharing no code with the solver's grids.
 * Pinned bookings are taken as given: only clashes that involve a new placement are reported.
 */
export function findViolations(input: SolveInput, placements: Placement[]): string[] {
  const problems: string[] = [];
  const rounds = new Map(input.rounds.map((r) => [r.id, r]));
  const panels = new Map(input.panels.map((p) => [p.id, p]));
  const rooms = new Set(input.rooms.map((r) => r.id));
  const at = (iso: string) => Date.parse(iso);
  const all = [...input.pinned, ...placements];
  const wanted = new Set(input.shortlists.map((s) => `${s.studentId} ${s.roundId}`));
  const seen = new Set(input.pinned.map((p) => `${p.studentId} ${p.roundId}`));

  placements.forEach((p, index) => {
    const label = `${p.studentId}/${p.roundId}`;
    const key = `${p.studentId} ${p.roundId}`;
    const round = rounds.get(p.roundId);
    const panel = panels.get(p.panelId);
    if (!round || !wanted.has(key)) problems.push(`${label}: not on the shortlist`);
    if (seen.has(key)) problems.push(`${label}: booked twice`);
    seen.add(key);
    if (round && at(p.endsAt) - at(p.startsAt) !== round.durationMin * 60_000) problems.push(`${label}: wrong length`);
    if (!rooms.has(p.roomId)) problems.push(`${label}: unknown room`);
    if (!panel || panel.companyId !== round?.companyId) problems.push(`${label}: panel of another company`);
    else if (at(p.startsAt) < at(panel.availableFrom) || at(p.endsAt) > at(panel.availableTo)) {
      problems.push(`${label}: panel unavailable`);
    }
    if (at(p.startsAt) < at(input.window.start) || at(p.endsAt) > at(input.window.end)) {
      problems.push(`${label}: outside the window`);
    }
    for (const other of all.slice(0, input.pinned.length + index)) {
      if (at(p.startsAt) >= at(other.endsAt) || at(other.startsAt) >= at(p.endsAt)) continue;
      for (const field of ['studentId', 'panelId', 'roomId'] as const) {
        if (p[field] === other[field]) problems.push(`${label}: ${field} overlap`);
      }
    }
  });

  const booked = new Map(all.map((p) => [`${p.studentId} ${p.roundId}`, p]));
  for (const later of placements) {
    const round = rounds.get(later.roundId);
    for (const s of input.shortlists.filter((entry) => entry.studentId === later.studentId)) {
      const earlier = rounds.get(s.roundId);
      if (!round || !earlier || earlier.companyId !== round.companyId || earlier.seq >= round.seq) continue;
      const first = booked.get(`${s.studentId} ${s.roundId}`);
      if (!first || at(later.startsAt) < at(first.endsAt) + input.bufferMinutes * 60_000) {
        problems.push(`${later.studentId}/${later.roundId}: starts before an earlier round is done`);
      }
    }
  }
  return problems;
}
