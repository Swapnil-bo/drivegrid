import { DRIVE_STATUSES, type DriveStatus } from '@drivegrid/shared';
import { Router } from 'express';
import { z } from 'zod';
import { appendDriveEvent } from '../events/eventStore.ts';
import { driveTransaction, pool, withTransaction } from '../../db/pool.ts';
import { ConflictError } from '../../http/errors.ts';
import { currentUser, requireDriveAccess, requireDriveOwnership, requireRole } from '../../middleware/auth.ts';
import { changeDrive, one } from './changeDrive.ts';
import { VISIBLE_DRIVE, visibilityParams } from './visibility.ts';

// date::text keeps the calendar day. As a JS Date it would shift to the previous day in IST.
const COLUMNS = 'id, name, date::text AS date, status';
interface Drive { id: string; name: string; date: string; status: DriveStatus }

const NEXT_STATUS: Record<DriveStatus, readonly DriveStatus[]> = {
  draft: ['scheduled', 'cancelled'],
  scheduled: ['draft', 'live', 'cancelled'],
  live: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

const name = z.string().trim().min(1).max(120);
const newDrive = z.object({ name, date: z.iso.date() });
const newStatus = z.object({ status: z.enum(DRIVE_STATUSES) });
const newCompany = z.object({ name, priorityWeight: z.int().min(1).max(100).default(1) });
const newRoom = z.object({ name, capacity: z.int().min(1).max(1000) });
const idParam = z.object({ id: z.uuid() });

export function driveRouter(): Router {
  const router = Router();
  const adminOfDrive = [requireRole('admin'), requireDriveOwnership];

  router.post('/', requireRole('admin'), async (req, res) => {
    const body = newDrive.parse(req.body);
    const user = currentUser(req);
    const drive = await withTransaction(async (client) => {
      const row = await one<Drive>(
        client,
        `INSERT INTO drives (college_id, name, date)
         SELECT id, $2::text, $3::date FROM colleges WHERE domain = $1
         RETURNING ${COLUMNS}`,
        [user.collegeDomain, body.name, body.date],
      );
      await appendDriveEvent(client, { driveId: row.id, actorId: user.id, type: 'drive.created', payload: { id: row.id } });
      return row;
    });
    res.status(201).json({ drive });
  });

  router.get('/', async (req, res) => {
    const { rows } = await pool.query<Drive>(
      `SELECT d.id, d.name, d.date::text AS date, d.status
         FROM drives d JOIN colleges g ON g.id = d.college_id
        WHERE ${VISIBLE_DRIVE}
        ORDER BY d.date DESC, d.name`,
      visibilityParams(currentUser(req)),
    );
    res.json({ drives: rows });
  });

  router.get('/:id', requireDriveAccess, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query<Drive>(`SELECT ${COLUMNS} FROM drives WHERE id = $1`, [id]);
    res.json({ drive: rows[0] });
  });

  router.patch('/:id/status', ...adminOfDrive, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { status } = newStatus.parse(req.body);
    const drive = await driveTransaction(id, async (client) => {
      const current = await one<{ status: DriveStatus }>(client, 'SELECT status FROM drives WHERE id = $1', [id]);
      if (!NEXT_STATUS[current.status].includes(status)) {
        throw new ConflictError(`A ${current.status} drive cannot become ${status}.`);
      }
      const row = await one<Drive>(client, `UPDATE drives SET status = $2 WHERE id = $1 RETURNING ${COLUMNS}`, [
        id,
        status,
      ]);
      await appendDriveEvent(client, {
        driveId: id,
        actorId: currentUser(req).id,
        type: 'drive.status_changed',
        payload: { from: current.status, to: status },
      });
      return row;
    });
    res.json({ drive });
  });

  router.post('/:id/companies', ...adminOfDrive, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = newCompany.parse(req.body);
    const company = await changeDrive(id, currentUser(req).id, 'company.created', (client) =>
      one<{ id: string }>(
        client,
        `INSERT INTO companies (drive_id, name, priority_weight) VALUES ($1, $2, $3)
         RETURNING id, name, priority_weight AS "priorityWeight"`,
        [id, body.name, body.priorityWeight],
      ),
    );
    res.status(201).json({ company });
  });

  router.get('/:id/companies', requireDriveAccess, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query<{ id: string; name: string; priorityWeight: number }>(
      'SELECT id, name, priority_weight AS "priorityWeight" FROM companies WHERE drive_id = $1 ORDER BY name',
      [id],
    );
    // Only admins see how companies are ranked against each other.
    const isAdmin = currentUser(req).role === 'admin';
    res.json({ companies: isAdmin ? rows : rows.map((row) => ({ id: row.id, name: row.name })) });
  });

  router.post('/:id/rooms', ...adminOfDrive, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = newRoom.parse(req.body);
    const room = await changeDrive(id, currentUser(req).id, 'room.created', (client) =>
      one<{ id: string }>(
        client,
        'INSERT INTO rooms (drive_id, name, capacity) VALUES ($1, $2, $3) RETURNING id, name, capacity',
        [id, body.name, body.capacity],
      ),
    );
    res.status(201).json({ room });
  });

  router.get('/:id/rooms', requireRole('admin', 'company', 'panelist'), requireDriveAccess, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query('SELECT id, name, capacity FROM rooms WHERE drive_id = $1 ORDER BY name', [id]);
    res.json({ rooms: rows });
  });

  return router;
}
