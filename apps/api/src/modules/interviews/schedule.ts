import type { ScheduleEntry } from '@drivegrid/shared';
import { pool } from '../../db/pool.ts';
import type { SessionUser } from '../auth/sessions.ts';
import { INTERVIEW_COLUMNS, toInterview, type InterviewRow } from './repository.ts';

type ScheduleRow = InterviewRow & Omit<ScheduleEntry, keyof InterviewRow | 'slot'>;

/**
 * Role scoping lives in the WHERE clause, so other people's rows never leave the database.
 * The caller must already have checked that the user may see this drive.
 */
export async function readSchedule(driveId: string, user: SessionUser): Promise<ScheduleEntry[]> {
  const { rows } = await pool.query<ScheduleRow>(
    `SELECT ${INTERVIEW_COLUMNS}, c.name AS "companyName", r.name AS "roundName",
            p.name AS "panelName", m.name AS "roomName", u.name AS "studentName"
       FROM interviews i
       JOIN companies c ON c.id = i.company_id
       JOIN rounds r    ON r.id = i.round_id
       JOIN panels p    ON p.id = i.panel_id
       JOIN rooms m     ON m.id = i.room_id
       JOIN users u     ON u.id = i.student_id
      WHERE i.drive_id = $1
        AND CASE $2::text
              WHEN 'admin'    THEN true
              WHEN 'company'  THEN EXISTS (SELECT 1 FROM company_members cm
                                            WHERE cm.company_id = i.company_id AND cm.user_id = $3)
              WHEN 'panelist' THEN p.user_id = $3
              WHEN 'student'  THEN i.student_id = $3
              ELSE false
            END
      ORDER BY lower(i.during), m.name, i.id`,
    [driveId, user.role, user.id],
  );
  return rows.map(toInterview);
}
