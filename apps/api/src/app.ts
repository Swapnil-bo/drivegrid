import express from 'express';
import { pool } from './db/pool.ts';
import { NotFoundError } from './http/errors.ts';
import { errorHandler } from './middleware/errorHandler.ts';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  });

  app.use(() => {
    throw new NotFoundError('No such route.');
  });
  app.use(errorHandler);
  return app;
}
