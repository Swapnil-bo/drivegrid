import type { UserRole } from '@drivegrid/shared';
import type pg from 'pg';
import { z } from 'zod';
import { ConflictError, ForbiddenError, UnauthorizedError } from '../../http/errors.ts';
import type { GoogleClaims } from './google.ts';

export interface GoogleIdentity {
  email: string;
  name: string;
  domain: string;
}

export function studentIdentity(claims: GoogleClaims, nonce: string, allowed: readonly string[]): GoogleIdentity {
  if (claims.nonce !== nonce) throw new UnauthorizedError('Google sign-in could not be verified.');
  // `hd` exists only on Google Workspace accounts, so gmail.com accounts stop here.
  const domain = claims.hd?.toLowerCase();
  if (!domain || !allowed.includes(domain)) throw new ForbiddenError('Use your college Google account.');
  if (!claims.email || claims.email_verified !== true) {
    throw new ForbiddenError('Your Google email is not verified.');
  }
  const email = claims.email.toLowerCase();
  return { email, name: claims.name?.trim() || email, domain };
}

async function ensureCollege(client: pg.PoolClient, domain: string): Promise<void> {
  await client.query('INSERT INTO colleges (name, domain) VALUES ($1, $1) ON CONFLICT (domain) DO NOTHING', [
    domain,
  ]);
}

/** A new email becomes a student. An existing account keeps its role, so admins stay admins. */
export async function findOrCreateGoogleUser(
  client: pg.PoolClient,
  { email, name, domain }: GoogleIdentity,
): Promise<{ id: string; role: UserRole }> {
  await ensureCollege(client, domain);
  const { rows } = await client.query<{ id: string; role: UserRole }>(
    `INSERT INTO users (email, name, role, college_domain) VALUES ($1, $2, 'student', $3)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
     RETURNING id, role`,
    [email, name, domain],
  );
  if (!rows[0]) throw new Error('User upsert returned no row');
  return rows[0];
}

/** The only way to create an admin. It needs database access, not an HTTP request. */
export async function makeAdmin(client: pg.PoolClient, rawEmail: string, name: string): Promise<string> {
  const email = z.email().parse(rawEmail.trim().toLowerCase());
  const domain = email.slice(email.indexOf('@') + 1);
  await ensureCollege(client, domain);
  const { rowCount } = await client.query(
    `INSERT INTO users (email, name, role, college_domain) VALUES ($1, $2, 'admin', $3)
     ON CONFLICT (email) DO UPDATE SET role = 'admin', college_domain = EXCLUDED.college_domain
       WHERE users.role IN ('admin', 'student')`,
    [email, name, domain],
  );
  if (rowCount !== 1) throw new ConflictError(`${email} is a company or panelist account.`);
  return domain;
}
