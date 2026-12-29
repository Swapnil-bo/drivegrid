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
});
export type ClashResponse = z.infer<typeof clashResponseSchema>;
