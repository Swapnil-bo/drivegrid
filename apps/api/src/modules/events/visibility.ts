import type { UserRole } from '@drivegrid/shared';
import { pool } from '../../db/pool.ts';
import type { SessionUser } from '../auth/sessions.ts';

export interface Viewer {
  role: UserRole;
  userId: string;
  companyIds: ReadonlySet<string>;
  panelIds: ReadonlySet<string>;
}

export interface StoredEvent {
  payload: Record<string, unknown>;
  targetStudentIds: string[];
}

interface InterviewEntry {
  companyId: string;
  studentId: string;
  panelId: string;
  previousPanelId: string;
}

export async function loadViewer(user: SessionUser): Promise<Viewer> {
  const ids = async (sql: string) =>
    new Set((await pool.query<{ id: string }>(sql, [user.id])).rows.map((row) => row.id));
  const none = new Set<string>();
  return {
    role: user.role,
    userId: user.id,
    companyIds:
      user.role === 'company' ? await ids('SELECT company_id AS id FROM company_members WHERE user_id = $1') : none,
    panelIds: user.role === 'panelist' ? await ids('SELECT id FROM panels WHERE user_id = $1') : none,
  };
}

/** The part of an event this viewer may receive, or null. Anything not named here is hidden. */
export function visiblePayload(viewer: Viewer, event: StoredEvent): Record<string, unknown> | null {
  const { payload, targetStudentIds } = event;
  if (viewer.role === 'admin') return payload;

  const entries = payload.interviews as InterviewEntry[] | undefined;
  if (!entries) {
    const own = viewer.role === 'company' && viewer.companyIds.has(String(payload.companyId));
    return own ? payload : null;
  }

  if (viewer.role === 'student' && !targetStudentIds.includes(viewer.userId)) return null;
  const mine = entries.filter((entry) => {
    if (viewer.role === 'student') return entry.studentId === viewer.userId;
    if (viewer.role === 'company') return viewer.companyIds.has(entry.companyId);
    return viewer.panelIds.has(entry.panelId) || viewer.panelIds.has(entry.previousPanelId);
  });
  // A swap lists two interviews: drop the one that belongs to someone else.
  return mine.length > 0 ? { ...payload, interviews: mine } : null;
}
