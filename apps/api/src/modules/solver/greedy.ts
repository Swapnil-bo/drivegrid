import { findSlot, occupy, type Model, type Task } from './model.ts';
import type { UnplacedReason } from './types.ts';

/** Highest weight first, then earlier rounds, then the busiest (most constrained) students. */
export function greedyOrder(tasks: Task[]): Task[] {
  const load = new Map<string, number>();
  for (const t of tasks) load.set(t.studentId, (load.get(t.studentId) ?? 0) + 1);
  return tasks
    .filter((t) => !t.pinned)
    .sort(
      (a, b) =>
        b.weight - a.weight ||
        a.seq - b.seq ||
        load.get(b.studentId)! - load.get(a.studentId)! ||
        a.studentId.localeCompare(b.studentId) ||
        a.roundId.localeCompare(b.roundId),
    );
}

export function whyUnplaced(model: Model, t: Task): UnplacedReason {
  if (t.before.some((earlier) => !earlier.slot)) return 'PREVIOUS_ROUND_UNPLACED';
  if (!model.panelsOf.has(t.companyId)) return 'NO_PANEL';
  return model.rooms.length === 0 ? 'NO_ROOM' : 'NO_FREE_SLOT';
}

/** Places what it can. A later round is only placed once every earlier one has a slot. */
export function greedy(model: Model): void {
  const visited = new Set<Task>();
  const visit = (t: Task): void => {
    if (t.slot || visited.has(t)) return;
    visited.add(t);
    for (const earlier of t.before) visit(earlier);
    if (t.before.some((earlier) => !earlier.slot)) return;
    const slot = findSlot(model, t);
    if (slot) occupy(model, t, slot, 1);
  };
  for (const t of greedyOrder(model.tasks)) visit(t);
}
