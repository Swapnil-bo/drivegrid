import type { ImportMode, ImportResult, ImportRowError } from '@drivegrid/shared';
import type pg from 'pg';
import { appendDriveEvent } from '../events/eventStore.ts';
import { driveTransaction } from '../../db/pool.ts';
import { ConflictError } from '../../http/errors.ts';
import { one } from '../drives/changeDrive.ts';
import { parseShortlist, type ShortlistRow } from './parseShortlist.ts';

type Resolved = ShortlistRow & { roundId: string };

/** Referential checks against the drive, plus duplicates within the file. */
async function resolveRows(client: pg.PoolClient, driveId: string, domain: string, rows: ShortlistRow[]) {
  const rounds = await client.query<{ company: string; seq: number | null; roundId: string | null }>(
    `SELECT c.name AS company, r.seq, r.id AS "roundId"
       FROM companies c LEFT JOIN rounds r ON r.company_id = c.id
      WHERE c.drive_id = $1`,
    [driveId],
  );
  const companies = new Set(rounds.rows.map((r) => r.company));
  const roundIds = new Map(rounds.rows.map((r) => [`${r.seq} ${r.company}`, r.roundId]));

  const taken = await client.query<{ email: string }>(
    `SELECT email FROM users
      WHERE email = ANY($1::text[]) AND (role <> 'student' OR college_domain IS DISTINCT FROM $2)`,
    [rows.map((r) => r.student_email), domain],
  );
  const notStudents = new Set(taken.rows.map((r) => r.email));

  const valid: Resolved[] = [];
  const errors: ImportRowError[] = [];
  const firstSeen = new Map<string, number>();
  for (const row of rows) {
    const fail = (column: 'student_email' | 'company_name' | 'round_seq', reason: string) =>
      errors.push({ row: row.row, column, value: String(row[column]), reason });
    const roundId = roundIds.get(`${row.round_seq} ${row.company_name}`);

    if (row.student_email.split('@')[1] !== domain) fail('student_email', `Email must end in @${domain}`);
    else if (notStudents.has(row.student_email)) {
      fail('student_email', 'This email belongs to an account that is not a student here');
    } else if (!companies.has(row.company_name)) fail('company_name', 'No company with this name in this drive');
    else if (!roundId) fail('round_seq', 'This company has no round with this number');
    else {
      const key = `${roundId} ${row.student_email}`;
      const first = firstSeen.get(key);
      if (first) fail('student_email', `Duplicate of row ${first} (same student, company and round)`);
      else {
        firstSeen.set(key, row.row);
        valid.push({ ...row, roundId });
      }
    }
  }
  return { valid, errors };
}

/** Set-based, so thousands of rows cost three statements. Existing names are never overwritten. */
async function upsert(client: pg.PoolClient, domain: string, rows: Resolved[]): Promise<number> {
  const emails = rows.map((r) => r.student_email);
  await client.query(
    `INSERT INTO users (email, name, role, college_domain)
     SELECT DISTINCT ON (email) email, name, 'student', $3
       FROM unnest($1::text[], $2::text[]) AS input(email, name)
     ON CONFLICT (email) DO NOTHING`,
    [emails, rows.map((r) => r.student_name), domain],
  );
  const result = await client.query(
    `INSERT INTO shortlists (round_id, student_id, priority_weight)
     SELECT input.round_id, u.id, input.weight
       FROM unnest($1::uuid[], $2::text[], $3::int[]) AS input(round_id, email, weight)
       JOIN users u ON u.email = input.email AND u.role = 'student'
     ON CONFLICT (round_id, student_id) DO UPDATE SET priority_weight = EXCLUDED.priority_weight`,
    [rows.map((r) => r.roundId), emails, rows.map((r) => r.priority_weight)],
  );
  return result.rowCount ?? 0;
}

export function importShortlist(
  driveId: string,
  actorId: string,
  csv: string,
  mode: ImportMode,
): Promise<ImportResult> {
  const parsed = parseShortlist(csv);

  return driveTransaction(driveId, async (client) => {
    const drive = await one<{ status: string; domain: string }>(
      client,
      'SELECT d.status, g.domain FROM drives d JOIN colleges g ON g.id = d.college_id WHERE d.id = $1',
      [driveId],
    );
    if (drive.status === 'completed' || drive.status === 'cancelled') {
      throw new ConflictError(`This drive is ${drive.status}.`);
    }

    const { valid, errors: referenceErrors } = await resolveRows(client, driveId, drive.domain, parsed.rows);
    const errors = [...parsed.errors, ...referenceErrors].sort((a, b) => a.row - b.row);

    // Nothing has been written yet, so strict mode only has to stop here.
    const blocked = mode === 'strict' && errors.length > 0;
    const importedCount = blocked || valid.length === 0 ? 0 : await upsert(client, drive.domain, valid);

    if (importedCount > 0) {
      const summary = { importedCount, skippedCount: parsed.total - importedCount, mode };
      await client.query(
        `INSERT INTO audit_logs (drive_id, actor_id, action, entity_type, entity_id, after_state)
         VALUES ($1, $2, 'shortlist.imported', 'drive', $1, $3)`,
        [driveId, actorId, summary],
      );
      // Counts only: no student data in the event stream.
      await appendDriveEvent(client, { driveId, actorId, type: 'shortlist.imported', payload: summary });
    }
    return { importedCount, skippedCount: parsed.total - importedCount, errors };
  });
}
