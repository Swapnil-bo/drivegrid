import { occupy, startRange, type Model, type Slot, type Task } from './model.ts';

export interface SearchOptions {
  maxTimeMs?: number;
  /** 0 returns the greedy schedule. With a seed, a fixed count makes runs reproducible. */
  maxIterations?: number;
  seed?: number;
}

/** One unit of placed weight outranks any amount of waiting, and waiting outranks balance. */
const PLACED = 1e9;
const WAIT = 1000;
const STALL_LIMIT = 60_000;
const HOT = 3000;
const COLD = 50;

export function localSearch(model: Model, options: SearchOptions = {}): number {
  const { maxTimeMs = 1500, maxIterations = Infinity, seed = 1 } = options;
  const movable = model.tasks.filter((t) => !t.pinned);
  if (movable.length === 0 || maxIterations === 0) return 0;

  let state = (seed % 2_147_483_646) + 1;
  const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  const below = (n: number) => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;

  const byStudent = new Map<number, Task[]>();
  for (const t of movable) byStudent.set(t.student, [...(byStudent.get(t.student) ?? []), t]);

  /** Idle slots between a student's first and last interview. */
  const waiting = (student: number) => {
    let first = Infinity;
    let last = 0;
    let busy = 0;
    const count = (start: number, length: number) => {
      first = Math.min(first, start);
      last = Math.max(last, start + length);
      busy += length;
    };
    for (const b of model.fixed[student]!) count(b.start, b.length);
    for (const t of byStudent.get(student)!) if (t.slot) count(t.slot.start, t.length);
    return busy === 0 ? 0 : Math.max(0, last - first - busy);
  };
  /** Spread of load across a company's panels: 0 when they are all equally busy. */
  const imbalance = (company: string) => {
    const panels = model.panelsOf.get(company) ?? [];
    let sum = 0;
    let squares = 0;
    for (const p of panels) {
      sum += model.load[p]!;
      squares += model.load[p]! ** 2;
    }
    return panels.length === 0 ? 0 : squares - sum ** 2 / panels.length;
  };

  // The journal of the move being tried, so that it can be scored and undone.
  let journal: { task: Task; from: Slot | null }[] = [];
  let weight = 0;
  const students = new Map<number, number>();
  const companies = new Map<string, number>();

  const set = (t: Task, to: Slot | null) => {
    if (!students.has(t.student)) students.set(t.student, waiting(t.student));
    if (!companies.has(t.companyId)) companies.set(t.companyId, imbalance(t.companyId));
    const from = t.slot;
    journal.push({ task: t, from });
    if (from) occupy(model, t, from, -1);
    if (to) occupy(model, t, to, 1);
    weight += ((to ? 1 : 0) - (from ? 1 : 0)) * t.weight;
  };
  const delta = () => {
    let change = weight * PLACED;
    for (const [student, before] of students) change -= (waiting(student) - before) * WAIT;
    for (const [company, before] of companies) change -= imbalance(company) - before;
    return change;
  };
  const clear = () => {
    journal = [];
    weight = 0;
    students.clear();
    companies.clear();
  };
  const undo = () => {
    for (let i = journal.length - 1; i >= 0; i -= 1) {
      const { task, from } = journal[i]!;
      if (task.slot) occupy(model, task, task.slot, -1);
      if (from) occupy(model, task, from, 1);
    }
  };

  const ready = (t: Task) => t.before.every((earlier) => earlier.slot);
  const fits = (t: Task, { start, panel, room }: Slot) => {
    const { min, max } = startRange(model, t);
    const hours = model.panels[panel]!;
    return (
      ready(t) &&
      start >= min &&
      start <= max &&
      start >= hours.from &&
      start + t.length <= hours.to &&
      model.grids.students.isFree(t.student, start, t.length) &&
      model.grids.panels.isFree(panel, start, t.length) &&
      model.grids.rooms.isFree(room, start, t.length)
    );
  };

  /** Half the time right next to one of the student's other interviews, otherwise anywhere legal. */
  const someStart = (t: Task) => {
    const { min, max } = startRange(model, t);
    const others = [
      ...model.fixed[t.student]!.map((b) => ({ ...b, companyId: '' })),
      ...byStudent
        .get(t.student)!
        .flatMap((o) => (o !== t && o.slot ? [{ start: o.slot.start, length: o.length, companyId: o.companyId }] : [])),
    ];
    if (others.length > 0 && random() < 0.5) {
      const other = pick(others);
      const gap = other.companyId === t.companyId ? model.buffer : 0;
      return random() < 0.5 ? other.start + other.length + gap : other.start - gap - t.length;
    }
    return max < min ? -1 : min + below(max - min + 1);
  };
  const someRoom = (t: Task, start: number) => {
    const offset = below(model.rooms.length);
    for (let i = 0; i < model.rooms.length; i += 1) {
      const room = (offset + i) % model.rooms.length;
      if (model.grids.rooms.isFree(room, start, t.length)) return room;
    }
    return -1;
  };
  const tryPlace = (t: Task, attempts: number) => {
    const panels = model.panelsOf.get(t.companyId) ?? [];
    for (let i = 0; i < attempts && panels.length > 0; i += 1) {
      const start = someStart(t);
      if (start < 0 || start + t.length > model.slots) continue;
      const slot = { start, panel: pick(panels), room: someRoom(t, start) };
      if (slot.room >= 0 && fits(t, slot)) {
        set(t, slot);
        return true;
      }
    }
    return false;
  };

  /** Shift in time, or change panel or room. */
  const relocate = (t: Task) => {
    if (!t.slot) return false;
    set(t, null);
    return tryPlace(t, 4);
  };
  const swap = (a: Task) => {
    const b = pick(movable);
    if (a === b || !a.slot || !b.slot || a.companyId !== b.companyId) return false;
    const [first, second] = [a.slot, b.slot];
    set(a, null);
    set(b, null);
    if (!fits(a, second)) return false;
    set(a, second);
    if (!fits(b, first)) return false;
    set(b, first);
    return true;
  };
  /** Force an unplaced interview in, then find new homes for whatever it pushed out. */
  const eject = (t: Task) => {
    const panels = model.panelsOf.get(t.companyId) ?? [];
    if (t.slot || !ready(t) || panels.length === 0 || model.rooms.length === 0) return false;
    const { min, max } = startRange(model, t);
    if (max < min) return false;
    const start = min + below(max - min + 1);
    const panel = pick(panels);
    const overlapping = movable.filter(
      (o) => o.slot && o.slot.start < start + t.length && start < o.slot.start + o.length,
    );
    let room = someRoom(t, start);
    if (room < 0) room = below(model.rooms.length);
    const victims = new Set<Task>();
    for (const o of overlapping) {
      if (o.student !== t.student && o.slot!.panel !== panel && o.slot!.room !== room) continue;
      // A round cannot leave while a later one stays, so take the later ones too.
      for (const v of [o, ...o.after]) if (v.slot) victims.add(v);
    }
    if ([...victims].some((v) => v.pinned || v.after.some((later) => later.pinned))) return false;
    for (const v of victims) set(v, null);
    const slot = { start, panel, room };
    if (!fits(t, slot)) return false;
    set(t, slot);
    for (const v of [...victims].sort((a, b) => a.seq - b.seq || b.weight - a.weight)) {
      if (ready(v)) tryPlace(v, 12);
    }
    return true;
  };

  const began = performance.now();
  let score = 0;
  let bestScore = 0;
  let best = movable.map((t) => t.slot);
  let iterations = 0;
  let stalled = 0;
  let progress = 0;

  while (iterations < maxIterations && stalled < STALL_LIMIT && progress < 1) {
    iterations += 1;
    stalled += 1;
    if (iterations % 64 === 1) {
      progress = Math.max((performance.now() - began) / maxTimeMs, iterations / maxIterations);
    }

    const unplaced = random() < 0.3 ? movable.filter((t) => !t.slot) : [];
    const kind = random();
    const moved =
      unplaced.length > 0 ? eject(pick(unplaced)) : kind < 0.75 ? relocate(pick(movable)) : swap(pick(movable));

    if (moved) {
      const change = delta();
      const temperature = HOT * (COLD / HOT) ** progress;
      // Never trade away placed weight. Small losses in comfort are sometimes accepted to escape.
      if (change >= 0 || (change > -PLACED / 2 && random() < Math.exp(change / temperature))) {
        score += change;
        if (score > bestScore + 1e-6) {
          bestScore = score;
          best = movable.map((t) => t.slot);
          stalled = 0;
        }
      } else undo();
    } else undo();
    clear();
  }

  movable.forEach((t) => t.slot && occupy(model, t, t.slot, -1));
  movable.forEach((t, i) => best[i] && occupy(model, t, best[i]!, 1));
  return iterations;
}
