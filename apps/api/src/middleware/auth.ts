import type { UserRole } from '@drivegrid/shared';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.ts';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../http/errors.ts';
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

/**
 * For admin routes: the drive in :id must belong to the admin's college. Another college's drive
 * answers 404, so its existence is not revealed. Use after requireRole('admin').
 */
export const requireDriveOwnership: RequestHandler = async (req, _res, next) => {
  const id = z.uuid().safeParse(req.params.id);
  const owned =
    id.success &&
    (
      await pool.query(
        'SELECT 1 FROM drives d JOIN colleges c ON c.id = d.college_id WHERE d.id = $1 AND c.domain = $2',
        [id.data, req.user?.collegeDomain],
      )
    ).rowCount === 1;
  if (!owned) throw new NotFoundError('No such drive.');
  next();
};
