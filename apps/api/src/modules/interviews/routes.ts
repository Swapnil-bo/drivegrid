import { createInterviewSchema, swapInterviewsSchema, updateInterviewSchema } from '@drivegrid/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../../http/errors.ts';
import { currentUser, requireDriveAccess, requireDriveOwnership, requireRole } from '../../middleware/auth.ts';
import { bookInterview } from './book.ts';
import { readSchedule } from './schedule.ts';
import { swapInterviews } from './swap.ts';
import { updateInterview } from './update.ts';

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

function expectedVersion(req: Request): number {
  const header = req.get('if-match');
  if (header === undefined) {
    throw new HttpError(428, 'PRECONDITION_REQUIRED', 'Send If-Match with the interview version.');
  }
  const version = /^"([1-9]\d{0,8})"$/.exec(header)?.[1];
  if (!version) throw new HttpError(400, 'BAD_IF_MATCH', 'If-Match must be a quoted version, such as "3".');
  return Number(version);
}

/** Mounted at /interviews, behind requireAuth. Admin only, like booking. */
export function interviewRouter(): Router {
  const router = Router();
  router.use(requireRole('admin'));

  router.post('/swap', async (req, res) => {
    const interviews = await swapInterviews(currentUser(req), swapInterviewsSchema.parse(req.body));
    res.json({ interviews });
  });

  router.patch('/:id', async (req, res) => {
    const { id } = idParam.parse(req.params);
    const version = expectedVersion(req);
    const body = updateInterviewSchema.parse(req.body);
    const interview = await updateInterview(currentUser(req), id, version, body);
    res.set('ETag', `"${interview.version}"`).json({ interview });
  });

  return router;
}
