import type { ImportRowError } from '@drivegrid/shared';
import { CsvError, parse } from 'csv-parse/sync';
import { z } from 'zod';
import { HttpError } from '../../http/errors.ts';

const COLUMNS = ['student_email', 'student_name', 'company_name', 'round_seq', 'priority_weight'] as const;
const MAX_ROWS = 5000;

const wholeNumber = (max: number) =>
  z
    .string()
    .regex(/^\d+$/, 'Must be a whole number')
    .transform(Number)
    .pipe(z.int().min(1, 'Must be at least 1').max(max, `Must be at most ${max}`));

const text = z.string().min(1, 'Required').max(200, 'Too long');

const rowSchema = z.object({
  student_email: z.string().toLowerCase().pipe(z.email('Not a valid email address').max(254)),
  student_name: text,
  company_name: text,
  round_seq: wholeNumber(20),
  priority_weight: wholeNumber(100),
});

export type ShortlistRow = z.infer<typeof rowSchema> & { row: number };

const badFile = (message: string) => new HttpError(400, 'INVALID_CSV', message);

function records(csv: string): string[][] {
  try {
    return parse(csv, { bom: true, trim: true, relax_column_count: true }) as string[][];
  } catch (err) {
    if (err instanceof CsvError) throw badFile(err.message);
    throw err;
  }
}

/** Checks each row on its own. Anything that needs the database happens in importShortlist. */
export function parseShortlist(csv: string): { rows: ShortlistRow[]; errors: ImportRowError[]; total: number } {
  const [header, ...body] = records(csv);
  if (!header) throw badFile('The file is empty.');
  const names = header.map((name) => name.toLowerCase());
  if (names.length !== COLUMNS.length || !COLUMNS.every((column) => names.includes(column))) {
    throw badFile(`The first row must be exactly these columns: ${COLUMNS.join(',')}`);
  }
  if (body.length > MAX_ROWS) {
    throw new HttpError(413, 'TOO_MANY_ROWS', `Import at most ${MAX_ROWS} rows at a time.`);
  }

  const rows: ShortlistRow[] = [];
  const errors: ImportRowError[] = [];
  let total = 0;
  body.forEach((cells, index) => {
    // Spreadsheets often export trailing ",,,," rows. They are not data.
    if (cells.every((cell) => cell === '')) return;
    total += 1;
    const row = index + 2;
    if (cells.length !== names.length) {
      const reason = `Expected ${names.length} values, found ${cells.length}`;
      errors.push({ row, column: 'row', value: cells.join(','), reason });
      return;
    }
    const raw = Object.fromEntries(names.map((name, i) => [name, cells[i] ?? '']));
    const result = rowSchema.safeParse(raw);
    if (result.success) {
      rows.push({ ...result.data, row });
      return;
    }
    for (const issue of result.error.issues) {
      const column = String(issue.path[0]);
      errors.push({ row, column, value: raw[column] ?? '', reason: issue.message });
    }
  });
  return { rows, errors, total };
}
