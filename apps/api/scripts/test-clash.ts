// Concurrency torture test for the exclusion constraints.
// Writers take the drive lock, as the real service will. The lock only orders them:
// the exclusion constraints are what reject every clash.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ClashError, DeadlockError, pgErrorCode } from '../src/db/pgErrors.ts';
import { createPool, driveTransaction, withTransaction } from '../src/db/pool.ts';

const ATTEMPTS = 50;
const at = (time: string) => `2030-01-15T${time}:00+05:30`;

interface Scope { collegeId: string; domain: string; driveId: string; companyId: string; roundId: string }
interface Who { studentId: string; panelId: string; roomId: string }
interface Slot { start: string; end: string | null; bounds?: '[)' | '[]' }

const db = createPool({ max: ATTEMPTS });
let failures = 0;

function check(ok: boolean, label: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures += 1;
}

async function insertId(client: pg.PoolClient, sql: string, params: unknown[]): Promise<string> {
  const { rows } = await client.query<{ id: string }>(`${sql} RETURNING id`, params);
  const id = rows[0]?.id;
  if (!id) throw new Error(`Insert returned no id: ${sql}`);
  return id;
}

/** One student, one panel, one room. */
async function newResources(client: pg.PoolClient, scope: Scope): Promise<Who> {
  const tag = randomUUID().slice(0, 8);
  const studentId = await insertId(
    client,
    `INSERT INTO users (email, name, role, college_domain) VALUES ($1, 'Test Student', 'student', $2)`,
    [`${tag}@${scope.domain}`, scope.domain],
  );
  const panelId = await insertId(
    client,
    `INSERT INTO panels (company_id, name, available_from, available_to) VALUES ($1, $2, $3, $4)`,
    [scope.companyId, `Panel ${tag}`, at('08:00'), at('18:00')],
  );
  const roomId = await insertId(client, `INSERT INTO rooms (drive_id, name, capacity) VALUES ($1, $2, 3)`, [
    scope.driveId,
    `Room ${tag}`,
  ]);
  return { studentId, panelId, roomId };
}

function seed(): Promise<{ scope: Scope; first: Who }> {
  return withTransaction(async (client) => {
    const domain = `torture-${randomUUID().slice(0, 8)}.test`;
    const collegeId = await insertId(client, `INSERT INTO colleges (name, domain) VALUES ('Test College', $1)`, [domain]);
    const driveId = await insertId(
      client,
      `INSERT INTO drives (college_id, name, date) VALUES ($1, 'Torture Drive', '2030-01-15')`,
      [collegeId],
    );
    const companyId = await insertId(client, `INSERT INTO companies (drive_id, name) VALUES ($1, 'Acme')`, [driveId]);
    const roundId = await insertId(
      client,
      `INSERT INTO rounds (company_id, seq, name, duration_min) VALUES ($1, 1, 'Technical', 30)`,
      [companyId],
    );
    const scope = { collegeId, domain, driveId, companyId, roundId };
    const first = await newResources(client, scope);
    await client.query('INSERT INTO shortlists (round_id, student_id) VALUES ($1, $2)', [roundId, first.studentId]);
    return { scope, first };
  }, db);
}

function cleanup(scope: Scope): Promise<void> {
  return withTransaction(async (client) => {
    await client.query('DELETE FROM interviews WHERE drive_id = $1', [scope.driveId]);
    await client.query('DELETE FROM drives WHERE id = $1', [scope.driveId]);
    await client.query('DELETE FROM users WHERE college_domain = $1', [scope.domain]);
    await client.query('DELETE FROM colleges WHERE id = $1', [scope.collegeId]);
  }, db);
}

function book(scope: Scope, who: Who, slot: Slot, onRetry: () => void = () => {}): Promise<string> {
  return driveTransaction(
    scope.driveId,
    (client) =>
      insertId(
        client,
        `INSERT INTO interviews (drive_id, company_id, round_id, student_id, panel_id, room_id, during)
         VALUES ($1, $2, $3, $4, $5, $6, tstzrange($7, $8, $9))`,
        [
          scope.driveId, scope.companyId, scope.roundId,
          who.studentId, who.panelId, who.roomId,
          slot.start, slot.end, slot.bounds ?? '[)',
        ],
      ),
    { db, onRetry },
  );
}

