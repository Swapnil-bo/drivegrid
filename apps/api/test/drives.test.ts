import { randomUUID } from 'node:crypto';
import express from 'express';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool, withTransaction } from '../src/db/pool.ts';
import { requireAuth, requirePanelOwnership } from '../src/middleware/auth.ts';
import { errorHandler } from '../src/middleware/errorHandler.ts';
import { createSession } from '../src/modules/auth/sessions.ts';
import { createTenant, insertId, studentCookie } from './fixtures.ts';

const app = createApp();
type Tenant = Awaited<ReturnType<typeof createTenant>>;

let college: Tenant;
let elsewhere: Tenant;
let globexId: string;
let acme: string; // a recruiter of the tenant's company
let panelist: string; // assigned to the tenant's panel
let student: string;

function account(role: 'company' | 'panelist', link: (client: pg.PoolClient, userId: string) => Promise<unknown>) {
  return withTransaction(async (client) => {
    const id = await insertId(client, `INSERT INTO users (email, name, role) VALUES ($1, 'Someone', $2)`, [
      `${randomUUID()}@corp.test`,
      role,
    ]);
    await link(client, id);
    return `dg_session=${await createSession(client, id)}`;
  });
}

beforeAll(async () => {
  college = await createTenant();
  elsewhere = await createTenant();
  student = await studentCookie(college.domain);
  globexId = await withTransaction((client) =>
    insertId(client, `INSERT INTO companies (drive_id, name) VALUES ($1, 'Globex')`, [college.driveId]),
  );
  acme = await account('company', (client, userId) =>
    client.query('INSERT INTO company_members (company_id, user_id) VALUES ($1, $2)', [college.companyId, userId]),
  );
  panelist = await account('panelist', (client, userId) =>
    client.query('UPDATE panels SET user_id = $1 WHERE id = $2', [userId, college.panelId]),
  );
});
afterAll(() => pool.end());

const get = (path: string, cookie: string) => request(app).get(path).set('Cookie', cookie);
const post = (path: string, cookie: string, body: object) =>
  request(app).post(path).set('Origin', env.WEB_ORIGIN).set('Cookie', cookie).send(body);
const setStatus = (driveId: string, status: string) =>
  request(app)
    .patch(`/drives/${driveId}/status`)
    .set('Origin', env.WEB_ORIGIN)
    .set('Cookie', college.adminCookie)
    .send({ status });

const panelBody = () => ({
  name: `Panel ${randomUUID().slice(0, 6)}`,
  availableFrom: '2030-01-15T09:00:00+05:30',
  availableTo: '2030-01-15T17:00:00+05:30',
});
const roomBody = () => ({ name: `Room ${randomUUID().slice(0, 6)}`, capacity: 4 });

async function newDrive(): Promise<string> {
  const res = await post('/drives', college.adminCookie, { name: 'Winter Drive', date: '2030-01-15' });
  expect(res.status).toBe(201);
  return res.body.drive.id;
}

const events = async (driveId: string) =>
  (
    await pool.query<{ seq: number; type: string }>(
      'SELECT seq, type FROM drive_events WHERE drive_id = $1 ORDER BY seq',
      [driveId],
    )
  ).rows;

const driveIds = async (cookie: string): Promise<string[]> =>
  (await get('/drives', cookie)).body.drives.map((drive: { id: string }) => drive.id);

