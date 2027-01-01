import express from 'express';
import { env, type Env } from './config/env.ts';
import { pool } from './db/pool.ts';
import { NotFoundError } from './http/errors.ts';
import { requireAuth, requireDriveOwnership, requireRole } from './middleware/auth.ts';
import { requireTrustedOrigin } from './middleware/csrf.ts';
import { errorHandler } from './middleware/errorHandler.ts';
import { createGoogleProvider, type GoogleProvider } from './modules/auth/google.ts';
import { googleRouter } from './modules/auth/googleRoutes.ts';
import { acceptInviteRouter, driveInviteRouter } from './modules/auth/inviteRoutes.ts';
import { authRouter } from './modules/auth/routes.ts';
import { companyRouter } from './modules/companies/routes.ts';
import { driveRouter } from './modules/drives/routes.ts';
import { driveStreamRouter } from './modules/events/routes.ts';
import { driveImportRouter } from './modules/imports/routes.ts';
import { driveSolveRouter } from './modules/solveJobs/routes.ts';
import { driveScheduleRouter, interviewRouter } from './modules/interviews/routes.ts';

export function createApp(config: Env = env, google: GoogleProvider | null = createGoogleProvider(config)) {
  const app = express();
  app.disable('x-powered-by');
  app.locals.secureCookies = config.NODE_ENV === 'production';

  app.use(requireTrustedOrigin(config.WEB_ORIGIN));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  });
  app.use('/auth', authRouter({ devLogin: config.NODE_ENV !== 'production' }));
  app.use('/auth/google', googleRouter(google, config));
  app.use('/auth/invites', acceptInviteRouter());
  app.use(
    '/drives/:id/invites',
    requireAuth,
    requireRole('admin'),
    requireDriveOwnership,
    driveInviteRouter(config.WEB_ORIGIN),
  );
  app.use('/drives', requireAuth, driveRouter(), driveScheduleRouter(), driveImportRouter(), driveStreamRouter(), driveSolveRouter());
  app.use('/interviews', requireAuth, interviewRouter());
  app.use('/companies', requireAuth, companyRouter());

  app.use(() => {
    throw new NotFoundError('No such route.');
  });
  app.use(errorHandler);
  return app;
}
