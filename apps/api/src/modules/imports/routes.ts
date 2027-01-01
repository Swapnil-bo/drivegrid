import { IMPORT_MODES } from '@drivegrid/shared';
import express, { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { HttpError } from '../../http/errors.ts';
import { currentUser, requireDriveOwnership, requireRole } from '../../middleware/auth.ts';
import { importShortlist } from './importShortlist.ts';

const LIMIT_BYTES = 5 * 1024 * 1024;
const idParam = z.object({ id: z.uuid() });
const query = z.object({ mode: z.enum(IMPORT_MODES).default('partial') });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMIT_BYTES, files: 1, fields: 0 },
}).single('file');

const rawCsv = express.text({ type: 'text/csv', limit: LIMIT_BYTES });

/** Reads the CSV from a "file" upload or a text/csv body. Runs only after the caller is authorised. */
async function readCsv(req: Request, res: Response): Promise<string> {
  const multipart = Boolean(req.is('multipart/form-data'));
  if (!multipart && !req.is('text/csv')) {
    throw new HttpError(415, 'UNSUPPORTED_TYPE', 'Send multipart/form-data or text/csv.');
  }
  await new Promise<void>((resolve, reject) => {
    const parser = multipart ? upload : rawCsv;
    parser(req, res, (err?: unknown) => {
      if (!err) resolve();
      else if (err instanceof multer.MulterError) {
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        reject(new HttpError(status, 'BAD_UPLOAD', `${err.message}. Send one file, in the "file" field.`));
      } else reject(err);
    });
  });
  if (!multipart) return typeof req.body === 'string' ? req.body : '';
  if (!req.file) throw new HttpError(400, 'BAD_UPLOAD', 'Attach the CSV in the "file" field.');
  return req.file.buffer.toString('utf8');
}

/** Mounted at /drives, behind requireAuth. */
export function driveImportRouter(): Router {
  const router = Router();

  router.post('/:id/import', requireRole('admin'), requireDriveOwnership, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { mode } = query.parse(req.query);
    const result = await importShortlist(id, currentUser(req).id, await readCsv(req, res), mode);
    res.status(mode === 'strict' && result.errors.length > 0 ? 422 : 200).json(result);
  });

  return router;
}
