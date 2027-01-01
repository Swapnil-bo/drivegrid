import { createHash, randomBytes } from 'node:crypto';
import type { UserRole } from '@drivegrid/shared';
import type { CookieOptions, Request, Response } from 'express';
import type pg from 'pg';
import { env } from '../../config/env.ts';
import { pool } from '../../db/pool.ts';

const COOKIE = 'dg_session';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  collegeDomain: string | null;
}

/** Only this hash is stored, so a leaked database cannot be used to sign in. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export async function createSession(client: pg.PoolClient, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await client.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [hashToken(token), userId, env.SESSION_IDLE_HOURS],
  );
  return token;
}

export async function revokeSession(client: pg.PoolClient, token: string): Promise<void> {
  await client.query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [
    hashToken(token),
  ]);
}

/**
 * Rolling expiry with a hard maximum age. It writes only once less than half of the idle
 * window is left, not on every request.
 */
export async function resolveSession(token: string): Promise<{ user: SessionUser; refreshed: boolean } | null> {
  const hash = hashToken(token);
  const { rows } = await pool.query<SessionUser & { stale: boolean }>(
    `SELECT u.id, u.email, u.name, u.role, u.college_domain AS "collegeDomain",
            s.expires_at < now() + make_interval(hours => $2) / 2 AS stale
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND s.created_at > now() - make_interval(days => $3)`,
    [hash, env.SESSION_IDLE_HOURS, env.SESSION_MAX_DAYS],
  );
  const row = rows[0];
  if (!row) return null;

  const { stale, ...user } = row;
  if (stale) {
    await pool.query(
      `UPDATE sessions
          SET expires_at = LEAST(now() + make_interval(hours => $2), created_at + make_interval(days => $3))
        WHERE token_hash = $1`,
      [hash, env.SESSION_IDLE_HOURS, env.SESSION_MAX_DAYS],
    );
  }
  return { user, refreshed: stale };
}

/** For long-lived streams. Unlike resolveSession, it never extends the session. */
export async function isSessionActive(token: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM sessions
      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
        AND created_at > now() - make_interval(days => $2)`,
    [hashToken(token), env.SESSION_MAX_DAYS],
  );
  return rowCount === 1;
}

export function readCookie(req: Request, wanted: string): string | undefined {
  for (const pair of req.headers.cookie?.split(';') ?? []) {
    const [name, value] = pair.trim().split('=');
    if (name === wanted && value) return value;
  }
  return undefined;
}

export const readSessionToken = (req: Request): string | undefined => readCookie(req, COOKIE);

const cookieOptions = (res: Response): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: res.app.locals.secureCookies === true,
  path: '/',
});

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(COOKIE, token, { ...cookieOptions(res), maxAge: env.SESSION_IDLE_HOURS * 3_600_000 });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE, cookieOptions(res));
}
