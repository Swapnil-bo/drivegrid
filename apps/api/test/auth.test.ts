import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env, envSchema } from '../src/config/env.ts';
import { pool, withTransaction } from '../src/db/pool.ts';
import { requireAuth, requireRole } from '../src/middleware/auth.ts';
import { errorHandler } from '../src/middleware/errorHandler.ts';
import { seedDevData } from '../src/modules/auth/devSeed.ts';
import { hashToken } from '../src/modules/auth/sessions.ts';

const app = createApp();

beforeAll(() => withTransaction(seedDevData));
afterAll(() => pool.end());

function devLogin(role: string, cookie = '') {
  return request(app).post('/auth/dev-login').set('Origin', env.WEB_ORIGIN).set('Cookie', cookie).send({ role });
}

/** Signs in and returns the "dg_session=..." pair plus the full Set-Cookie line. */
async function signIn(role: string) {
  const res = await devLogin(role);
  expect(res.status).toBe(200);
  const header = res.get('Set-Cookie')?.[0] ?? '';
  const cookie = header.split(';')[0] ?? '';
  return { header, cookie, token: cookie.split('=')[1] ?? '' };
}

const me = (cookie: string) => request(app).get('/auth/me').set('Cookie', cookie);

const setSession = (token: string, assignment: string) =>
  pool.query(`UPDATE sessions SET ${assignment} WHERE token_hash = $1`, [hashToken(token)]);

describe('sessions', () => {
  it('sets a hardened cookie that identifies the user', async () => {
    const { header, cookie } = await signIn('student');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    expect(header).not.toContain('Secure');
    const res = await me(cookie);
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('student');
  });

  it('stores only a hash of the token', async () => {
    const { token } = await signIn('student');
    const count = async (value: string) =>
      (await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [value])).rowCount;
    expect(await count(token)).toBe(0);
    expect(await count(hashToken(token))).toBe(1);
  });

  it('rejects a missing or unknown session', async () => {
    expect((await me('')).status).toBe(401);
    expect((await me('dg_session=made-up')).status).toBe(401);
  });

  it('revokes the session on logout', async () => {
    const { cookie } = await signIn('admin');
    const res = await request(app).post('/auth/logout').set('Origin', env.WEB_ORIGIN).set('Cookie', cookie);
    expect(res.status).toBe(204);
    expect((await me(cookie)).status).toBe(401);
  });

  it('revokes the old session when switching accounts', async () => {
    const { cookie } = await signIn('student');
    expect((await devLogin('admin', cookie)).status).toBe(200);
    expect((await me(cookie)).status).toBe(401);
  });

  it('extends an active session but never past its maximum age', async () => {
    const { cookie, token } = await signIn('student');
    await setSession(token, `expires_at = now() + interval '1 minute'`);
    const res = await me(cookie);
    expect(res.status).toBe(200);
    expect(res.get('Set-Cookie')).toBeDefined();
    const { rows } = await pool.query<{ extended: boolean }>(
      `SELECT expires_at > now() + interval '1 hour' AS extended FROM sessions WHERE token_hash = $1`,
      [hashToken(token)],
    );
    expect(rows[0]?.extended).toBe(true);

    await setSession(token, `created_at = now() - interval '30 days'`);
    expect((await me(cookie)).status).toBe(401);
  });

  it('rejects an expired session', async () => {
    const { cookie, token } = await signIn('student');
    await setSession(token, `expires_at = now() - interval '1 second'`);
    expect((await me(cookie)).status).toBe(401);
  });
});

describe('CSRF origin check', () => {
  it.each(['', 'https://evil.example', 'null'])('blocks a POST with origin "%s"', async (origin) => {
    const req = request(app).post('/auth/logout');
    if (origin) req.set('Origin', origin);
    expect((await req).status).toBe(403);
  });

  it('accepts a matching Referer when Origin is absent', async () => {
    const res = await request(app).post('/auth/logout').set('Referer', `${env.WEB_ORIGIN}/some/page`);
    expect(res.status).toBe(204);
  });
});

describe('role guard', () => {
  const guarded = express();
  guarded.get('/admin-only', requireAuth, requireRole('admin'), (_req, res) => {
    res.json({ ok: true });
  });
  guarded.use(errorHandler);

  it.each([['admin', 200], ['student', 403], ['company', 403], ['panelist', 403]])(
    'answers %s with %i',
    async (role, status) => {
      const { cookie } = await signIn(role);
      expect((await request(guarded).get('/admin-only').set('Cookie', cookie)).status).toBe(status);
    },
  );
});

describe('production safety', () => {
  it('assumes production when NODE_ENV is not set', () => {
    expect(envSchema.parse({ DATABASE_URL: 'postgres://localhost/x' }).NODE_ENV).toBe('production');
  });

  it('has no dev login in production', async () => {
    const production = createApp({ ...env, NODE_ENV: 'production' });
    const res = await request(production).post('/auth/dev-login').set('Origin', env.WEB_ORIGIN).send({ role: 'admin' });
    expect(res.status).toBe(404);
  });
});
