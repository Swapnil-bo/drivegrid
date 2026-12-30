import type { UserRole } from '@drivegrid/shared';
import type { RequestHandler } from 'express';
import { ForbiddenError, UnauthorizedError } from '../http/errors.ts';
import { readSessionToken, resolveSession, setSessionCookie, type SessionUser } from '../modules/auth/sessions.ts';

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export const requireAuth: RequestHandler = async (req, res, next) => {
  const token = readSessionToken(req);
  const session = token ? await resolveSession(token) : null;
  if (!token || !session) throw new UnauthorizedError();
  req.user = session.user;
  if (session.refreshed) setSessionCookie(res, token);
  next();
};

/** Use after requireAuth. */
export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw new UnauthorizedError();
    if (!roles.includes(req.user.role)) throw new ForbiddenError();
    next();
  };
}