/** 'booked', the clashing resource, or the Postgres error code. */
async function outcome(attempt: Promise<string>): Promise<string> {
  try {
    await attempt;
    return 'booked';
  } catch (err) {
    return err instanceof ClashError ? err.resource : (pgErrorCode(err) ?? String(err));
  }
}

async function wave(name: string, scope: Scope, who: Who, slot: Slot, expected: number): Promise<string[]> {
  const booked: string[] = [];
  const unexpected: unknown[] = [];
  let clashes = 0;
  let deadlocks = 0;
  let retries = 0;
  const startedAt = performance.now();

  await Promise.all(
    Array.from({ length: ATTEMPTS }, async () => {
      try {
        booked.push(await book(scope, who, slot, () => { retries += 1; }));
      } catch (err) {
        if (err instanceof ClashError) clashes += 1;
        else if (err instanceof DeadlockError) deadlocks += 1;
        else unexpected.push(err);
      }
    }),
  );

  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
  check(
    booked.length === expected && clashes + deadlocks === ATTEMPTS - expected && unexpected.length === 0,
    `${name}: ${booked.length} booked, ${clashes} x 23P01, ${deadlocks} x 40P01, ` +
      `${unexpected.length} unexpected (${retries} deadlock retries, ${seconds}s)`,
  );
  if (unexpected.length > 0) console.error(unexpected[0]);
  return booked;
}

const { scope, first } = await seed();
try {
  // Open every connection up front so the attempts really do run at the same moment.
  const clients = await Promise.all(Array.from({ length: ATTEMPTS }, () => db.connect()));
  clients.forEach((client) => client.release());

  console.log(`Clash torture test: ${ATTEMPTS} concurrent attempts per wave\n`);
  const nine = { start: at('09:00'), end: at('09:30') };
  const [winner] = await wave('wave 1 [09:00,09:30)', scope, first, nine, 1);
  await wave('wave 2 [09:15,09:45)', scope, first, { start: at('09:15'), end: at('09:45') }, 0);
  await wave('wave 3 [09:30,10:00)', scope, first, { start: at('09:30'), end: at('10:00') }, 1);

  // With one student, panel and room, the student constraint hides the other two. Test each alone.
  const other = await withTransaction((client) => newResources(client, scope), db);
  const isolated = [
    ['student', { ...other, studentId: first.studentId }],
    ['panel', { ...other, panelId: first.panelId }],
    ['room', { ...other, roomId: first.roomId }],
  ] as const;
  for (const [resource, who] of isolated) {
    const result = await outcome(book(scope, who, nine));
    check(result === resource, `only the ${resource} overlaps: rejected as ${result}`);
  }
  const free = await outcome(book(scope, other, nine));
  check(free === 'booked', `nothing overlaps: ${free}`);

  await db.query(`UPDATE interviews SET status = 'cancelled', version = version + 1 WHERE id = $1`, [winner]);
  const rebooked = await outcome(book(scope, first, nine));
  check(rebooked === 'booked', `a cancelled slot can be booked again: ${rebooked}`);

  const badSlots: Array<[string, Slot]> = [
    ['open-ended [11:00,)', { start: at('11:00'), end: null }],
    ['closed [11:00,11:30]', { start: at('11:00'), end: at('11:30'), bounds: '[]' }],
    ['empty [11:00,11:00)', { start: at('11:00'), end: at('11:00') }],
  ];
  for (const [label, slot] of badSlots) {
    const result = await outcome(book(scope, first, slot));
    check(result === '23514', `${label} is refused by CHECK: ${result}`);
  }

  const { rows } = await db.query<{ pairs: number }>(
    `SELECT count(*)::int AS pairs
       FROM interviews a
       JOIN interviews b ON a.id < b.id AND a.during && b.during
        AND (a.student_id = b.student_id OR a.panel_id = b.panel_id OR a.room_id = b.room_id)
      WHERE a.drive_id = $1 AND b.drive_id = $1
        AND a.status <> 'cancelled' AND b.status <> 'cancelled'`,
    [scope.driveId],
  );
  check(rows[0]?.pairs === 0, `double-booked pairs in the database: ${rows[0]?.pairs}`);
} finally {
  await cleanup(scope);
  await db.end();
}

console.log(failures === 0 ? '\nAll checks passed: 0 double-bookings.' : `\n${failures} check(s) FAILED.`);
process.exitCode = failures === 0 ? 0 : 1;