describe('drive management', () => {
  it('builds a drive end to end and logs every change in order', async () => {
    const driveId = await newDrive();
    expect((await get(`/drives/${driveId}`, college.adminCookie)).body.drive.date).toBe('2030-01-15');

    const company = await post(`/drives/${driveId}/companies`, college.adminCookie, { name: 'Initech' });
    const base = `/companies/${company.body.company.id}`;
    const round = await post(`${base}/rounds`, college.adminCookie, { seq: 1, name: 'Tech', durationMin: 30 });
    const panel = await post(`${base}/panels`, college.adminCookie, panelBody());
    const room = await post(`/drives/${driveId}/rooms`, college.adminCookie, roomBody());
    expect([company.status, round.status, panel.status, room.status]).toEqual([201, 201, 201, 201]);
    expect((await get(`/drives/${driveId}/rooms`, college.adminCookie)).body.rooms).toHaveLength(1);

    expect((await events(driveId)).map((e) => e.type)).toEqual([
      'drive.created', 'company.created', 'round.created', 'panel.created', 'room.created',
    ]);
  });

  it('numbers events without gaps when many changes arrive at once', async () => {
    const driveId = await newDrive();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => post(`/drives/${driveId}/rooms`, college.adminCookie, roomBody())),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect((await events(driveId)).map((e) => e.seq)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
  });

  it('answers 409 for a duplicate and 400 with the field for bad input', async () => {
    const duplicate = await post(`/drives/${college.driveId}/companies`, college.adminCookie, { name: 'Acme' });
    expect(duplicate.status).toBe(409);
    const bad = await post(`/companies/${college.companyId}/panels`, college.adminCookie, {
      ...panelBody(),
      availableTo: '2030-01-15T08:00:00+05:30',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.fields[0].path).toBe('availableTo');
  });

  it('allows only valid status steps and freezes a finished drive', async () => {
    const driveId = await newDrive();
    expect((await setStatus(driveId, 'live')).status).toBe(409);
    for (const status of ['scheduled', 'live', 'completed']) {
      expect((await setStatus(driveId, status)).status).toBe(200);
    }
    expect((await setStatus(driveId, 'live')).status).toBe(409);
    expect((await post(`/drives/${driveId}/rooms`, college.adminCookie, roomBody())).status).toBe(409);
  });
});

describe('access control', () => {
  it('lets a company manage only itself', async () => {
    expect((await post(`/companies/${college.companyId}/panels`, acme, panelBody())).status).toBe(201);
    expect((await post(`/companies/${globexId}/panels`, acme, panelBody())).status).toBe(403);
    const round = { seq: 1, name: 'HR', durationMin: 20 };
    expect((await post(`/companies/${globexId}/rounds`, acme, round)).status).toBe(403);
  });

  it('forbids a student from creating anything', async () => {
    const results = await Promise.all([
      post(`/drives/${college.driveId}/rooms`, student, roomBody()),
      post('/drives', student, { name: 'X', date: '2030-01-15' }),
      post(`/drives/${college.driveId}/companies`, student, { name: 'X' }),
      post(`/companies/${college.companyId}/panels`, student, panelBody()),
    ]);
    expect(results.map((r) => r.status)).toEqual([403, 403, 403, 403]);
  });

  it('keeps one college out of another', async () => {
    const outsider = elsewhere.adminCookie;
    expect((await get(`/drives/${college.driveId}`, outsider)).status).toBe(404);
    expect((await post(`/drives/${college.driveId}/rooms`, outsider, roomBody())).status).toBe(404);
    expect((await post(`/companies/${college.companyId}/panels`, outsider, panelBody())).status).toBe(403);
    expect(await driveIds(outsider)).not.toContain(college.driveId);
  });

  it('hides drafts, rankings and rooms from students', async () => {
    const driveId = await newDrive();
    await post(`/drives/${driveId}/companies`, college.adminCookie, { name: 'Initech', priorityWeight: 5 });
    expect((await get(`/drives/${driveId}`, student)).status).toBe(404);
    await setStatus(driveId, 'scheduled');
    const res = await get(`/drives/${driveId}/companies`, student);
    expect(res.body.companies).toEqual([{ id: expect.any(String), name: 'Initech' }]);
    expect((await get(`/drives/${driveId}/rooms`, student)).status).toBe(403);
  });

  it('shows companies and panelists only the drives they take part in', async () => {
    const unrelated = await newDrive();
    for (const cookie of [acme, panelist]) {
      expect(await driveIds(cookie)).toEqual([college.driveId]);
      expect((await get(`/drives/${unrelated}`, cookie)).status).toBe(404);
    }
  });

  it('lets a panelist act only on their own panel', async () => {
    const guarded = express();
    guarded.get('/panels/:id', requireAuth, requirePanelOwnership, (_req, res) => {
      res.json({ ok: true });
    });
    guarded.use(errorHandler);
    const spare = await post(`/companies/${college.companyId}/panels`, college.adminCookie, panelBody());
    const status = async (id: string, cookie: string) =>
      (await request(guarded).get(`/panels/${id}`).set('Cookie', cookie)).status;

    expect(await status(college.panelId, panelist)).toBe(200);
    expect(await status(spare.body.panel.id, panelist)).toBe(403);
    expect(await status(college.panelId, college.adminCookie)).toBe(200);
    expect(await status(college.panelId, acme)).toBe(403);
  });

  it('requires a session', async () => {
    expect((await get('/drives', '')).status).toBe(401);
  });
});
