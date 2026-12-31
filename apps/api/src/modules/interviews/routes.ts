import { createInterviewSchema } from '@drivegrid/shared';
import { Router } from 'express';
import { z } from 'zod';
import { currentUser, requireDriveAccess, requireDriveOwnership, requireRole } from '../../middleware/auth.ts';
import { bookInterview } from './book.ts';
import { readSchedule } from './schedule.ts';

const idParam = z.object({ id: z.uuid() });

/** Mounted at /drives, behind requireAuth. */
export function driveScheduleRouter(): Router {
  const router = Router();

  router.get('/:id/schedule', requireDriveAccess, async (req, res) => {
    const { id } = idParam.parse(req.params);
    // Personal data: no shared or browser cache may keep it.
    res.set('Cache-Control', 'private, no-store');
    res.json({ interviews: await readSchedule(id, currentUser(req)) });
  });

  // Admin only: a clash response names another booking, which may be another company's.
  router.post('/:id/interviews', requireRole('admin'), requireDriveOwnership, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const interview = await bookInterview(id, currentUser(req).id, createInterviewSchema.parse(req.body));
    res.set('ETag', `"${interview.version}"`).status(201).json({ interview });
  });

  return router;
}
