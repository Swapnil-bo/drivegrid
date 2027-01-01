import { pool } from '../../db/pool.ts';
import { pgErrorCode } from '../../db/pgErrors.ts';
import { ConflictError, HttpError, NotFoundError } from '../../http/errors.ts';
import type { SolveParams } from './loadInput.ts';

export interface ClaimedJob {
  id: string;
  driveId: string;
  createdBy: string;
  params: SolveParams;
}

const CLAIMED = `id, drive_id AS "driveId", created_by AS "createdBy", params`;

export async function createJob(driveId: string, userId: string, params: SolveParams): Promise<string> {
  const drive = await pool.query<{ status: string }>('SELECT status FROM drives WHERE id = $1', [driveId]);
  const status = drive.rows[0]?.status;
  if (status === 'completed' || status === 'cancelled') throw new ConflictError(`This drive is ${status}.`);

  // A crash or restart can strand a job. Do not let it block the drive forever.
  await pool.query(
    `UPDATE solver_jobs SET status = 'failed', error = 'Abandoned', finished_at = now()
      WHERE drive_id = $1 AND status IN ('queued', 'running') AND created_at < now() - interval '5 minutes'`,
    [driveId],
  );
  try {
    const { rows } = await pool.query<{ id: string }>(
      'INSERT INTO solver_jobs (drive_id, created_by, params) VALUES ($1, $2, $3) RETURNING id',
      [driveId, userId, params],
    );
    return rows[0]!.id;
  } catch (err) {
    if (pgErrorCode(err) !== '23505') throw err;
    throw new HttpError(409, 'SOLVE_IN_PROGRESS', 'A solve is already running for this drive.');
  }
}

/** Claims one queued job, or the given one. SKIP LOCKED lets several workers share the queue. */
export async function claimJob(id?: string): Promise<ClaimedJob | undefined> {
  const { rows } = await pool.query<ClaimedJob>(
    `UPDATE solver_jobs SET status = 'running'
      WHERE id = (SELECT id FROM solver_jobs
                   WHERE status = 'queued' AND ($1::uuid IS NULL OR id = $1)
                   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${CLAIMED}`,
    [id ?? null],
  );
  return rows[0];
}

export async function failJob(id: string, message: string): Promise<void> {
  await pool.query(
    `UPDATE solver_jobs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status = 'running'`,
    [id, message],
  );
}

export async function readJob(driveId: string, jobId: string) {
  const { rows } = await pool.query(
    `SELECT id AS "jobId", status, params, result, error, created_at AS "createdAt", finished_at AS "finishedAt"
       FROM solver_jobs WHERE id = $1 AND drive_id = $2`,
    [jobId, driveId],
  );
  if (!rows[0]) throw new NotFoundError('No such solve job.');
  return rows[0];
}
