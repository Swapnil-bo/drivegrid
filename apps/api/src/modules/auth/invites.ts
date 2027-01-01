import { randomBytes } from 'node:crypto';
import { appendDriveEvent } from '../events/eventStore.ts';
import { driveTransaction, pool } from '../../db/pool.ts';
import { ConflictError, GoneError, HttpError, NotFoundError } from '../../http/errors.ts';
import { createSession, hashToken, revokeSession } from './sessions.ts';

export type NewInvite = { companyId: string; email: string; expiresInHours: number } & (
  | { role: 'company' }
  | { role: 'panelist'; panelId: string }
);

/** Returns the raw token exactly once. Only its hash is stored. */
export async function createInvite(driveId: string, adminId: string, invite: NewInvite) {
  const token = randomBytes(32).toString('base64url');
  const panelId = invite.role === 'panelist' ? invite.panelId : null;

  const expiresAt = await driveTransaction(driveId, async (client) => {
    const target = await client.query(
      `SELECT 1 FROM companies c
        WHERE c.id = $1 AND c.drive_id = $2
          AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM panels p WHERE p.id = $3 AND p.company_id = c.id))`,
      [invite.companyId, driveId, panelId],
    );
    if (target.rowCount !== 1) throw new NotFoundError('No such company or panel in this drive.');

    const { rows } = await client.query<{ expiresAt: Date }>(
      `INSERT INTO invite_tokens (token_hash, email, role, company_id, panel_id, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(hours => $7))
       RETURNING expires_at AS "expiresAt"`,
      [hashToken(token), invite.email, invite.role, invite.companyId, panelId, adminId, invite.expiresInHours],
    );
    await appendDriveEvent(client, {
      driveId,
      actorId: adminId,
      type: 'invite.created',
      payload: { companyId: invite.companyId, role: invite.role },
    });
    return rows[0]?.expiresAt;
  });
  return { token, expiresAt };
}

interface ClaimedInvite {
  email: string;
  role: 'company' | 'panelist';
  companyId: string;
  panelId: string | null;
}

/** Uses up the token, finds or creates the account, links it and signs in, all or nothing. */
export async function acceptInvite(token: string, name: string, previousSession: string | undefined) {
  const hash = hashToken(token);
  const found = await pool.query<{ driveId: string }>(
    `SELECT c.drive_id AS "driveId" FROM invite_tokens i JOIN companies c ON c.id = i.company_id
      WHERE i.token_hash = $1`,
    [hash],
  );
  const driveId = found.rows[0]?.driveId;
  if (!driveId) throw new HttpError(400, 'INVALID_INVITE', 'This invite link is not valid.');

  return driveTransaction(driveId, async (client) => {
    // One statement checks and consumes, so two requests cannot both win.
    const claimed = await client.query<ClaimedInvite>(
      `UPDATE invite_tokens SET consumed_at = now()
        WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now()
        RETURNING email, role, company_id AS "companyId", panel_id AS "panelId"`,
      [hash],
    );
    const invite = claimed.rows[0];
    if (!invite) throw new GoneError('This invite link has already been used or has expired.');

    const account = await client.query<{ id: string; role: string }>(
      `INSERT INTO users (email, name, role) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
       RETURNING id, role`,
      [invite.email, name, invite.role],
    );
    const user = account.rows[0];
    // Never sign a link holder into an account of another kind, such as an admin's.
    if (!user || user.role !== invite.role) {
      throw new ConflictError('That email already belongs to a different kind of account.');
    }

    if (invite.role === 'company') {
      await client.query(
        'INSERT INTO company_members (company_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [invite.companyId, user.id],
      );
    } else {
      await client.query('UPDATE panels SET user_id = $1 WHERE id = $2', [user.id, invite.panelId]);
    }
    await appendDriveEvent(client, {
      driveId,
      actorId: user.id,
      type: 'invite.accepted',
      payload: { companyId: invite.companyId, role: invite.role },
    });
    if (previousSession) await revokeSession(client, previousSession);
    return { user: { id: user.id, role: invite.role }, sessionToken: await createSession(client, user.id) };
  });
}
