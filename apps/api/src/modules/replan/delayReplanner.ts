import { buildBoard, minutes, overlaps, position, type Board, type Booking } from './board.ts';
import { fitAt, type Fit } from './fit.ts';
import type { Change, ChangeReason, DelayInput, DelayPlan } from './types.ts';

const COST = { room: 1, shift: 5, perMinute: 0.1, panel: 8, cascade: 25, unplaced: 1000 };
const STEP = 5;
/** How far another company's interview may be nudged to make way. */
const NUDGE = 60;

const movable = (b: Booking) => b.source.status === 'scheduled' || b.source.status === 'checked_in';

function cost(b: Booking, fit: Fit): number {
  const delta = Math.abs(fit.start - b.start);
  const room = fit.roomId === b.roomId ? 0 : COST.room;
  if (fit.panelId !== b.panelId) return COST.panel + delta * COST.perMinute + room;
  return delta === 0 ? room : COST.shift + delta * COST.perMinute + room;
}

const siblingsOf = (board: Board, panelId: string) =>
  [...board.panels.values()].filter((p) => p.id !== panelId && p.companyId === board.panels.get(panelId)!.companyId);

/** A new home for a blocker that disturbs nobody else: the smallest change in time wins. */
function relocate(board: Board, b: Booking, now: number, delayedPanel: string): Fit | null {
  const panels = [b.panelId, ...siblingsOf(board, b.panelId).map((p) => p.id)].filter((id) => id !== delayedPanel);
  let best: Fit | null = null;
  for (let distance = 0; distance <= NUDGE; distance += STEP) {
    for (const start of distance === 0 ? [b.start] : [b.start - distance, b.start + distance]) {
      if (start < now) continue;
      for (const panelId of panels) {
        const fit = fitAt(board, b, panelId, start, new Set());
        if (fit && fit.blockers.length === 0 && (!best || cost(b, fit) < cost(b, best))) best = fit;
      }
    }
    if (best) return best;
  }
  return null;
}

interface Option {
  fit: Fit;
  total: number;
  cascade?: { booking: Booking; fit: Fit };
}

interface Context {
  board: Board;
  now: number;
  delayedPanel: string;
}

/** An option for `b` at this time, moving at most one other booking and never further than that. */
function option(ctx: Context, b: Booking, panelId: string, start: number, ignore: Set<Booking>): Option | null {
  const { board, now, delayedPanel } = ctx;
  const fit = fitAt(board, b, panelId, start, ignore);
  if (!fit) return null;
  if (fit.blockers.length === 0) return { fit, total: cost(b, fit) };

  const [blocker, ...others] = fit.blockers;
  if (others.length > 0 || !movable(blocker!) || blocker!.start < now || blocker!.panelId === delayedPanel) return null;
  // Put `b` in place first, so that the blocker cannot be sent on top of it.
  const trial = { ...b, panelId, roomId: fit.roomId, start: fit.start, end: fit.end };
  board.remove(b);
  board.add(trial);
  const moved = relocate(board, blocker!, now, delayedPanel);
  board.remove(trial);
  board.add(b);
  if (!moved) return null;
  return { fit, total: cost(b, fit) + COST.cascade + cost(blocker!, moved), cascade: { booking: blocker!, fit: moved } };
}

/** The cheapest way to seat `b` no earlier than `earliest` on its panel, or on a sibling panel. */
function cheapest(ctx: Context, b: Booking, earliest: number, ignoreAt: (end: number) => Set<Booking>): Option | null {
  const { board, now } = ctx;
  const length = b.end - b.start;
  const options: Option[] = [];
  const scan = (panelId: string, from: number) => {
    let cascading = false;
    for (let start = from; start + length <= board.panels.get(panelId)!.to; start += STEP) {
      const found = option(ctx, b, panelId, start, ignoreAt(start + length));
      if (!found) continue;
      if (!found.cascade) return void options.push(found);
      if (!cascading) options.push(found);
      cascading = true;
    }
  };
  // A sibling listed first wins ties, which also frees up the late panel.
  for (const panel of siblingsOf(board, b.panelId)) scan(panel.id, Math.max(b.start, now, panel.from));
  scan(b.panelId, earliest);
  return options.reduce<Option | null>((best, next) => (!best || next.total < best.total ? next : best), null);
}

