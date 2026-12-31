import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { ClashError, DeadlockError, pgErrorCode, toClashError } from '../db/pgErrors.ts';
import { HttpError, VersionConflictError } from '../http/errors.ts';

const UNIQUE_VIOLATION = '23505';

export const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const error = toClashError(err) ?? err;

  if (error instanceof ZodError) {
    const fields = error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
    res.status(400).json({ error: 'VALIDATION', fields });
    return;
  }
  if (error instanceof ClashError) {
    res.status(error.status).json(error.toResponse());
    return;
  }
  if (error instanceof DeadlockError) {
    res.set('Retry-After', '1').status(error.status).json({ error: 'BUSY', message: 'Please retry.' });
    return;
  }
  if (error instanceof VersionConflictError) {
    res.status(error.status).json({ error: error.code, message: error.message, ...error.details });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  if (pgErrorCode(error) === UNIQUE_VIOLATION) {
    res.status(409).json({ error: 'CONFLICT', message: 'That record already exists.' });
    return;
  }
  // express.json() sets `status` for malformed or oversized bodies.
  const status =
    typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
      ? error.status
      : 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status >= 500 ? 'INTERNAL' : 'BAD_REQUEST' });
};
