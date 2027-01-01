import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool, withTransaction } from '../src/db/pool.ts';
import { createSession } from '../src/modules/auth/sessions.ts';
import { insertId } from './fixtures.ts';
import { at, createSchedulingTenant, extraPanel, shortlistedStudent } from './scheduleFixtures.ts';

const app = createApp();
let t: Awaited<ReturnType<typeof createSchedulingTenant>>;
let panelB: string;

beforeAll(async () => {
  t = await createSchedulingTenant();
  panelB = await extraPanel(t.companyId);
});
afterAll(() => pool.end());

const student = () => shortlistedStudent(t.domain, t.roundId);
const book = (body: object, cookie = t.adminCookie) =>
  request(app)
    .post(`/drives/${t.driveId}/interviews`)
    .set('Origin', env.WEB_ORIGIN)
    .set('Cookie', cookie)
    .send(body);
const schedule = (cookie: string) => request(app).get(`/drives/${t.driveId}/schedule`).set('Cookie', cookie);
const slot = (studentId: string, from: string, to: string, over: object = {}) => ({
  roundId: t.roundId,
  studentId,
  panelId: t.panelId,
  roomId: t.roomId,
  startsAt: at(from),
  endsAt: at(to),
  ...over,
});

describe('manual booking', () => {
  it('books, returns an ETag, and writes the audit row and event', async () => {
    const res = await book(slot((await student()).id, '01:00', '01:30'));
    expect(res.status).toBe(201);
    expect(res.headers.etag).toBe('"1"');
    const { id } = res.body.interview;
    const audit = await pool.query('SELECT action FROM audit_logs WHERE entity_id = $1', [id]);
    expect(audit.rows).toEqual([{ action: 'interview.created' }]);
    const events = await pool.query(`SELECT 1 FROM drive_events WHERE payload->'interviews'->0->>'id' = $1`, [id]);
    expect(events.rowCount).toBe(1);
  });

  it('allows back-to-back slots', async () => {
    expect((await book(slot((await student()).id, '02:00', '02:30'))).status).toBe(201);
    expect((await book(slot((await student()).id, '02:30', '03:00'))).status).toBe(201);
  });

  it.each(['student', 'panel', 'room'] as const)('reports a %s clash with the blocking id', async (resource) => {
    const hour = { student: '04', panel: '05', room: '06' }[resource];
    const first = await student();
    const booked = await book(slot(first.id, `${hour}:00`, `${hour}:30`));
    expect(booked.status).toBe(201);

    // A second company, so the same student can be booked twice without breaking the round rule.
    const other = await pool.query<{ roundId: string; panelId: string }>(
      `WITH c AS (INSERT INTO companies (drive_id, name) VALUES ($1, $2) RETURNING id),
            r AS (INSERT INTO rounds (company_id, seq, name, duration_min)
                  SELECT id, 1, 'Technical', 30 FROM c RETURNING id),
            p AS (INSERT INTO panels (company_id, name, available_from, available_to)
                  SELECT id, 'P', $3, $4 FROM c RETURNING id)
       SELECT r.id AS "roundId", p.id AS "panelId" FROM r, p`,
      [t.driveId, `Co ${resource}`, at('00:00'), at('23:00')],
    );
    const { roundId, panelId } = other.rows[0]!;
    await pool.query('INSERT INTO shortlists (round_id, student_id) VALUES ($1, $2)', [roundId, first.id]);

    const attempt = {
      student: slot(first.id, `${hour}:15`, `${hour}:45`, { roundId, panelId, roomId: t.otherRoomId }),
      panel: slot((await student()).id, `${hour}:15`, `${hour}:45`, { roomId: t.otherRoomId }),
      room: slot((await student()).id, `${hour}:15`, `${hour}:45`, { panelId: panelB }),
    }[resource];
    const res = await book(attempt);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'CLASH', resource, conflictingInterviewId: booked.body.interview.id });
  });

  it('lets exactly one of two simultaneous bookings win', async () => {
    const [a, b] = [await student(), await student()];
    const results = await Promise.all([book(slot(a.id, '07:00', '07:30')), book(slot(b.id, '07:00', '07:30'))]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('refuses a second interview for the same round, and unlisted students', async () => {
    const { id } = await student();
    expect((await book(slot(id, '08:00', '08:30'))).status).toBe(201);
    expect((await book(slot(id, '09:00', '09:30'))).status).toBe(409);
    const unlisted = await book(slot(t.roundId, '10:00', '10:30'));
    expect(unlisted.body.error).toBe('NOT_SHORTLISTED');
  });

  it('refuses a slot outside panel hours', async () => {
    const res = await book(slot((await student()).id, '22:45', '23:15'));
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('OUTSIDE_PANEL_HOURS');
  });

  it('is admin only', async () => {
    const s = await student();
    expect((await book(slot(s.id, '11:00', '11:30'), s.cookie)).status).toBe(403);
  });
});

describe('schedule read', () => {
  it('shows a student only their own interviews and the admin all of them', async () => {
    const [mine, theirs] = [await student(), await student()];
    await book(slot(mine.id, '12:00', '12:30'));
    await book(slot(theirs.id, '13:00', '13:30'));

    const own = await schedule(mine.cookie);
    expect(own.status).toBe(200);
    expect(own.body.interviews.map((i: { studentId: string }) => i.studentId)).toEqual([mine.id]);

    const all = await schedule(t.adminCookie);
    const ids = all.body.interviews.map((i: { studentId: string }) => i.studentId);
    expect(ids).toEqual(expect.arrayContaining([mine.id, theirs.id]));
  });

  it('hides the drive from another college', async () => {
    const outsider = await createSchedulingTenant();
    expect((await schedule(outsider.adminCookie)).status).toBe(404);
  });
});

describe('schedule read for company and panelist', () => {
  it('shows each only what is theirs', async () => {
    const account = async (role: 'company' | 'panelist') =>
      withTransaction(async (client) => {
        const id = await insertId(client, `INSERT INTO users (email, name, role) VALUES ($1, 'Someone', $2)`, [
          `${randomUUID()}@corp.test`,
          role,
        ]);
        return { id, cookie: `dg_session=${await createSession(client, id)}` };
      });
    const fresh = await createSchedulingTenant();
    const [recruiter, panelist] = [await account('company'), await account('panelist')];
    await pool.query('INSERT INTO company_members (company_id, user_id) VALUES ($1, $2)', [
      fresh.companyId,
      recruiter.id,
    ]);
    const secondPanel = await extraPanel(fresh.companyId);
    await pool.query('UPDATE panels SET user_id = $1 WHERE id = $2', [panelist.id, secondPanel]);

    for (const [panelId, from, to] of [
      [fresh.panelId, '01:00', '01:30'],
      [secondPanel, '02:00', '02:30'],
    ] as const) {
      const s = await shortlistedStudent(fresh.domain, fresh.roundId);
      const res = await request(app)
        .post(`/drives/${fresh.driveId}/interviews`)
        .set('Origin', env.WEB_ORIGIN)
        .set('Cookie', fresh.adminCookie)
        .send({ ...slot(s.id, from, to), roundId: fresh.roundId, roomId: fresh.roomId, panelId });
      expect(res.status).toBe(201);
    }

    const read = (cookie: string) => request(app).get(`/drives/${fresh.driveId}/schedule`).set('Cookie', cookie);
    expect((await read(recruiter.cookie)).body.interviews).toHaveLength(2);
    const panelView = (await read(panelist.cookie)).body.interviews;
    expect(panelView.map((i: { panelId: string }) => i.panelId)).toEqual([secondPanel]);
  });
});
