import { z } from 'zod';
import { CLASH_RESOURCES, INTERVIEW_STATUSES } from './enums.ts';

// Half-open [startsAt, endsAt), so back-to-back slots do not overlap.
export const timeSlotSchema = z
  .object({
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
  })
  .refine((slot) => Date.parse(slot.endsAt) > Date.parse(slot.startsAt), {
    message: 'endsAt must be after startsAt',
    path: ['endsAt'],
  });
export type TimeSlot = z.infer<typeof timeSlotSchema>;

export const createInterviewSchema = timeSlotSchema.safeExtend({
  roundId: z.uuid(),
  studentId: z.uuid(),
  panelId: z.uuid(),
  roomId: z.uuid(),
});
export type CreateInterviewInput = z.infer<typeof createInterviewSchema>;

export const updateInterviewSchema = z
  .strictObject({
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    panelId: z.uuid(),
    roomId: z.uuid(),
    status: z.enum(INTERVIEW_STATUSES),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to change' })
  .refine((body) => (body.startsAt === undefined) === (body.endsAt === undefined), {
    message: 'Send startsAt and endsAt together',
    path: ['endsAt'],
  })
  .refine((body) => !body.startsAt || !body.endsAt || Date.parse(body.endsAt) > Date.parse(body.startsAt), {
    message: 'endsAt must be after startsAt',
    path: ['endsAt'],
  });
export type UpdateInterviewInput = z.infer<typeof updateInterviewSchema>;

export const SWAP_MODES = ['time', 'room', 'panel', 'all'] as const;
export const swapInterviewsSchema = z
  .object({
    interviewAId: z.uuid(),
    versionA: z.int().positive(),
    interviewBId: z.uuid(),
    versionB: z.int().positive(),
    swapMode: z.enum(SWAP_MODES),
  })
  .refine((body) => body.interviewAId.toLowerCase() !== body.interviewBId.toLowerCase(), {
    message: 'Choose two different interviews',
    path: ['interviewBId'],
  });
export type SwapInterviewsInput = z.infer<typeof swapInterviewsSchema>;

export const interviewSchema = z.object({
  id: z.uuid(),
  driveId: z.uuid(),
  companyId: z.uuid(),
  roundId: z.uuid(),
  studentId: z.uuid(),
  panelId: z.uuid(),
  roomId: z.uuid(),
  slot: timeSlotSchema,
  status: z.enum(INTERVIEW_STATUSES),
  version: z.int().positive(),
});
export type Interview = z.infer<typeof interviewSchema>;

export const clashResponseSchema = z.object({
  error: z.literal('CLASH'),
  resource: z.enum(CLASH_RESOURCES),
  message: z.string(),
  conflictingInterviewId: z.uuid().optional(),
});
export type ClashResponse = z.infer<typeof clashResponseSchema>;

/** An interview as GET /drives/:id/schedule lists it, with the names a screen needs. */
export const scheduleEntrySchema = interviewSchema.extend({
  companyName: z.string(),
  roundName: z.string(),
  panelName: z.string(),
  roomName: z.string(),
  studentName: z.string(),
});
export type ScheduleEntry = z.infer<typeof scheduleEntrySchema>;

export const IMPORT_MODES = ['partial', 'strict'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export const importRowErrorSchema = z.object({
  /** As a spreadsheet numbers it: the header is row 1. */
  row: z.int().positive(),
  column: z.string(),
  value: z.string(),
  reason: z.string(),
});
export type ImportRowError = z.infer<typeof importRowErrorSchema>;

export const importResultSchema = z.object({
  importedCount: z.int().min(0),
  skippedCount: z.int().min(0),
  errors: z.array(importRowErrorSchema),
});
export type ImportResult = z.infer<typeof importResultSchema>;
