import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool } from '../src/db/pool.ts';
import { hashToken } from '../src/modules/auth/sessions.ts';
import { createTenant, studentCookie } from './fixtures.ts';

const app = createApp();
let tenant: Awaited<ReturnType<typeof createTenant>>;

beforeAll(async () => {
  tenant = await createTenant();
});
afterAll(() => pool.end());

const post = (path: string, cookie: string, body: object) =>
  request(app).post(path).set('Origin', env.WEB_ORIGIN).set('Cookie', cookie).send(body);

const email = () => `${randomUUID()}@acme.test`;
const invite = (body: object = {}, cookie = tenant.adminCookie, driveId = tenant.driveId) =>
  post(`/drives/${driveId}/invites`, cookie, {
    role: 'company', companyId: tenant.companyId, email: email(), ...body,
  });
const accept = (token: string) => post('/auth/invites/accept', '', { token, name: 'Ravi' });

async function newToken(body: object = {}): Promise<string> {
  const res = await invite(body);
  expect(res.status).toBe(201);
  return res.body.token;
}

const consumedAt = async (token: string) =>
  (await pool.query('SELECT consumed_at FROM invite_tokens WHERE token_hash = $1', [hashToken(token)])).rows[0]
    ?.consumed_at;

describe('invite links', () => {
  it('stores only the hash and puts the token after #', async () => {
    const res = await invite();
    expect(res.body.url).toBe(`${env.WEB_ORIGIN}/invite#${res.body.token}`);
    const raw = await pool.query('SELECT 1 FROM invite_tokens WHERE token_hash = $1', [res.body.token]);
    expect(raw.rowCount).toBe(0);
  });

  it('creates the recruiter, links the company and signs them in', async () => {
    const res = await accept(await newToken());
    expect(res.status).toBe(200);
    const cookie = res.get('Set-Cookie')?.[0]?.split(';')[0] ?? '';
    const me = await request(app).get('/auth/me').set('Cookie', cookie);
    expect(me.body.user.role).toBe('company');
    const links = await pool.query('SELECT 1 FROM company_members WHERE company_id = $1 AND user_id = $2', [
      tenant.companyId, res.body.user.id,
    ]);
    expect(links.rowCount).toBe(1);
  });

  it('gives a panelist their panel', async () => {
    const res = await accept(await newToken({ role: 'panelist', panelId: tenant.panelId }));
    const panel = await pool.query('SELECT user_id FROM panels WHERE id = $1', [tenant.panelId]);
    expect(panel.rows[0].user_id).toBe(res.body.user.id);
  });

  it('works once: a second use gets 410', async () => {
    const token = await newToken();
    expect((await accept(token)).status).toBe(200);
    expect((await accept(token)).status).toBe(410);
  });

  it('lets only one of 10 simultaneous requests win', async () => {
    const token = await newToken();
    const results = await Promise.all(Array.from({ length: 10 }, () => accept(token)));
    expect(results.map((r) => r.status).sort()).toEqual([200, ...Array(9).fill(410)]);
  });

  it('refuses an expired token with 410 and an unknown one with 400', async () => {
    const token = await newToken();
    await pool.query(`UPDATE invite_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`, [
      hashToken(token),
    ]);
    expect((await accept(token)).status).toBe(410);
    expect((await accept('x'.repeat(43))).status).toBe(400);
  });

  it('never signs the link holder into an admin account', async () => {
    const token = await newToken({ email: tenant.adminEmail });
    const res = await accept(token);
    expect(res.status).toBe(409);
    expect(res.get('Set-Cookie')).toBeUndefined();
    expect(await consumedAt(token)).toBeNull();
  });

  it('is limited to admins of the same college', async () => {
    expect((await invite({}, '')).status).toBe(401);
    expect((await invite({}, await studentCookie(tenant.domain))).status).toBe(403);
    const outsider = await createTenant();
    expect((await invite({}, outsider.adminCookie)).status).toBe(404);
  });

  it('rejects a company or panel from another drive', async () => {
    const other = await createTenant();
    expect((await invite({ companyId: other.companyId })).status).toBe(404);
    expect((await invite({ role: 'panelist', panelId: other.panelId })).status).toBe(404);
  });

  it('logs ordered events without emails or tokens', async () => {
    const address = email();
    const token = await newToken({ email: address });
    await accept(token);
    const { rows } = await pool.query<{ seq: number; type: string; payload: object }>(
      'SELECT seq, type, payload FROM drive_events WHERE drive_id = $1 ORDER BY seq',
      [tenant.driveId],
    );
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, index) => index + 1));
    expect(rows.slice(-2).map((r) => r.type)).toEqual(['invite.created', 'invite.accepted']);
    expect(JSON.stringify(rows)).not.toContain(address);
    expect(JSON.stringify(rows)).not.toContain(token);
  });
});
