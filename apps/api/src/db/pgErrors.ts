import { setTimeout as sleep } from 'node:timers/promises';
import type { ClashResource, ClashResponse } from '@drivegrid/shared';

const EXCLUSION_VIOLATION = '23P01';
const DEADLOCK_DETECTED = '40P01';

const CLASH_CONSTRAINTS: Readonly<Record<string, ClashResource>> = {
  excl_student_clash: 'student',
  excl_panel_clash: 'panel',
  excl_room_clash: 'room',
};

export function pgErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  return typeof err.code === 'string' ? err.code : undefined;
}

function pgConstraint(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('constraint' in err)) return undefined;
  return typeof err.constraint === 'string' ? err.constraint : undefined;
}

export class ClashError extends Error {
  override readonly name = 'ClashError';
  readonly status = 409;
  readonly resource: ClashResource;

  readonly conflictingInterviewId: string | undefined;

  constructor(resource: ClashResource, options?: ErrorOptions & { conflictingInterviewId?: string | undefined }) {
    super(`This time overlaps another interview for the same ${resource}.`, options);
    this.resource = resource;
    this.conflictingInterviewId = options?.conflictingInterviewId;
  }

  /** Safe for clients. The Postgres detail (which describes the other booking) stays in `cause`. */
  toResponse(): ClashResponse {
    return {
      error: 'CLASH',
      resource: this.resource,
      message: this.message,
      ...(this.conflictingInterviewId && { conflictingInterviewId: this.conflictingInterviewId }),
    };
  }
}

export class DeadlockError extends Error {
  override readonly name = 'DeadlockError';
  readonly status = 503;
  readonly attempts: number;

  constructor(attempts: number, options?: ErrorOptions) {
    super(`Gave up after ${attempts} deadlocked attempts.`, options);
    this.attempts = attempts;
  }
}

export function toClashError(err: unknown): ClashError | null {
  if (pgErrorCode(err) !== EXCLUSION_VIOLATION) return null;
  const resource = CLASH_CONSTRAINTS[pgConstraint(err) ?? ''];
  return resource ? new ClashError(resource, { cause: err }) : null;
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  onRetry?: (attempt: number) => void;
}

export async function withDeadlockRetry<T>(
  operation: () => Promise<T>,
  { maxRetries = 2, baseDelayMs = 50, onRetry }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      if (pgErrorCode(err) !== DEADLOCK_DETECTED) throw err;
      if (attempt > maxRetries) throw new DeadlockError(attempt, { cause: err });
      onRetry?.(attempt);
      // Exponential backoff with full jitter, so the losers do not collide again in step.
      await sleep(Math.random() * baseDelayMs * 2 ** (attempt - 1));
    }
  }
}
