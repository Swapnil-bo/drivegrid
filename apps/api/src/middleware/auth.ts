import type { UserRole } from '@drivegrid/shared';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.ts';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../http/errors.ts';
import { readSessionToken, resolveSession, setSessionCookie, type SessionUser } from '../modules/auth/sessions.ts';
import { VISIBLE_DRIVE, visibilityParams } from '../modules/drives/visibility.ts';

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

export function currentUser(req: Request): SessionUser {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}

/** Use after requireAuth. */
export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req, _res, next) => {
    if (!roles.includes(currentUser(req).role)) throw new ForbiddenError();
    next();
  };
}

/** True when the query, given the uuid from the URL as $1, finds a row. */
async function found(rawId: unknown, sql: string, params: unknown[]): Promise<boolean> {
  const id = z.uuid().safeParse(rawId);
  if (!id.success) return false;
  const { rowCount } = await pool.query(sql, [id.data, ...params]);
  return (rowCount ?? 0) > 0;
}

/** Read access to the drive in :id. A drive you may not see answers 404. */
export const requireDriveAccess: RequestHandler = async (req, _res, next) => {
  const id = z.uuid().safeParse(req.params.id);
  const visible =
    id.success &&
    (
      await pool.query(
        `SELECT 1 FROM drives d JOIN colleges g ON g.id = d.college_id WHERE ${VISIBLE_DRIVE} AND d.id = $4`,
        [...visibilityParams(currentUser(req)), id.data],
      )
    ).rowCount === 1;
  if (!visible) throw new NotFoundError('No such drive.');
  next();
};

/** For admin writes: the drive in :id belongs to the admin's college. Use after requireRole('admin'). */
export const requireDriveOwnership: RequestHandler = async (req, _res, next) => {
  const owned = await found(
    req.params.id,
    'SELECT 1 FROM drives d JOIN colleges g ON g.id = d.college_id WHERE d.id = $1 AND g.domain = $2',
    [currentUser(req).collegeDomain],
  );
  if (!owned) throw new NotFoundError('No such drive.');
  next();
};

/** Company users manage only their own company. Admins manage those in their college's drives. */
export const requireCompanyOwnership: RequestHandler = async (req, _res, next) => {
  const user = currentUser(req);
  let owned = false;
  if (user.role === 'company') {
    owned = await found(req.params.id, 'SELECT 1 FROM company_members WHERE company_id = $1 AND user_id = $2', [
      user.id,
    ]);
  } else if (user.role === 'admin') {
    owned = await found(
      req.params.id,
      `SELECT 1 FROM companies c JOIN drives d ON d.id = c.drive_id JOIN colleges g ON g.id = d.college_id
        WHERE c.id = $1 AND g.domain = $2`,
      [user.collegeDomain],
    );
  }
  if (!owned) throw new ForbiddenError('You do not manage this company.');
  next();
};

/** Panelists act only on their own panel (delay reports use this). Admins: their college's panels. */
export const requirePanelOwnership: RequestHandler = async (req, _res, next) => {
  const user = currentUser(req);
  let owned = false;
  if (user.role === 'panelist') {
    owned = await found(req.params.id, 'SELECT 1 FROM panels WHERE id = $1 AND user_id = $2', [user.id]);
  } else if (user.role === 'admin') {
    owned = await found(
      req.params.id,
      `SELECT 1 FROM panels p JOIN companies c ON c.id = p.company_id
         JOIN drives d ON d.id = c.drive_id JOIN colleges g ON g.id = d.college_id
        WHERE p.id = $1 AND g.domain = $2`,
      [user.collegeDomain],
    );
  }
  if (!owned) throw new ForbiddenError('This is not your panel.');
  next();
};
