import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { withTransaction } from '../src/db/pool.ts';
import { makeAdmin } from '../src/modules/auth/accounts.ts';
import { createSession } from '../src/modules/auth/sessions.ts';

export async function insertId(client: pg.PoolClient, sql: string, params: unknown[]): Promise<string> {
  const { rows } = await client.query<{ id: string }>(`${sql} RETURNING id`, params);
  if (!rows[0]) throw new Error(`Insert returned no id: ${sql}`);
  return rows[0].id;
}

/** A separate college with its admin, one drive, one company and one panel. */
export function createTenant() {
  return withTransaction(async (client) => {
    const domain = `t-${randomUUID().slice(0, 8)}.test`;
    const adminEmail = `admin@${domain}`;
    await makeAdmin(client, adminEmail, 'Admin');
    const user = await client.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [adminEmail]);
    const driveId = await insertId(
      client,
      `INSERT INTO drives (college_id, name, date) SELECT id, 'Drive', current_date FROM colleges WHERE domain = $1`,
      [domain],
    );
    const companyId = await insertId(client, `INSERT INTO companies (drive_id, name) VALUES ($1, 'Acme')`, [driveId]);
    const panelId = await insertId(
      client,
      `INSERT INTO panels (company_id, name, available_from, available_to)
       VALUES ($1, 'Panel A', now(), now() + interval '8 hours')`,
      [companyId],
    );
    const adminCookie = `dg_session=${await createSession(client, user.rows[0]!.id)}`;
    return { domain, adminEmail, adminCookie, driveId, companyId, panelId };
  });
}

export function studentCookie(domain: string) {
  return withTransaction(async (client) => {
    const id = await insertId(
      client,
      `INSERT INTO users (email, name, role, college_domain) VALUES ($1, 'Student', 'student', $2)`,
      [`${randomUUID()}@${domain}`, domain],
    );
    return `dg_session=${await createSession(client, id)}`;
  });
}
