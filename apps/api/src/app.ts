import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { ClashError, DeadlockError, toClashError } from './db/pgErrors.ts';
import { pool } from './db/pool.ts';

export const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const error = toClashError(err) ?? err;

  if (error instanceof ClashError) {
    res.status(error.status).json(error.toResponse());
    return;
  }
  if (error instanceof DeadlockError) {
    res.set('Retry-After', '1').status(error.status).json({ error: 'BUSY', message: 'Please retry.' });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ error: 'VALIDATION', issues: error.issues });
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

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND' });
  });
  app.use(errorHandler);
  return app;
}
