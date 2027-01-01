import { overlaps, type Board, type Booking } from './board.ts';

export interface Fit {
  panelId: string;
  roomId: string;
  start: number;
  end: number;
  /** The student's other bookings that would have to move for this to work. */
  blockers: Booking[];
}

/**
 * Whether `b` can sit at this panel and time. A busy room is solved by picking another one; the
 * student's own clashes and round order are reported as blockers. `ignore` holds bookings that
 * are about to move anyway.
 */
export function fitAt(board: Board, b: Booking, panelId: string, start: number, ignore: Set<Booking>): Fit | null {
  const end = start + (b.end - b.start);
  const panel = board.panels.get(panelId)!;
  if (start < panel.from || end > panel.to) return null;
  const counts = (other: Booking) => other !== b && !ignore.has(other);
  if (board.onPanel(panelId).some((o) => counts(o) && overlaps(o, start, end))) return null;

  const free = (roomId: string) => !board.inRoom(roomId).some((o) => counts(o) && overlaps(o, start, end));
  const roomId = free(b.roomId) ? b.roomId : board.rooms.find(free);
  if (!roomId) return null;

  const blockers = board.ofStudent(b.studentId).filter((o) => {
    if (!counts(o)) return false;
    if (overlaps(o, start, end)) return true;
    if (o.source.companyId !== b.source.companyId || o.source.status === 'no_show') return false;
    if (o.seq > b.seq) return o.start < end + board.buffer;
    return o.seq < b.seq && start < o.end + board.buffer;
  });
  return { panelId, roomId, start, end, blockers };
}
