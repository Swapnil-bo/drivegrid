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
