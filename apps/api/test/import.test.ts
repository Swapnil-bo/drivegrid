import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { pool } from '../src/db/pool.ts';
import { createSchedulingTenant, shortlistedStudent } from './scheduleFixtures.ts';

const app = createApp();
afterAll(() => pool.end());

const HEADER = 'student_email,student_name,company_name,round_seq,priority_weight';

async function setup() {
  const t = await createSchedulingTenant();
  const { rows } = await pool.query<{ name: string }>('SELECT name FROM companies WHERE id = $1', [t.companyId]);
  const company = rows[0]!.name;
  const line = (who: string, over: { company?: string; round?: string; weight?: string; domain?: string } = {}) =>
    [
      `${who}@${over.domain ?? t.domain}`,
      `Student ${who}`,
      `"${over.company ?? company}"`,
      over.round ?? '1',
      over.weight ?? '2',
    ].join(',');
  const post = (mode = '') =>
    request(app)
      .post(`/drives/${t.driveId}/import${mode && `?mode=${mode}`}`)
      .set('Origin', env.WEB_ORIGIN)
      .set('Cookie', t.adminCookie);
  const upload = (lines: string[], mode = '') =>
    post(mode).attach('file', Buffer.from([HEADER, ...lines].join('\n')), 'list.csv');
  const shortlisted = async () => {
    const result = await pool.query<{ email: string; weight: number }>(
      `SELECT u.email, s.priority_weight AS weight FROM shortlists s JOIN users u ON u.id = s.student_id
        WHERE s.round_id = $1 ORDER BY u.email`,
      [t.roundId],
    );
    return result.rows;
  };
  return { ...t, line, post, upload, shortlisted };
}

const mixed = (line: Awaited<ReturnType<typeof setup>>['line']) => [
  line('asha'), // row 2
  line('bad', { domain: 'gmail.com' }), // row 3
  line('ravi', { company: 'Nobody Ltd' }), // row 4
  ',,,,', // row 5, blank
  line('meena', { round: '7' }), // row 6
  line('asha'), // row 7, duplicate
  line('john', { weight: 'high' }), // row 8
  line('zoya'), // row 9
];

describe('POST /drives/:id/import', () => {
  it('imports the good rows and reports exact row numbers for the rest', async () => {
    const t = await setup();
    const res = await t.upload(mixed(t.line));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ importedCount: 2, skippedCount: 5 });
    expect(res.body.errors.map((e: { row: number; column: string }) => [e.row, e.column])).toEqual([
      [3, 'student_email'],
      [4, 'company_name'],
      [6, 'round_seq'],
      [7, 'student_email'],
      [8, 'priority_weight'],
    ]);
    expect(res.body.errors[4].value).toBe('high');
    expect(await t.shortlisted()).toEqual([
      { email: `asha@${t.domain}`, weight: 2 },
      { email: `zoya@${t.domain}`, weight: 2 },
    ]);
  });

  it('writes nothing in strict mode when any row is bad', async () => {
    const t = await setup();
    const res = await t.upload(mixed(t.line), 'strict');
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ importedCount: 0, skippedCount: 7 });
    expect(await t.shortlisted()).toEqual([]);
    const users = await pool.query('SELECT 1 FROM users WHERE email = $1', [`asha@${t.domain}`]);
    expect(users.rowCount).toBe(0);
  });

  it('accepts a raw CSV body and updates instead of duplicating', async () => {
    const t = await setup();
    const send = (weight: string) =>
      t
        .post('strict')
        .set('Content-Type', 'text/csv')
        .send(`\uFEFF${HEADER}\r\n${t.line('asha', { weight })}\r\n`);
    expect((await send('2')).body.importedCount).toBe(1);
    expect((await send('9')).body.importedCount).toBe(1);
    expect(await t.shortlisted()).toEqual([{ email: `asha@${t.domain}`, weight: 9 }]);
  });

  it('rejects a wrong header and an oversized file', async () => {
    const t = await setup();
    const wrong = await t.post().set('Content-Type', 'text/csv').send('email,name\na,b');
    expect(wrong.body.error).toBe('INVALID_CSV');
    const big = await t.post().attach('file', Buffer.alloc(5 * 1024 * 1024 + 1, 'a'), 'big.csv');
    expect(big.status).toBe(413);
  });

  it('is admin only', async () => {
    const t = await setup();
    const student = await shortlistedStudent(t.domain, t.roundId);
    const res = await request(app)
      .post(`/drives/${t.driveId}/import`)
      .set('Origin', env.WEB_ORIGIN)
      .set('Cookie', student.cookie)
      .set('Content-Type', 'text/csv')
      .send(HEADER);
    expect(res.status).toBe(403);
  });
});
