import type { InterviewStatus } from '@drivegrid/shared';

export interface Position {
  panelId: string;
  roomId: string;
  startsAt: string;
  endsAt: string;
}

export interface ReplanInterview extends Position {
  id: string;
  studentId: string;
  companyId: string;
  roundId: string;
  status: InterviewStatus;
  version: number;
}

export interface DelayInput {
  panelId: string;
  delayMinutes: number;
  effectiveFrom: string;
  /** Minimum break between one round ending and the same company's next round starting. */
  bufferMinutes: number;
  panels: { id: string; companyId: string; availableFrom: string; availableTo: string }[];
  rooms: { id: string }[];
  rounds: { id: string; seq: number }[];
  /** Every non-cancelled interview of the drive, plus these students' bookings elsewhere. */
  interviews: ReplanInterview[];
}

export type ChangeReason =
  | 'PANEL_DELAY'
  | 'RUNNING_OVER'
  | 'PANEL_REASSIGNED'
  | 'ROOM_TAKEN'
  | 'STUDENT_CLASH'
  | 'NO_FEASIBLE_SLOT';

export interface Change {
  interviewId: string;
  expectedVersion: number;
  before: Position;
  /** null: nothing fits, so an admin has to handle it. The booking stays where it is. */
  after: Position | null;
  reason: ChangeReason;
  cost: number;
}

export interface DelayPlan {
  changes: Change[];
  summary: { interviewsMoved: number; roomOnlyChanges: number; timeShifts: number; unplaced: number };
  totalCost: number;
  runtimeMs: number;
}
