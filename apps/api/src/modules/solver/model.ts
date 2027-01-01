import type { Placement, SolveInput } from './types.ts';

/** One shortlist entry that needs a slot. Times are in slots from the window start. */
export interface Task {
  studentId: string;
  roundId: string;
  companyId: string;
  seq: number;
  student: number;
  length: number;
  durationMin: number;
  weight: number;
  /** The same student's earlier and later rounds at this company. */
  before: Task[];
  after: Task[];
  pinned: boolean;
  slot: Slot | null;
}

export interface Slot {
  start: number;
  panel: number;
  room: number;
}

/** Occupancy counters, one byte per resource per slot. */
export class Grid {
  private readonly cells: Uint8Array;
  private readonly slots: number;

  constructor(resources: number, slots: number) {
    this.slots = slots;
    this.cells = new Uint8Array(resources * slots);
  }

  isFree(resource: number, start: number, length: number): boolean {
    const from = resource * this.slots + start;
    for (let i = from; i < from + length; i += 1) if (this.cells[i] !== 0) return false;
    return true;
  }

  add(resource: number, start: number, length: number, delta: 1 | -1): void {
    const first = Math.max(0, start);
    const last = Math.min(this.slots, start + length);
    for (let t = first; t < last; t += 1) this.cells[resource * this.slots + t]! += delta;
  }

  used(resource: number): number {
    let total = 0;
    for (let t = 0; t < this.slots; t += 1) if (this.cells[resource * this.slots + t] !== 0) total += 1;
    return total;
  }
}

const MINUTE = 60_000;

export function buildModel(input: SolveInput) {
  const origin = Date.parse(input.window.start);
  const step = input.slotMinutes * MINUTE;
  const slots = Math.floor((Date.parse(input.window.end) - origin) / step);
  if (!(slots > 0)) throw new Error('The solve window is empty.');
  const toSlot = (iso: string, round: (x: number) => number) => round((Date.parse(iso) - origin) / step);
  const toIso = (slot: number) => new Date(origin + slot * step).toISOString();

  const companies = new Map(input.companies.map((c) => [c.id, c]));
  const rounds = new Map(input.rounds.map((r) => [r.id, r]));
  const panels = input.panels.map((p) => ({
    id: p.id,
    companyId: p.companyId,
    from: Math.max(0, toSlot(p.availableFrom, Math.ceil)),
    to: Math.min(slots, toSlot(p.availableTo, Math.floor)),
  }));
  const rooms = input.rooms.map((r) => r.id);
  const panelsOf = new Map<string, number[]>();
  panels.forEach((p, i) => panelsOf.set(p.companyId, [...(panelsOf.get(p.companyId) ?? []), i]));

  const studentIds = [...new Set([...input.shortlists, ...input.pinned].map((s) => s.studentId))];
  const students = new Map(studentIds.map((id, i) => [id, i]));
  const grids = {
    students: new Grid(studentIds.length, slots),
    panels: new Grid(panels.length, slots),
    rooms: new Grid(rooms.length, slots),
  };

  /** Each student's pinned bookings inside the window, from any drive or round. */
  const fixed: { start: number; length: number }[][] = studentIds.map(() => []);

  const tasks = new Map<string, Task>();
  const task = (studentId: string, roundId: string, weight: number): Task => {
    const round = rounds.get(roundId);
    const company = round && companies.get(round.companyId);
    if (!round || !company) throw new Error(`Unknown round or company for round ${roundId}`);
    return {
      studentId,
      roundId,
      companyId: round.companyId,
      seq: round.seq,
      student: students.get(studentId)!,
      length: Math.ceil(round.durationMin / input.slotMinutes),
      durationMin: round.durationMin,
      weight: weight * company.priorityWeight,
      before: [],
      after: [],
      pinned: false,
      slot: null,
    };
  };
  for (const s of input.shortlists) tasks.set(`${s.studentId} ${s.roundId}`, task(s.studentId, s.roundId, s.priorityWeight));

  // Pinned bookings may be off the grid or point outside this drive: block every slot they touch.
  const panelIndex = new Map(panels.map((p, i) => [p.id, i]));
  const roomIndex = new Map(rooms.map((id, i) => [id, i]));
  for (const p of input.pinned) {
    const start = toSlot(p.startsAt, Math.floor);
    const length = toSlot(p.endsAt, Math.ceil) - start;
    grids.students.add(students.get(p.studentId)!, start, length, 1);
    if (start < slots && start + length > 0) fixed[students.get(p.studentId)!]!.push({ start, length });
    const panel = panelIndex.get(p.panelId);
    const room = roomIndex.get(p.roomId);
    if (panel !== undefined) grids.panels.add(panel, start, length, 1);
    if (room !== undefined) grids.rooms.add(room, start, length, 1);
    if (rounds.has(p.roundId)) {
      const key = `${p.studentId} ${p.roundId}`;
      const fixed = tasks.get(key) ?? task(p.studentId, p.roundId, 1);
      tasks.set(key, { ...fixed, length, pinned: true, slot: { start, panel: panel ?? -1, room: room ?? -1 } });
    }
  }

  const load = panels.map((_, i) => grids.panels.used(i));

  const chains = new Map<string, Task[]>();
  for (const t of tasks.values()) {
    const key = `${t.studentId} ${t.companyId}`;
    chains.set(key, [...(chains.get(key) ?? []), t]);
  }
  for (const chain of chains.values()) {
    chain.sort((a, b) => a.seq - b.seq);
    chain.forEach((t, i) => {
      t.before = chain.slice(0, i);
      t.after = chain.slice(i + 1);
    });
  }

  const placement = (t: Task): Placement => {
    const startsAt = toIso(t.slot!.start);
    return {
      studentId: t.studentId,
      roundId: t.roundId,
      panelId: panels[t.slot!.panel]!.id,
      roomId: rooms[t.slot!.room]!,
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + t.durationMin * MINUTE).toISOString(),
    };
  };

  return {
    slots,
    buffer: Math.ceil(input.bufferMinutes / input.slotMinutes),
    tasks: [...tasks.values()],
    panels,
    panelsOf,
    rooms,
    grids,
    load,
    fixed,
    placement,
  };
}

