/** Pure data: nothing in this folder may import Express, Postgres or Redis. */
export interface SolveInput {
  window: { start: string; end: string };
  slotMinutes: 5 | 15;
  /** Minimum break between one round ending and the same company's next round starting. */
  bufferMinutes: number;
  companies: { id: string; priorityWeight: number }[];
  rounds: { id: string; companyId: string; seq: number; durationMin: number }[];
  panels: { id: string; companyId: string; availableFrom: string; availableTo: string }[];
  rooms: { id: string }[];
  shortlists: { studentId: string; roundId: string; priorityWeight: number }[];
  /** Fixed bookings. The solver works around them and never moves them. */
  pinned: Placement[];
}

export interface Placement {
  studentId: string;
  roundId: string;
  panelId: string;
  roomId: string;
  startsAt: string;
  endsAt: string;
}

export type UnplacedReason = 'NO_PANEL' | 'NO_ROOM' | 'NO_FREE_SLOT' | 'PREVIOUS_ROUND_UNPLACED';

export interface SolveResult {
  /** New placements only. Pinned ones are not repeated. */
  placements: Placement[];
  unplaced: { studentId: string; roundId: string; reason: UnplacedReason }[];
  stats: {
    placedPct: number;
    totalScore: number;
    studentAvgWaitMin: number;
    runtimeMs: number;
    iterations: number;
  };
}
