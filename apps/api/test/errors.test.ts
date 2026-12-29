import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.ts';
import { pool } from '../src/db/pool.ts';
import { ForbiddenError, NotFoundError, UnauthorizedError, VersionConflictError } from '../src/http/errors.ts';
import { errorHandler } from '../src/middleware/errorHandler.ts';

/** A one-route app whose handler fails the way `run` does. */
function failing(run: () => unknown) {
  const app = express();
  app.get('/', async () => {
    await run();
  });
  app.use(errorHandler);
  return request(app).get('/');
}

afterAll(() => pool.end());

describe('central error handler', () => {
  it.each([
    [new UnauthorizedError(), 401, 'UNAUTHORIZED'],
    [new ForbiddenError(), 403, 'FORBIDDEN'],
    [new NotFoundError(), 404, 'NOT_FOUND'],
    [new VersionConflictError(), 412, 'VERSION_CONFLICT'],
  ])('maps %s', async (error, status, code) => {
    const res = await failing(() => {
      throw error;
    });
    expect(res.status).toBe(status);
    expect(res.body.error).toBe(code);
  });

  it('lists the failing fields of a ZodError', async () => {
    const res = await failing(() => z.object({ name: z.string() }).parse({ name: 1 }));
    expect(res.status).toBe(400);
    expect(res.body.fields).toEqual([expect.objectContaining({ path: 'name' })]);
  });

  it('turns a real unique violation into 409', async () => {
    const insert = () => pool.query(`INSERT INTO colleges (name, domain) VALUES ('Twice', 'twice.test')`);
    await insert();
    const res = await failing(insert);
    expect(res.status).toBe(409);
  });
});

describe('app', () => {
  it('runs against the test database', async () => {
    const { rows } = await pool.query<{ name: string }>('SELECT current_database() AS name');
    expect(rows[0]?.name).toMatch(/_test$/);
    expect((await request(createApp()).get('/health')).status).toBe(200);
  });

  it('answers unknown routes with 404', async () => {
    const res = await request(createApp()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('NOT_FOUND');
  });
});
