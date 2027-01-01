import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool, withTransaction } from '../src/db/pool.ts';
import { closeBus, driveChannel } from '../src/modules/events/bus.ts';
import { appendDriveEvent, type DriveEvent } from '../src/modules/events/eventStore.ts';
import { at, createSchedulingTenant, shortlistedStudent } from './scheduleFixtures.ts';

const app = createApp();
const subscriber = new Redis(env.REDIS_URL);
const received: DriveEvent[] = [];
let t: Awaited<ReturnType<typeof createSchedulingTenant>>;
let adminId: string;

beforeAll(async () => {
  t = await createSchedulingTenant();
  const admin = await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [t.adminEmail]);
  adminId = admin.rows[0]!.id;
  subscriber.on('message', (_channel, message) => received.push(JSON.parse(message) as DriveEvent));
  await subscriber.subscribe(driveChannel(t.driveId));
});
afterAll(async () => {
  subscriber.disconnect();
  closeBus();
  await pool.end();
});

const next = async (count: number) => {
  await expect.poll(() => received.length).toBeGreaterThanOrEqual(count);
  return received[count - 1]!;
};
const send = (method: 'post' | 'patch', path: string, body: object) =>
  request(app)[method](path).set('Origin', env.WEB_ORIGIN).set('Cookie', t.adminCookie).send(body);
const book = async (from: string, to: string) => {
  const student = await shortlistedStudent(t.domain, t.roundId);
  const res = await send('post', `/drives/${t.driveId}/interviews`, {
    roundId: t.roundId,
    studentId: student.id,
    panelId: t.panelId,
    roomId: t.roomId,
    startsAt: at(from),
    endsAt: at(to),
  });
  expect(res.status).toBe(201);
  return { id: res.body.interview.id as string, studentId: student.id };
};
const append = (type: string) =>
  withTransaction((client) =>
    appendDriveEvent(client, { driveId: t.driveId, actorId: adminId, type, payload: {} }),
  );

describe('drive events', () => {
  it('publishes created, swapped and cancelled with their target students', async () => {
    const a = await book('01:00', '01:30');
    const created = await next(1);
    expect(created).toMatchObject({ type: 'INTERVIEW_CREATED', seq: 1, targetStudentIds: [a.studentId] });

    const b = await book('02:00', '02:30');
    await next(2);
    const swap = { interviewAId: a.id, versionA: 1, interviewBId: b.id, versionB: 1, swapMode: 'time' };
    expect((await send('post', '/interviews/swap', swap)).status).toBe(200);
    const swapped = await next(3);
    expect(swapped.type).toBe('INTERVIEWS_SWAPPED');
    expect(swapped.targetStudentIds.sort()).toEqual([a.studentId, b.studentId].sort());

    const cancel = await send('patch', `/interviews/${a.id}`, { status: 'cancelled' }).set('If-Match', '"2"');
    expect(cancel.status).toBe(200);
    expect(await next(4)).toMatchObject({ type: 'INTERVIEW_CANCELLED', seq: 4 });
  });

  it('publishes nothing when the transaction rolls back, and leaves no gap', async () => {
    const before = received.length;
    await expect(
      withTransaction(async (client) => {
        await appendDriveEvent(client, { driveId: t.driveId, actorId: adminId, type: 'LOST', payload: {} });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    const kept = await append('KEPT');
    expect(await next(before + 1)).toMatchObject({ type: 'KEPT', seq: kept.seq });
    expect(received.some((event) => event.type === 'LOST')).toBe(false);
    expect(kept.seq).toBe(5);
  });

  it('numbers concurrent writers without gaps or repeats', async () => {
    const events = await Promise.all(Array.from({ length: 10 }, () => append('RACE')));
    expect(events.map((e) => e.seq).sort((x, y) => x - y)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });
});
