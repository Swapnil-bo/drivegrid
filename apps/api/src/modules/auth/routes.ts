import { USER_ROLES } from '@drivegrid/shared';
import { Router } from 'express';
import { z } from 'zod';
import { withTransaction } from '../../db/pool.ts';
import { NotFoundError } from '../../http/errors.ts';
import { requireAuth } from '../../middleware/auth.ts';
import { DEV_ACCOUNTS } from './devSeed.ts';
import {
  clearSessionCookie, createSession, readSessionToken, revokeSession, setSessionCookie, type SessionUser,
} from './sessions.ts';

const devLoginBody = z.object({ role: z.enum(USER_ROLES) });

export function authRouter({ devLogin }: { devLogin: boolean }): Router {
  const router = Router();

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  router.post('/logout', async (req, res) => {
    const token = readSessionToken(req);
    if (token) await withTransaction((client) => revokeSession(client, token));
    clearSessionCookie(res);
    res.status(204).end();
  });

  // In production the route is never registered, so it answers 404.
  if (devLogin) {
    router.post('/dev-login', async (req, res) => {
      const { role } = devLoginBody.parse(req.body);
      const previous = readSessionToken(req);
      const { user, token } = await withTransaction(async (client) => {
        const { rows } = await client.query<SessionUser>(
          `SELECT id, email, name, role, college_domain AS "collegeDomain"
             FROM users WHERE email = $1 AND role = $2`,
          [DEV_ACCOUNTS[role], role],
        );
        const found = rows[0];
        if (!found) throw new NotFoundError('No dev account yet. Run: pnpm --filter api seed:dev');
        if (previous) await revokeSession(client, previous);
        return { user: found, token: await createSession(client, found.id) };
      });
      setSessionCookie(res, token);
      res.json({ user });
    });
  }

  return router;
}
