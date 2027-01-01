import { Router } from 'express';
import { z } from 'zod';
import { currentUser, requireDriveAccess } from '../../middleware/auth.ts';
import { readSessionToken } from '../auth/sessions.ts';
import { streamDrive } from './stream.ts';

const idParam = z.object({ id: z.uuid() });

/** Mounted at /drives, behind requireAuth. */
export function driveStreamRouter(): Router {
  const router = Router();

  router.get('/:id/stream', requireDriveAccess, async (req, res) => {
    const { id } = idParam.parse(req.params);
    await streamDrive(req, res, id, currentUser(req), readSessionToken(req)!);
  });

  return router;
}
