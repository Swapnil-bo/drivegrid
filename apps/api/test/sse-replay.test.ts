import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool } from '../src/db/pool.ts';
import { closeBus } from '../src/modules/events/bus.ts';
import { closeStreams } from '../src/modules/events/stream.ts';
import { at, createSchedulingTenant, shortlistedStudent } from './scheduleFixtures.ts';

const app = createApp();
let server: Server;
let t: Awaited<ReturnType<typeof createSchedulingTenant>>;

const start = () => {
  server = app.listen(0);
};
const stop = async () => {
  closeStreams();
  await new Promise<void>((resolve) => server.close(() => resolve()));
};

beforeEach(async () => {
  t = await createSchedulingTenant();
  start();
});
afterEach(stop);
afterAll(async () => {
  closeBus();
  await pool.end();
});

interface Frame {
  id: number;
  event: string;
  data: { interviews: { id: string; studentId: string }[] };
}

/** A minimal EventSource: collects frames until disconnect(). */
async function connect(cookie: string, lastEventId?: number) {
  const abort = new AbortController();
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/drives/${t.driveId}/stream`, {
    headers: { cookie, ...(lastEventId !== undefined && { 'last-event-id': String(lastEventId) }) },
    signal: abort.signal,
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/event-stream');

  const frames: Frame[] = [];
  const reading = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of res.body!) {
        buffer += decoder.decode(chunk, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop()!;
        for (const block of blocks) {
          const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(block)?.[1];
          const id = field('id');
          if (id) frames.push({ id: Number(id), event: field('event')!, data: JSON.parse(field('data')!) });
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) throw err;
    }
  })();

  return {
    frames,
    ids: () => frames.map((frame) => frame.id),
    received: (count: number) => expect.poll(() => frames.length, { timeout: 3000 }).toBeGreaterThanOrEqual(count),
    async disconnect() {
      abort.abort();
      await reading;
    },
  };
}

const send = (method: 'post' | 'patch', path: string, body: object) =>
  request(app)[method](path).set('Origin', env.WEB_ORIGIN).set('Cookie', t.adminCookie).send(body);

const newStudent = () => shortlistedStudent(t.domain, t.roundId);

/** Books one half-hour slot at the given hour. */
async function book(hour: number, studentId?: string) {
  const student = studentId ?? (await newStudent()).id;
  const time = String(hour).padStart(2, '0');
  const res = await send('post', `/drives/${t.driveId}/interviews`, {
    roundId: t.roundId,
    studentId: student,
    panelId: t.panelId,
    roomId: t.roomId,
    startsAt: at(`${time}:00`),
    endsAt: at(`${time}:30`),
  });
  expect(res.status).toBe(201);
  return res.body.interview.id as string;
}

describe('SSE resume', () => {
  it('replays exactly what was missed across a disconnect and a server restart', async () => {
    const phone = await connect(t.adminCookie);
    const first = await book(1);
    const second = await book(2);
    await book(3);
    await phone.received(3);
    expect(phone.ids()).toEqual([1, 2, 3]);
    await phone.disconnect();
    await stop();

    // Five mutations while the phone is offline.
    await book(4); // 4
    await book(5); // 5
    const moved = await send('patch', `/interviews/${first}`, { startsAt: at('06:00'), endsAt: at('06:30') }).set(
      'If-Match',
      '"1"',
    );
    expect(moved.status).toBe(200); // 6
    const swapped = await send('post', '/interviews/swap', {
      interviewAId: first,
      versionA: 2,
      interviewBId: second,
      versionB: 1,
      swapMode: 'time',
    });
    expect(swapped.status).toBe(200); // 7
    const cancelled = await send('patch', `/interviews/${second}`, { status: 'cancelled' }).set('If-Match', '"2"');
    expect(cancelled.status).toBe(200); // 8

    start();
    const back = await connect(t.adminCookie, 3);
    await back.received(5);
    expect(back.ids()).toEqual([4, 5, 6, 7, 8]);
    expect(back.frames.map((frame) => frame.event)).toEqual([
      'INTERVIEW_CREATED',
      'INTERVIEW_CREATED',
      'INTERVIEW_UPDATED',
      'INTERVIEWS_SWAPPED',
      'INTERVIEW_CANCELLED',
    ]);

    // Live delivery carries on from the replay without repeating anything.
    await book(7);
    await back.received(6);
    expect(back.ids()).toEqual([4, 5, 6, 7, 8, 9]);
    await back.disconnect();
  });

  it('has no gap or duplicate when writes land while it is reconnecting', async () => {
    await book(1);
    const writes = Promise.all([2, 3, 4, 5, 6].map((hour) => book(hour)));
    const client = await connect(t.adminCookie, 0);
    await writes;
    await client.received(6);
    expect(client.ids()).toEqual([1, 2, 3, 4, 5, 6]);
    await client.disconnect();
  });
});

describe('SSE isolation', () => {
  it('never sends one student another student’s events, live or replayed', async () => {
    const [a, b] = [await newStudent(), await newStudent()];
    const streamA = await connect(a.cookie);
    const streamB = await connect(b.cookie);

    const interviewA = await book(1, a.id);
    const interviewB = await book(2, b.id);
    await streamA.received(1);
    await streamB.received(1);
    const swap = { interviewAId: interviewA, versionA: 1, interviewBId: interviewB, versionB: 1, swapMode: 'time' };
    expect((await send('post', '/interviews/swap', swap)).status).toBe(200);
    await streamA.received(2);
    await streamB.received(2);
    const replayB = await connect(b.cookie, 0);
    await replayB.received(2);

    // Each sees their own booking and half of the swap, and no trace of the other.
    expect(streamA.ids()).toEqual([1, 3]);
    for (const stream of [streamB, replayB]) {
      expect(stream.ids()).toEqual([2, 3]);
      expect(JSON.stringify(stream.frames)).not.toContain(a.id);
      expect(JSON.stringify(stream.frames)).not.toContain(interviewA);
    }
    expect(JSON.stringify(streamA.frames)).not.toContain(b.id);
    await Promise.all([streamA, streamB, replayB].map((stream) => stream.disconnect()));
  });
});
