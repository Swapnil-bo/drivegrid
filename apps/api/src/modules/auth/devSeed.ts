import type { UserRole } from '@drivegrid/shared';
import type pg from 'pg';

const DOMAIN = 'dev.college.test';

export const DEV_ACCOUNTS: Record<UserRole, string> = {
  admin: `admin@${DOMAIN}`,
  student: `student@${DOMAIN}`,
  company: 'recruiter@acme.test',
  panelist: 'panelist@acme.test',
};

async function idOf(client: pg.PoolClient, sql: string, params: unknown[]): Promise<string> {
  const { rows } = await client.query<{ id: string }>(sql, params);
  if (!rows[0]) throw new Error(`No row returned: ${sql}`);
  return rows[0].id;
}

/** The four dev accounts and a small drive around them. Safe to run repeatedly. */
export async function seedDevData(client: pg.PoolClient): Promise<void> {
  const collegeId = await idOf(
    client,
    `INSERT INTO colleges (name, domain) VALUES ('Dev College', $1)
     ON CONFLICT (domain) DO UPDATE SET domain = EXCLUDED.domain RETURNING id`,
    [DOMAIN],
  );
  const account = (role: UserRole, name: string, domain: string | null) =>
    idOf(
      client,
      `INSERT INTO users (email, name, role, college_domain) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`,
      [DEV_ACCOUNTS[role], name, role, domain],
    );
  await account('admin', 'Dev Admin', DOMAIN);
  await account('student', 'Dev Student', DOMAIN);
  const recruiterId = await account('company', 'Dev Recruiter', null);
  const panelistId = await account('panelist', 'Dev Panelist', null);

  const existing = await client.query<{ id: string }>(
    `SELECT id FROM drives WHERE college_id = $1 AND name = 'Dev Drive'`,
    [collegeId],
  );
  const driveId =
    existing.rows[0]?.id ??
    (await idOf(
      client,
      `INSERT INTO drives (college_id, name, date) VALUES ($1, 'Dev Drive', current_date) RETURNING id`,
      [collegeId],
    ));
  const companyId = await idOf(
    client,
    `INSERT INTO companies (drive_id, name) VALUES ($1, 'Acme')
     ON CONFLICT (drive_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [driveId],
  );
  await client.query(
    'INSERT INTO company_members (company_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [companyId, recruiterId],
  );
  await client.query(
    `INSERT INTO rounds (company_id, seq, name, duration_min) VALUES ($1, 1, 'Technical', 30)
     ON CONFLICT DO NOTHING`,
    [companyId],
  );
  await client.query(
    `INSERT INTO panels (company_id, name, user_id, available_from, available_to)
     VALUES ($1, 'Panel A', $2, current_date + time '09:00', current_date + time '17:00')
     ON CONFLICT DO NOTHING`,
    [companyId, panelistId],
  );
  await client.query(
    `INSERT INTO rooms (drive_id, name, capacity) VALUES ($1, 'Room 101', 4) ON CONFLICT DO NOTHING`,
    [driveId],
  );
}
