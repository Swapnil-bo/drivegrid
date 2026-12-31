import type { CreateInterviewInput, Interview } from '@drivegrid/shared';
import { appendDriveEvent } from '../../db/events.ts';
import { driveTransaction } from '../../db/pool.ts';
import { ConflictError, HttpError } from '../../http/errors.ts';
import { one } from '../drives/changeDrive.ts';
import { INTERVIEW_COLUMNS, toInterview, withClashDiagnostics, writeAudit, type InterviewRow } from './repository.ts';

const invalid = (code: string, message: string) => new HttpError(422, code, message);

export function bookInterview(driveId: string, actorId: string, input: CreateInterviewInput): Promise<Interview> {
  const { roundId, studentId, panelId, roomId, startsAt, endsAt } = input;

  // The drive lock makes the checks below stay true until commit.
  return driveTransaction(driveId, async (client) => {
    const drive = await one<{ status: string; domain: string }>(
      client,
      'SELECT d.status, g.domain FROM drives d JOIN colleges g ON g.id = d.college_id WHERE d.id = $1',
      [driveId],
    );
    if (drive.status === 'completed' || drive.status === 'cancelled') {
      throw new ConflictError(`This drive is ${drive.status}.`);
    }

    const { rows: rounds } = await client.query<{ companyId: string }>(
      `SELECT c.id AS "companyId" FROM rounds r JOIN companies c ON c.id = r.company_id
        WHERE r.id = $1 AND c.drive_id = $2`,
      [roundId, driveId],
    );
    const companyId = rounds[0]?.companyId;
    if (!companyId) throw invalid('UNKNOWN_ROUND', 'That round is not part of this drive.');

    const { rows: panels } = await client.query<{ inHours: boolean }>(
      `SELECT $3::timestamptz >= available_from AND $4::timestamptz <= available_to AS "inHours"
         FROM panels WHERE id = $1 AND company_id = $2`,
      [panelId, companyId, startsAt, endsAt],
    );
    if (!panels[0]) throw invalid('UNKNOWN_PANEL', "That panel does not belong to the round's company.");
    if (!panels[0].inHours) throw invalid('OUTSIDE_PANEL_HOURS', 'The panel is not available for that whole slot.');

    const room = await client.query('SELECT 1 FROM rooms WHERE id = $1 AND drive_id = $2', [roomId, driveId]);
    if (room.rowCount !== 1) throw invalid('UNKNOWN_ROOM', 'That room is not part of this drive.');

    const { rows: shortlists } = await client.query<{ id: string; status: string }>(
      `SELECT s.id, s.status FROM shortlists s JOIN users u ON u.id = s.student_id
        WHERE s.round_id = $1 AND s.student_id = $2 AND u.role = 'student' AND u.college_domain = $3`,
      [roundId, studentId, drive.domain],
    );
    const shortlist = shortlists[0];
    if (!shortlist) throw invalid('NOT_SHORTLISTED', 'That student is not shortlisted for this round.');
    if (shortlist.status === 'rejected' || shortlist.status === 'withdrawn') {
      throw new ConflictError(`This shortlist entry is ${shortlist.status}.`);
    }

    // No constraint covers "one live interview per student per round", so check it under the lock.
    const existing = await client.query(
      `SELECT 1 FROM interviews
        WHERE round_id = $1 AND student_id = $2 AND status NOT IN ('cancelled', 'no_show')`,
      [roundId, studentId],
    );
    if (existing.rowCount) throw new ConflictError('This student already has an interview for this round.');

    const row = await withClashDiagnostics(client, { studentId, panelId, roomId, startsAt, endsAt }, () =>
      one<InterviewRow>(
        client,
        `INSERT INTO interviews AS i (drive_id, company_id, round_id, student_id, panel_id, room_id, during)
         VALUES ($1, $2, $3, $4, $5, $6, tstzrange($7, $8, '[)'))
         RETURNING ${INTERVIEW_COLUMNS}`,
        [driveId, companyId, roundId, studentId, panelId, roomId, startsAt, endsAt],
      ),
    );
    const interview = toInterview(row);

    await client.query("UPDATE shortlists SET status = 'scheduled' WHERE id = $1", [shortlist.id]);
    await writeAudit(client, {
      driveId,
      actorId,
      action: 'interview.created',
      interviewId: interview.id,
      before: null,
      after: interview,
    });
    // Ids only: this payload will be streamed, and fanout filters on them.
    await appendDriveEvent(client, driveId, actorId, 'interview.created', {
      id: interview.id,
      version: interview.version,
      companyId,
      studentId,
      panelId,
    });
    return interview;
  });
}
