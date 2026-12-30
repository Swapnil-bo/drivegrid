import { createHash, randomBytes } from 'node:crypto';
import { type CookieOptions, type Response, Router } from 'express';
import type { Env } from '../../config/env.ts';
import { withTransaction } from '../../db/pool.ts';
import { ForbiddenError, HttpError, UnauthorizedError } from '../../http/errors.ts';
import { findOrCreateGoogleUser, studentIdentity } from './accounts.ts';
import type { GoogleProvider } from './google.ts';
import { createSession, readCookie, readSessionToken, revokeSession, setSessionCookie } from './sessions.ts';

const OAUTH_COOKIE = 'dg_oauth';
const random = () => randomBytes(32).toString('base64url');

const oauthCookie = (res: Response): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax', // must survive the top-level redirect back from Google
  secure: res.app.locals.secureCookies === true,
  path: '/auth/google',
});

export function googleRouter(google: GoogleProvider | null, config: Env): Router {
  const router = Router();
  const provider = () => {
    if (!google) throw new HttpError(503, 'NOT_CONFIGURED', 'Google sign-in is not configured.');
    return google;
  };

  router.get('/', (_req, res) => {
    const [state, nonce, verifier] = [random(), random(), random()];
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
    const url = provider().authorizationUrl({ state, nonce, codeChallenge });
    res.cookie(OAUTH_COOKIE, `${state}.${nonce}.${verifier}`, { ...oauthCookie(res), maxAge: 600_000 });
    res.redirect(url);
  });

  router.get('/callback', async (req, res) => {
    const [state, nonce, verifier] = readCookie(req, OAUTH_COOKIE)?.split('.') ?? [];
    res.clearCookie(OAUTH_COOKIE, oauthCookie(res));
    // Without this check someone could sign a victim into the attacker's account.
    if (!state || !nonce || !verifier || req.query.state !== state) {
      throw new ForbiddenError('This sign-in expired or did not start in this browser. Try again.');
    }
    const { code } = req.query;
    if (typeof code !== 'string') throw new UnauthorizedError('Google sign-in was cancelled.');

    const claims = await provider().exchange(code, verifier);
    const identity = studentIdentity(claims, nonce, config.ALLOWED_STUDENT_DOMAINS);
    const previous = readSessionToken(req);
    const token = await withTransaction(async (client) => {
      const user = await findOrCreateGoogleUser(client, identity);
      if (previous) await revokeSession(client, previous);
      return createSession(client, user.id);
    });
    setSessionCookie(res, token);
    res.redirect(303, config.WEB_ORIGIN);
  });

  return router;
}
