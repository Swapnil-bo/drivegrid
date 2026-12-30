import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool, withTransaction } from '../src/db/pool.ts';
import { makeAdmin } from '../src/modules/auth/accounts.ts';
import { createGoogleProvider, type GoogleClaims, type GoogleProvider } from '../src/modules/auth/google.ts';

const config = { ...env, ALLOWED_STUDENT_DOMAINS: ['college.test'] };

// Stands in for Google: each test decides what the verified token says.
let claims: GoogleClaims = {};
let usedVerifier = '';
const fakeGoogle: GoogleProvider = {
  authorizationUrl: (params) => `https://google.test/auth?${new URLSearchParams(params)}`,
  exchange: async (_code, verifier) => {
    usedVerifier = verifier;
    return claims;
  },
};
const app = createApp(config, fakeGoogle);

afterAll(() => pool.end());

async function start() {
  const res = await request(app).get('/auth/google');
  expect(res.status).toBe(302);
  const cookie = res.get('Set-Cookie')?.[0]?.split(';')[0] ?? '';
  return { cookie, params: new URL(res.get('Location') ?? '').searchParams };
}

async function signIn(answer: GoogleClaims, override: { state?: string; cookie?: string } = {}) {
  const { cookie, params } = await start();
  claims = { email_verified: true, nonce: params.get('nonce') ?? '', ...answer };
  const res = await request(app)
    .get('/auth/google/callback')
    .query({ code: 'from-google', state: override.state ?? params.get('state') })
    .set('Cookie', override.cookie ?? cookie);
  const session = res.get('Set-Cookie')?.find((c) => c.startsWith('dg_session='))?.split(';')[0];
  return { res, session, challenge: params.get('codeChallenge') };
}

const student = () => ({ email: `${randomUUID()}@college.test`, hd: 'college.test', name: 'Asha' });
const me = (cookie = '') => request(app).get('/auth/me').set('Cookie', cookie);
const accounts = async (email: string) =>
  (await pool.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount;

describe('Google sign-in', () => {
  it('signs in a college student and returns to the web app', async () => {
    const { res, session } = await signIn(student());
    expect(res.status).toBe(303);
    expect(res.get('Location')).toBe(config.WEB_ORIGIN);
    expect((await me(session)).body.user).toMatchObject({ role: 'student', collegeDomain: 'college.test' });
  });

  it.each([
    ['a consumer gmail account', { email: 'someone@gmail.com' }],
    ['another organisation', { email: 'someone@other.test', hd: 'other.test' }],
    ['an unverified email', { email: 'new@college.test', hd: 'college.test', email_verified: false }],
  ])('rejects %s with 403', async (_label, answer) => {
    const { res, session } = await signIn(answer);
    expect(res.status).toBe(403);
    expect(session).toBeUndefined();
    expect(await accounts(answer.email)).toBe(0);
  });

  it('rejects a token made for a different sign-in', async () => {
    expect((await signIn({ ...student(), nonce: 'replayed' })).res.status).toBe(401);
  });

  it('rejects a wrong state or a missing cookie', async () => {
    expect((await signIn(student(), { state: 'forged' })).res.status).toBe(403);
    expect((await signIn(student(), { cookie: '' })).res.status).toBe(403);
  });

  it('proves it started the flow with PKCE', async () => {
    const { challenge } = await signIn(student());
    expect(createHash('sha256').update(usedVerifier).digest('base64url')).toBe(challenge);
  });

  it('keeps one account per email', async () => {
    const answer = student();
    await signIn(answer);
    await signIn(answer);
    expect(await accounts(answer.email)).toBe(1);
  });

  it('keeps an existing admin as admin', async () => {
    const answer = student();
    await withTransaction((client) => makeAdmin(client, answer.email, 'Placement Cell'));
    const { session } = await signIn(answer);
    expect((await me(session)).body.user.role).toBe('admin');
  });

  it('will not turn a company account into an admin', async () => {
    const email = `${randomUUID()}@acme.test`;
    await pool.query(`INSERT INTO users (email, name, role) VALUES ($1, 'Recruiter', 'company')`, [email]);
    await expect(withTransaction((client) => makeAdmin(client, email, 'X'))).rejects.toThrow('company or panelist');
  });

  it('asks the real Google for state, nonce and PKCE', () => {
    const google = createGoogleProvider({ ...config, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
    const url = new URL(google!.authorizationUrl({ state: 's', nonce: 'n', codeChallenge: 'c' }));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      state: 's', nonce: 'n', code_challenge: 'c', code_challenge_method: 'S256', hd: 'college.test',
    });
  });

  it('answers 503 until credentials are configured', async () => {
    expect((await request(createApp(config, null)).get('/auth/google')).status).toBe(503);
  });
});