function attempt(input: DelayInput, pinnedIds: Set<string>) {
  const board = buildBoard(input);
  const now = minutes(input.effectiveFrom);
  const ctx: Context = { board, now, delayedPanel: input.panelId };
  const changes = new Map<string, Change>();

  const apply = (b: Booking, to: Fit, reason: ChangeReason) => {
    const before = position({ ...b, ...original(b) });
    const price = cost(b, to);
    board.remove(b);
    Object.assign(b, { panelId: to.panelId, roomId: to.roomId, start: to.start, end: to.end });
    board.add(b);
    changes.set(b.source.id, {
      interviewId: b.source.id,
      expectedVersion: b.source.version,
      before,
      after: position(b),
      reason,
      cost: price,
    });
  };
  const original = ({ source }: Booking) => ({
    panelId: source.panelId,
    roomId: source.roomId,
    start: minutes(source.startsAt),
    end: minutes(source.endsAt),
  });
  const give = (b: Booking) =>
    changes.set(b.source.id, {
      interviewId: b.source.id,
      expectedVersion: b.source.version,
      before: position(b),
      after: null,
      reason: 'NO_FEASIBLE_SLOT',
      cost: COST.unplaced,
    });

  const mine = board.onPanel(input.panelId).sort((a, b) => a.start - b.start);
  const running = mine.find((b) => b.end > now && (b.source.status === 'in_progress' || (b.start < now && movable(b))));
  const queue = mine.filter((b) => b !== running && movable(b) && b.start >= now);

  // The interview in the chair cannot move: it finishes late, and others make way for it.
  let cursor = 0;
  if (running) {
    const end = running.end + input.delayMinutes;
    const inTheWay = [...new Set([...board.inRoom(running.roomId), ...board.ofStudent(running.studentId)])].filter(
      (o) => o !== running && !queue.includes(o) && overlaps(o, running.end, end),
    );
    const stuck = queue.some((o) => pinnedIds.has(o.source.id) && overlaps(o, running.start, end));
    if (!stuck) apply(running, { ...running, end, blockers: [] }, 'RUNNING_OVER');
    cursor = running.end;
    for (const other of inTheWay) {
      const moved = movable(other) ? relocate(board, other, now, input.panelId) : null;
      if (moved) apply(other, moved, moved.start === other.start ? 'ROOM_TAKEN' : 'STUDENT_CLASH');
      else give(other);
    }
  } else if (queue[0]) {
    cursor = queue[0].start + input.delayMinutes;
  }

  queue.forEach((b, i) => {
    if (pinnedIds.has(b.source.id)) {
      cursor = Math.max(cursor, b.end);
      return give(b);
    }
    const earliest = Math.max(b.start, cursor);
    // Later bookings on the late panel that this one would run into have to move regardless.
    const later = queue.slice(i + 1).filter((o) => !pinnedIds.has(o.source.id));
    const ignoreAt = (end: number) => new Set(later.filter((o) => o.start < end));

    const stay = earliest === b.start ? fitAt(board, b, b.panelId, b.start, ignoreAt(b.end)) : null;
    if (stay && stay.blockers.length === 0 && stay.roomId === b.roomId) {
      cursor = b.end;
      return;
    }
    const best = cheapest(ctx, b, earliest, ignoreAt);
    if (!best) return give(b);
    if (best.cascade) apply(best.cascade.booking, best.cascade.fit, 'STUDENT_CLASH');
    const reassigned = best.fit.panelId !== input.panelId;
    const roomOnly = best.fit.start === b.start;
    apply(b, best.fit, reassigned ? 'PANEL_REASSIGNED' : roomOnly ? 'ROOM_TAKEN' : 'PANEL_DELAY');
    if (!reassigned) cursor = b.end;
  });

  return [...changes.values()];
}

/** Repairs the schedule around one late panel. Everything it does not mention stays as it is. */
export function replanDelay(input: DelayInput): DelayPlan {
  const began = performance.now();
  const pinned = new Set<string>();
  let changes = attempt(input, pinned);
  // A booking with nowhere to go still occupies its old slot, so plan again around it.
  for (;;) {
    const stranded = changes.filter((c) => !c.after && !pinned.has(c.interviewId));
    if (stranded.length === 0) break;
    for (const c of stranded) pinned.add(c.interviewId);
    changes = attempt(input, pinned);
  }

  const moved = changes.filter((c) => c.after);
  const shifted = moved.filter((c) => c.after!.startsAt !== c.before.startsAt || c.after!.endsAt !== c.before.endsAt);
  return {
    changes,
    summary: {
      interviewsMoved: moved.length,
      roomOnlyChanges: moved.filter((c) => !shifted.includes(c) && c.after!.panelId === c.before.panelId).length,
      timeShifts: shifted.length,
      unplaced: changes.length - moved.length,
    },
    totalCost: changes.reduce((sum, c) => sum + c.cost, 0),
    runtimeMs: performance.now() - began,
  };
}