export type Model = ReturnType<typeof buildModel>;

/** Takes (1) or releases (-1) all three resources. */
export function occupy(model: Model, t: Task, slot: Slot, delta: 1 | -1): void {
  model.grids.students.add(t.student, slot.start, t.length, delta);
  model.grids.panels.add(slot.panel, slot.start, t.length, delta);
  model.grids.rooms.add(slot.room, slot.start, t.length, delta);
  model.load[slot.panel]! += delta * t.length;
  t.slot = delta === 1 ? slot : null;
}

/** The starts allowed by the other rounds in this student's chain. */
export function startRange(model: Model, t: Task): { min: number; max: number } {
  let min = 0;
  let max = model.slots - t.length;
  for (const other of t.before) {
    if (other.slot) min = Math.max(min, other.slot.start + other.length + model.buffer);
  }
  for (const other of t.after) {
    if (other.slot) max = Math.min(max, other.slot.start - model.buffer - t.length);
  }
  return { min, max };
}

/** The earliest legal slot, on the least loaded free panel of the company. */
export function findSlot(model: Model, t: Task): Slot | null {
  const { min, max } = startRange(model, t);
  const candidates = (model.panelsOf.get(t.companyId) ?? [])
    .map((panel) => ({ panel, load: model.load[panel]! }))
    .sort((a, b) => a.load - b.load || a.panel - b.panel);

  for (let start = min; start <= max; start += 1) {
    if (!model.grids.students.isFree(t.student, start, t.length)) continue;
    const found = candidates.find(({ panel }) => {
      const { from, to } = model.panels[panel]!;
      return start >= from && start + t.length <= to && model.grids.panels.isFree(panel, start, t.length);
    });
    if (!found) continue;
    const room = model.rooms.findIndex((_, i) => model.grids.rooms.isFree(i, start, t.length));
    if (room >= 0) return { start, panel: found.panel, room };
  }
  return null;
}
