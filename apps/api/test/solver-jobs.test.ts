import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool } from '../src/db/pool.ts';
import { closeBus } from '../src/modules/events/bus.ts';
import { claimJob, createJob } from '../src/modules/solveJobs/jobs.ts';
import { loadSolveInput } from '../src/modules/solveJobs/loadInput.ts';
import { persistResult, StaleScheduleError } from '../src/modules/solveJobs/persist.ts';
import { drainQueue } from '../src/modules/solveJobs/run.ts';
import { solve } from '../src/modules/solver/solve.ts';
import { findViolations } from '../src/modules/solver/validate.ts';
import { createSchedulingTenant, shortlistedStudent } from './scheduleFixtures.ts';

const app = createApp();
afterAll(async () => {
  closeBus();
  await pool.end();
});

const PARAMS = { slotMinutes: 5 as const, bufferMinutes: 10, apply: true };

async function setup(students = 6) {
  const t = await createSchedulingTenant();
  const list = [];
  for (let i = 0; i < students; i += 1) list.push(await shortlistedStudent(t.domain, t.roundId));
  const admin = await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [t.adminEmail]);
  const post = (body: object, cookie = t.adminCookie) =>
    request(app).post(`/drives/${t.driveId}/solve`).set('Origin', env.WEB_ORIGIN).set('Cookie', cookie).send(body);
  const job = (jobId: string) => request(app).get(`/drives/${t.driveId}/solve/${jobId}`).set('Cookie', t.adminCookie);
  const finished = async (jobId: string) => {
    await expect.poll(async () => (await job(jobId)).body.status, { timeout: 8000 }).toMatch(/succeeded|failed/);
    return (await job(jobId)).body;
  };
  const booked = async () =>
    (await pool.query('SELECT 1 FROM interviews WHERE drive_id = $1', [t.driveId])).rowCount;
  return { ...t, adminId: admin.rows[0]!.id, students: list, post, finished, booked };
}

describe('solve jobs', () => {
  it('answers 202 at once, then proposes a schedule without booking it', async () => {
    const t = await setup();
    const res = await t.post({});
    expect(res.status).toBe(202);
    const done = await t.finished(res.body.jobId);
    expect(done).toMatchObject({ status: 'succeeded', result: { applied: false, unplaced: [] } });
    expect(done.result.placements).toHaveLength(6);
    expect(await t.booked()).toBe(0);
  });

  it('books a clash-free schedule and tells only the affected students', async () => {
    const t = await setup();
    const { input } = await loadSolveInput(t.driveId, PARAMS);
    const res = await t.post({ apply: true });
    const done = await t.finished(res.body.jobId);
    expect(done.status).toBe('succeeded');
    expect(findViolations(input, done.result.placements)).toEqual([]);
    expect(await t.booked()).toBe(6);

    const shortlist = await pool.query('SELECT DISTINCT status FROM shortlists WHERE round_id = $1', [t.roundId]);
    expect(shortlist.rows).toEqual([{ status: 'scheduled' }]);
    const event = await pool.query<{ targets: string[] }>(
      `SELECT target_student_ids AS targets FROM drive_events WHERE drive_id = $1 AND type = 'SOLVE_COMPLETED'`,
      [t.driveId],
    );
    expect(event.rows[0]!.targets.sort()).toEqual(t.students.map((s) => s.id).sort());

    // A second run has nothing left to do and books nothing twice.
    const again = await t.finished((await t.post({ apply: true })).body.jobId);
    expect(again.result.placements).toEqual([]);
    expect(await t.booked()).toBe(6);
  });

  it('allows one active solve per drive, and a worker can drain it', async () => {
    const t = await setup(2);
    const jobId = await createJob(t.driveId, t.adminId, PARAMS);
    const second = await t.post({});
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('SOLVE_IN_PROGRESS');
    await drainQueue();
    expect((await t.finished(jobId)).status).toBe('succeeded');
    expect(await claimJob(jobId)).toBeUndefined();
    expect(await t.booked()).toBe(2);
  });

  it('books nothing if the drive changed while solving', async () => {
    const t = await setup(2);
    const { input, baseSeq } = await loadSolveInput(t.driveId, PARAMS);
    const job = { id: await createJob(t.driveId, t.adminId, PARAMS), driveId: t.driveId, createdBy: t.adminId };
    await pool.query('UPDATE drives SET last_event_seq = last_event_seq + 1 WHERE id = $1', [t.driveId]);
    await expect(persistResult(job, solve(input), baseSeq, true)).rejects.toBeInstanceOf(StaleScheduleError);
    expect(await t.booked()).toBe(0);
  });

  it('is admin only and hidden from other colleges', async () => {
    const [t, other] = [await setup(1), await setup(1)];
    expect((await t.post({}, t.students[0]!.cookie)).status).toBe(403);
    expect((await t.post({}, other.adminCookie)).status).toBe(404);
  });
});
