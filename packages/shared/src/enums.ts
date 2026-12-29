// The database CHECK constraints mirror these lists. Change both together.
export const USER_ROLES = ['admin', 'company', 'panelist', 'student'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const DRIVE_STATUSES = ['draft', 'scheduled', 'live', 'completed', 'cancelled'] as const;
export type DriveStatus = (typeof DRIVE_STATUSES)[number];

export const INTERVIEW_STATUSES = [
  'scheduled', 'checked_in', 'in_progress', 'completed', 'no_show', 'cancelled',
] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];

export const CLASH_RESOURCES = ['student', 'panel', 'room'] as const;
export type ClashResource = (typeof CLASH_RESOURCES)[number];
