import type { Request, Response } from 'express';
import { env } from '../../config/env.ts';
import { pool } from '../../db/pool.ts';
import { isSessionActive, type SessionUser } from '../auth/sessions.ts';
import { subscribeToDrive } from './bus.ts';
import { loadViewer, visiblePayload, type StoredEvent } from './visibility.ts';

const PAGE = 500;
const openStreams = new Set<() => void>();

/** For shutdown: server.close() would otherwise wait on these forever. */
export function closeStreams(): void {
  for (const close of openStreams) close();
}

function lastEventId(req: Request): number {
  const raw = req.get('last-event-id') ?? req.query.lastEventId;
  return typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
}

export async function streamDrive(
  req: Request,
  res: Response,
  driveId: string,
  user: SessionUser,
  token: string,
): Promise<void> {
  if (res.destroyed) return;
  let sent = lastEventId(req);
  let closed = false;
  let running = false;
  let again = false;
  let unsubscribe = () => {};
  let heartbeat: NodeJS.Timeout | undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
    openStreams.delete(close);
    res.end();
  };
  res.on('close', close);
  openStreams.add(close);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');

  /**
   * Sends everything after `sent`, in sequence order. Postgres is the only source: Redis messages
   * can arrive out of order or not at all, so they only say "look again".
   */
  const pump = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const viewer = await loadViewer(user);
      let more = true;
      while (!closed && (more || again)) {
        again = false;
        const { rows } = await pool.query<StoredEvent & { seq: number; type: string }>(
          `SELECT seq, type, payload, target_student_ids AS "targetStudentIds"
             FROM drive_events WHERE drive_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
          [driveId, sent, PAGE],
        );
        if (closed) break;
        for (const row of rows) {
          sent = row.seq;
          const payload = visiblePayload(viewer, row);
          if (payload) res.write(`id: ${row.seq}\nevent: ${row.type}\ndata: ${JSON.stringify(payload)}\n\n`);
        }
        more = rows.length === PAGE;
      }
    } catch (err) {
      // The client reconnects with Last-Event-ID, so closing loses nothing.
      console.error('[sse] replay failed:', (err as Error).message);
      close();
    } finally {
      running = false;
    }
  };

  // Subscribe before the first read, so nothing committed in between goes unnoticed.
  unsubscribe = await subscribeToDrive(driveId, () => void pump());
  if (closed) {
    unsubscribe();
    return;
  }

  heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
    void isSessionActive(token)
      .then((active) => (active ? pump() : close()))
      .catch(close);
  }, env.SSE_HEARTBEAT_MS);

  await pump();
}
