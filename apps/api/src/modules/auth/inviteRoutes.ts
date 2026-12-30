import { Router } from 'express';
import { z } from 'zod';
import { acceptInvite, createInvite } from './invites.ts';
import { readSessionToken, setSessionCookie } from './sessions.ts';

const common = {
  companyId: z.uuid(),
  email: z.email().transform((value) => value.toLowerCase()),
  expiresInHours: z.int().min(1).max(168).default(72),
};
const newInvite = z.discriminatedUnion('role', [
  z.object({ role: z.literal('company'), ...common }),
  z.object({ role: z.literal('panelist'), panelId: z.uuid(), ...common }),
]);
const acceptBody = z.object({ token: z.string().min(20).max(200), name: z.string().trim().min(1).max(100) });

/** Mounted at /drives/:id/invites, behind the admin and drive guards. */
export function driveInviteRouter(webOrigin: string): Router {
  const router = Router({ mergeParams: true });
  router.post('/', async (req, res) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { token, expiresAt } = await createInvite(id, req.user!.id, newInvite.parse(req.body));
    // Browsers never send what follows '#' to a server, which keeps the token out of access logs.
    res.status(201).json({ token, url: `${webOrigin}/invite#${token}`, expiresAt });
  });
  return router;
}

/** Acceptance is a POST, so email scanners that open links cannot use up the token. */
export function acceptInviteRouter(): Router {
  const router = Router();
  router.post('/accept', async (req, res) => {
    const { token, name } = acceptBody.parse(req.body);
    const { user, sessionToken } = await acceptInvite(token, name, readSessionToken(req));
    setSessionCookie(res, sessionToken);
    res.json({ user });
  });
  return router;
}
