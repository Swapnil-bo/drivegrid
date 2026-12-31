import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool } from '../src/db/pool.ts';
import { at, createSchedulingTenant, extraPanel, shortlistedStudent } from './scheduleFixtures.ts';

const app = createApp();
afterAll(() => pool.end());

/** A fresh drive per test, so bookings never collide between tests. */
async function setup() {
  const t = await createSchedulingTenant();
  const panelB = await extraPanel(t.companyId);
  const send = (method: 'post' | 'patch', path: string, body: object) =>
    request(app)[method](path).set('Origin', env.WEB_ORIGIN).set('Cookie', t.adminCookie).send(body);
  const book = async (from: string, to: string, over: object = {}) => {
    const student = await shortlistedStudent(t.domain, t.roundId);
    const res = await send('post', `/drives/${t.driveId}/interviews`, {
      roundId: t.roundId,
      studentId: student.id,
      panelId: t.panelId,
      roomId: t.roomId,
      startsAt: at(from),
      endsAt: at(to),
      ...over,
    });
    expect(res.status).toBe(201);
    return { id: res.body.interview.id as string, studentId: student.id };
  };
  const patch = (id: string, version: number, body: object) =>
    send('patch', `/interviews/${id}`, body).set('If-Match', `"${version}"`);
  const swap = (a: { id: string }, b: { id: string }, swapMode: string, versionA = 1) =>
    send('post', '/interviews/swap', { interviewAId: a.id, versionA, interviewBId: b.id, versionB: 1, swapMode });
  const read = async (id: string) =>
    (
      await pool.query<{ version: number; room: string; starts: Date }>(
        'SELECT version, room_id AS room, lower(during) AS starts FROM interviews WHERE id = $1',
        [id],
      )
    ).rows[0]!;
  return { ...t, panelB, send, book, patch, swap, read };
}

describe('PATCH /interviews/:id', () => {
  it('requires If-Match', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const res = await t.send('patch', `/interviews/${a.id}`, { roomId: t.otherRoomId });
    expect(res.status).toBe(428);
  });

  it('bumps the version and rejects a stale one', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const first = await t.patch(a.id, 1, { roomId: t.otherRoomId });
    expect(first.status).toBe(200);
    expect(first.headers.etag).toBe('"2"');

    const stale = await t.patch(a.id, 1, { roomId: t.roomId });
    expect(stale.status).toBe(412);
    expect(stale.body).toMatchObject({ error: 'VERSION_CONFLICT', currentVersion: 2 });
    expect(await t.read(a.id)).toMatchObject({ version: 2, room: t.otherRoomId });
  });

  it('lets exactly one of two concurrent edits win', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const results = await Promise.all([
      t.patch(a.id, 1, { startsAt: at('02:00'), endsAt: at('02:30') }),
      t.patch(a.id, 1, { startsAt: at('03:00'), endsAt: at('03:30') }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 412]);
  });

  it('reports a clash and changes nothing', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const b = await t.book('02:00', '02:30');
    const res = await t.patch(b.id, 1, { startsAt: at('01:15'), endsAt: at('01:45') });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'CLASH', conflictingInterviewId: a.id });
    expect((await t.read(b.id)).version).toBe(1);
  });

  it('cancelling frees the slot and requeues the student', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    expect((await t.patch(a.id, 1, { status: 'cancelled' })).status).toBe(200);
    const shortlist = await pool.query('SELECT status FROM shortlists WHERE student_id = $1', [a.studentId]);
    expect(shortlist.rows).toEqual([{ status: 'pending' }]);
    await t.book('01:00', '01:30');
    expect((await t.patch(a.id, 2, { status: 'scheduled' })).status).toBe(409);
  });
});

describe('POST /interviews/swap', () => {
  it('swaps adjacent slots on the same panel and room', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const b = await t.book('01:30', '02:00');
    const res = await t.swap(a, b, 'time');
    expect(res.status).toBe(200);
    expect(await t.read(a.id)).toMatchObject({ version: 2, starts: new Date(at('01:30')) });
    expect(await t.read(b.id)).toMatchObject({ version: 2, starts: new Date(at('01:00')) });
    const audit = await pool.query(`SELECT 1 FROM audit_logs WHERE drive_id = $1 AND action = 'interview.swapped'`, [
      t.driveId,
    ]);
    expect(audit.rowCount).toBe(2);
  });

  it('swaps the rooms of two simultaneous interviews', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const b = await t.book('01:00', '01:30', { panelId: t.panelB, roomId: t.otherRoomId });
    expect((await t.swap(a, b, 'room')).status).toBe(200);
    expect((await t.read(a.id)).room).toBe(t.otherRoomId);
    expect((await t.read(b.id)).room).toBe(t.roomId);
  });

  it('rolls back completely when a third interview is in the way', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const b = await t.book('03:00', '03:30', { panelId: t.panelB, roomId: t.otherRoomId });
    // Holds panel A at B's time, so moving A there must fail.
    const third = await t.book('03:00', '03:30');
    const res = await t.swap(a, b, 'time');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'CLASH', resource: 'panel', conflictingInterviewId: third.id });
    expect(await t.read(a.id)).toMatchObject({ version: 1, starts: new Date(at('01:00')) });
    expect(await t.read(b.id)).toMatchObject({ version: 1, starts: new Date(at('03:00')) });
    const audit = await pool.query(`SELECT 1 FROM audit_logs WHERE drive_id = $1 AND action = 'interview.swapped'`, [
      t.driveId,
    ]);
    expect(audit.rowCount).toBe(0);
  });

  it('rejects a stale version', async () => {
    const t = await setup();
    const a = await t.book('01:00', '01:30');
    const b = await t.book('02:00', '02:30');
    const res = await t.swap(a, b, 'time', 9);
    expect(res.status).toBe(412);
    expect((await t.read(b.id)).version).toBe(1);
  });
});
