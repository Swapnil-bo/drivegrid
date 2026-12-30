import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.ts';
import { NotFoundError } from '../../http/errors.ts';
import { currentUser, requireCompanyOwnership, requireRole } from '../../middleware/auth.ts';
import { changeDrive, one } from '../drives/changeDrive.ts';

const name = z.string().trim().min(1).max(120);
const newRound = z.object({ seq: z.int().min(1).max(20), name, durationMin: z.int().min(5).max(480) });
const newPanel = z
  .object({
    name,
    availableFrom: z.iso.datetime({ offset: true }),
    availableTo: z.iso.datetime({ offset: true }),
  })
  .refine((panel) => Date.parse(panel.availableTo) > Date.parse(panel.availableFrom), {
    message: 'availableTo must be after availableFrom',
    path: ['availableTo'],
  });
const idParam = z.object({ id: z.uuid() });

async function driveOf(companyId: string): Promise<string> {
  const { rows } = await pool.query<{ driveId: string }>(
    'SELECT drive_id AS "driveId" FROM companies WHERE id = $1',
    [companyId],
  );
  if (!rows[0]) throw new NotFoundError('No such company.');
  return rows[0].driveId;
}

export function companyRouter(): Router {
  const router = Router();
  const managesCompany = [requireRole('admin', 'company'), requireCompanyOwnership];

  router.post('/:id/rounds', ...managesCompany, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = newRound.parse(req.body);
    const round = await changeDrive(await driveOf(id), currentUser(req).id, 'round.created', (client) =>
      one<{ id: string }>(
        client,
        `INSERT INTO rounds (company_id, seq, name, duration_min) VALUES ($1, $2, $3, $4)
         RETURNING id, company_id AS "companyId", seq, name, duration_min AS "durationMin"`,
        [id, body.seq, body.name, body.durationMin],
      ),
    );
    res.status(201).json({ round });
  });

  router.post('/:id/panels', ...managesCompany, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = newPanel.parse(req.body);
    const panel = await changeDrive(await driveOf(id), currentUser(req).id, 'panel.created', (client) =>
      one<{ id: string }>(
        client,
        `INSERT INTO panels (company_id, name, available_from, available_to) VALUES ($1, $2, $3, $4)
         RETURNING id, company_id AS "companyId", name,
                   available_from AS "availableFrom", available_to AS "availableTo"`,
        [id, body.name, body.availableFrom, body.availableTo],
      ),
    );
    res.status(201).json({ panel });
  });

  return router;
}
