import type { SessionUser } from '../auth/sessions.ts';

/** SQL condition over "drives d JOIN colleges g": which drives a user may see. Uses $1 to $3. */
export const VISIBLE_DRIVE = `CASE $1::text
  WHEN 'admin'    THEN g.domain = $2
  WHEN 'student'  THEN g.domain = $2 AND d.status <> 'draft'
  WHEN 'company'  THEN EXISTS (SELECT 1 FROM companies c JOIN company_members m ON m.company_id = c.id
                                WHERE c.drive_id = d.id AND m.user_id = $3)
  WHEN 'panelist' THEN EXISTS (SELECT 1 FROM companies c JOIN panels p ON p.company_id = c.id
                                WHERE c.drive_id = d.id AND p.user_id = $3)
  ELSE false
END`;

export const visibilityParams = (user: SessionUser) => [user.role, user.collegeDomain, user.id];
