import { Router } from 'express';
import { z } from 'zod';
import { currentUser, requireDriveOwnership, requireRole } from '../../middleware/auth.ts';
import { createJob, readJob } from './jobs.ts';
import { enqueue } from './queue.ts';

const idParam = z.object({ id: z.uuid() });
const jobParams = z.object({ id: z.uuid(), jobId: z.uuid() });
const solveBody = z.strictObject({
  slotMinutes: z.literal([5, 15]).default(5),
  bufferMinutes: z.int().min(0).max(120).default(10),
  /** false only proposes a schedule. true books it. */
  apply: z.boolean().default(false),
});

/** Mounted at /drives, behind requireAuth. */
export function driveSolveRouter(): Router {
  const router = Router();

  router.post('/:id/solve', requireRole('admin'), requireDriveOwnership, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const jobId = await createJob(id, currentUser(req).id, solveBody.parse(req.body ?? {}));
    enqueue(jobId);
    res.status(202).location(`/drives/${id}/solve/${jobId}`).json({ jobId });
  });

  router.get('/:id/solve/:jobId', requireRole('admin'), requireDriveOwnership, async (req, res) => {
    const { id, jobId } = jobParams.parse(req.params);
    res.set('Cache-Control', 'private, no-store').json(await readJob(id, jobId));
  });

  return router;
}
