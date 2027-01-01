import { Redis } from 'ioredis';
import { env } from '../../config/env.ts';
import type { DriveEvent } from './eventStore.ts';

export const driveChannel = (driveId: string): string => `drive:${driveId}:events`;

let publisher: Redis | undefined;

function connection(): Redis {
  if (!publisher) {
    publisher = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
    publisher.on('error', (err) => console.error('[redis]', err.message));
  }
  return publisher;
}

/**
 * Not awaited: the change is already committed, so a Redis outage must not fail or stall the
 * request. Postgres stays the record, and subscribers catch up from it.
 */
export function publishDriveEvent(event: DriveEvent): void {
  connection()
    .publish(driveChannel(event.driveId), JSON.stringify(event))
    .catch((err: Error) => console.error(`[redis] could not publish event ${event.seq}:`, err.message));
}

let subscriber: Redis | undefined;
const listeners = new Map<string, Set<() => void>>();

function subscriberConnection(): Redis {
  if (!subscriber) {
    subscriber = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
    subscriber.on('error', (err) => console.error('[redis]', err.message));
    subscriber.on('message', (channel: string) => {
      for (const wake of listeners.get(channel) ?? []) wake();
    });
  }
  return subscriber;
}

/**
 * One Redis connection serves every stream in this process. If Redis is down the stream still
 * opens, and catches up from Postgres on each heartbeat.
 */
export async function subscribeToDrive(driveId: string, wake: () => void): Promise<() => void> {
  const channel = driveChannel(driveId);
  const redis = subscriberConnection();
  const wakers = listeners.get(channel) ?? new Set<() => void>();
  listeners.set(channel, wakers.add(wake));
  try {
    await redis.subscribe(channel);
  } catch (err) {
    console.error('[redis] could not subscribe:', (err as Error).message);
  }
  return () => {
    wakers.delete(wake);
    if (wakers.size === 0 && listeners.get(channel) === wakers) {
      listeners.delete(channel);
      redis.unsubscribe(channel).catch(() => {});
    }
  };
}

export const SOLVER_QUEUE = 'solver:queue';

/** A lost nudge only delays the job until the worker's next poll. */
export function wakeSolverWorkers(): void {
  connection()
    .lpush(SOLVER_QUEUE, '1')
    .catch((err: Error) => console.error('[redis] could not wake the solver:', err.message));
}

export function closeBus(): void {
  publisher?.disconnect();
  subscriber?.disconnect();
  publisher = undefined;
  subscriber = undefined;
  listeners.clear();
}
