import { randomUUID } from 'node:crypto';
import { withTransaction } from '../src/db/pool.ts';
import { createSession } from '../src/modules/auth/sessions.ts';
import { createTenant, insertId } from './fixtures.ts';

export const at = (time: string): string => `2030-01-15T${time}:00.000Z`;

/** A scheduled drive whose panel is free all day, plus one round and two rooms. */
export async function createSchedulingTenant() {
  const tenant = await createTenant();
  return withTransaction(async (client) => {
    await client.query(`UPDATE drives SET status = 'scheduled' WHERE id = $1`, [tenant.driveId]);
    await client.query('UPDATE panels SET available_from = $2, available_to = $3 WHERE id = $1', [
      tenant.panelId,
      at('00:00'),
      at('23:00'),
    ]);
    const roundId = await insertId(
      client,
      `INSERT INTO rounds (company_id, seq, name, duration_min) VALUES ($1, 1, 'Technical', 30)`,
      [tenant.companyId],
    );
    const room = (name: string) =>
      insertId(client, 'INSERT INTO rooms (drive_id, name, capacity) VALUES ($1, $2, 4)', [tenant.driveId, name]);
    return { ...tenant, roundId, roomId: await room('R1'), otherRoomId: await room('R2') };
  });
}

export function shortlistedStudent(domain: string, roundId: string) {
  return withTransaction(async (client) => {
    const id = await insertId(
      client,
      `INSERT INTO users (email, name, role, college_domain) VALUES ($1, 'Student', 'student', $2)`,
      [`${randomUUID()}@${domain}`, domain],
    );
    await client.query('INSERT INTO shortlists (round_id, student_id) VALUES ($1, $2)', [roundId, id]);
    return { id, cookie: `dg_session=${await createSession(client, id)}` };
  });
}

/** A second panel for the same company, so two bookings can differ in panel. */
export function extraPanel(companyId: string) {
  return withTransaction((client) =>
    insertId(
      client,
      `INSERT INTO panels (company_id, name, available_from, available_to) VALUES ($1, $2, $3, $4)`,
      [companyId, `Panel ${randomUUID().slice(0, 6)}`, at('00:00'), at('23:00')],
    ),
  );
}
