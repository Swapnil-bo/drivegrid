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

export function closeBus(): void {
  publisher?.disconnect();
  publisher = undefined;
}
