import type { DelayInput, Position, ReplanInterview } from './types.ts';

export const MINUTE = 60_000;

/** A booking on the board, with times in epoch minutes. */
export interface Booking {
  source: ReplanInterview;
  seq: number;
  studentId: string;
  panelId: string;
  roomId: string;
  start: number;
  end: number;
}

export const minutes = (iso: string): number => Date.parse(iso) / MINUTE;
export const overlaps = (a: Booking, start: number, end: number): boolean => a.start < end && start < a.end;

export const position = (b: Booking): Position => ({
  panelId: b.panelId,
  roomId: b.roomId,
  startsAt: new Date(b.start * MINUTE).toISOString(),
  endsAt: new Date(b.end * MINUTE).toISOString(),
});

/** The drive as it stands, indexed by student, room and panel so that clash checks stay cheap. */
export function buildBoard(input: DelayInput) {
  const seqOf = new Map(input.rounds.map((r) => [r.id, r.seq]));
  const index = { student: new Map<string, Set<Booking>>(), room: new Map<string, Set<Booking>>(), panel: new Map<string, Set<Booking>>() };
  const keys = (b: Booking) => [
    [index.student, b.studentId],
    [index.room, b.roomId],
    [index.panel, b.panelId],
  ] as const;
  const add = (b: Booking) => {
    for (const [map, key] of keys(b)) map.set(key, (map.get(key) ?? new Set()).add(b));
  };
  const remove = (b: Booking) => {
    for (const [map, key] of keys(b)) map.get(key)?.delete(b);
  };

  const bookings = input.interviews
    .filter((i) => i.status !== 'cancelled')
    .map((source) => ({
      source,
      seq: seqOf.get(source.roundId) ?? 0,
      studentId: source.studentId,
      panelId: source.panelId,
      roomId: source.roomId,
      start: minutes(source.startsAt),
      end: minutes(source.endsAt),
    }));
  bookings.forEach(add);

  const panels = new Map(
    input.panels.map((p) => [
      p.id,
      { id: p.id, companyId: p.companyId, from: minutes(p.availableFrom), to: minutes(p.availableTo) },
    ]),
  );
  const on = (map: Map<string, Set<Booking>>, key: string) => [...(map.get(key) ?? [])];

  return {
    bookings,
    panels,
    rooms: input.rooms.map((r) => r.id),
    buffer: input.bufferMinutes,
    add,
    remove,
    inRoom: (id: string) => on(index.room, id),
    onPanel: (id: string) => on(index.panel, id),
    ofStudent: (id: string) => on(index.student, id),
  };
}

export type Board = ReturnType<typeof buildBoard>;
