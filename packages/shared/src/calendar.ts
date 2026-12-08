import { z } from 'zod';

export const CALENDAR_RECURRENCE_FREQUENCIES = [
  'NONE',
  'DAILY',
  'WEEKLY',
  'BIWEEKLY',
  'MONTHLY',
  'YEARLY',
] as const;
export type CalendarRecurrenceFrequency = (typeof CALENDAR_RECURRENCE_FREQUENCIES)[number];

export const CALENDAR_RSVP_STATUSES = ['GOING', 'MAYBE', 'DECLINED'] as const;
export type CalendarRsvpStatus = (typeof CALENDAR_RSVP_STATUSES)[number];

export const CALENDAR_REMINDER_OFFSETS = [15, 60, 1440] as const;
export type CalendarReminderOffset = (typeof CALENDAR_REMINDER_OFFSETS)[number];

export const CALENDAR_EVENT_COLORS = [
  { id: 'indigo', label: 'Indigo', hex: '#6366f1' },
  { id: 'emerald', label: 'Emerald', hex: '#10b981' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'rose', label: 'Rose', hex: '#f43f5e' },
  { id: 'cyan', label: 'Cyan', hex: '#06b6d4' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6' },
  { id: 'orange', label: 'Orange', hex: '#f97316' },
  { id: 'slate', label: 'Slate', hex: '#64748b' },
] as const;

export const DEFAULT_CALENDAR_COLOR = '#6366f1';

export interface CalendarRsvpDTO {
  userId: string;
  status: CalendarRsvpStatus;
  remindersMuted: boolean;
  updatedAt: string;
}

export interface CalendarEventOccurrenceDTO {
  /** Composite stable key: `${eventId}:${occurrenceDate}` */
  id: string;
  eventId: string;
  channelId: string;
  creatorId: string;
  /** YYYY-MM-DD identifying this occurrence in the event's timezone */
  occurrenceDate: string;
  title: string;
  description: string | null;
  /** ISO-8601 UTC start timestamp */
  startAt: string;
  /** ISO-8601 UTC end timestamp */
  endAt: string;
  allDay: boolean;
  /** Floating YYYY-MM-DD start date (used for all-day events) */
  startDate: string | null;
  /** Floating YYYY-MM-DD inclusive end date (used for all-day events) */
  endDate: string | null;
  /** Creator's IANA timezone, e.g. 'America/New_York' */
  timezone: string;
  color: string;
  locationText: string | null;
  linkedChannelId: string | null;
  rsvpEnabled: boolean;
  maxAttendees: number | null;
  recurrenceFreq: CalendarRecurrenceFrequency;
  recurrenceUntil: string | null;
  recurrenceCount: number | null;
  isRecurring: boolean;
  isException: boolean;
  reminderMinutes: number[];
  rsvps: CalendarRsvpDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface CalendarReminderPayload {
  channelId: string;
  channelName: string;
  eventId: string;
  occurrenceDate: string;
  title: string;
  startAt: string;
  minutesBefore: number;
  linkedChannelId: string | null;
}

const isoDateOnlyRegex = /^\d{4}-\d{2}-\d{2}$/;
const hexColorRegex = /^#[0-9a-fA-F]{6}$/;

export const calendarDateOnlySchema = z
  .string()
  .regex(isoDateOnlyRegex, 'Expected YYYY-MM-DD date');

export const calendarReminderMinutesSchema = z
  .array(z.number().int().refine((n) => (CALENDAR_REMINDER_OFFSETS as readonly number[]).includes(n), {
    message: 'Reminder offset must be 15, 60, or 1440 minutes',
  }))
  .max(3)
  .transform((arr) => Array.from(new Set(arr)).sort((a, b) => a - b));

export const createCalendarEventSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required').max(140),
    description: z.string().trim().max(4000).nullable().optional(),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
    allDay: z.boolean().default(false),
    startDate: calendarDateOnlySchema.nullable().optional(),
    endDate: calendarDateOnlySchema.nullable().optional(),
    timezone: z.string().trim().min(1).max(64).default('UTC'),
    color: z.string().regex(hexColorRegex, 'Invalid color hex').default(DEFAULT_CALENDAR_COLOR),
    locationText: z.string().trim().max(240).nullable().optional(),
    linkedChannelId: z.string().uuid().nullable().optional(),
    rsvpEnabled: z.boolean().default(true),
    maxAttendees: z.number().int().min(1).max(10000).nullable().optional(),
    recurrenceFreq: z.enum(CALENDAR_RECURRENCE_FREQUENCIES).default('NONE'),
    recurrenceUntil: calendarDateOnlySchema.nullable().optional(),
    recurrenceCount: z.number().int().min(1).max(365).nullable().optional(),
    reminderMinutes: calendarReminderMinutesSchema.default([15]),
  })
  .refine((d) => new Date(d.endAt).getTime() >= new Date(d.startAt).getTime(), {
    message: 'End time must be after or equal to start time',
    path: ['endAt'],
  })
  .refine((d) => !d.allDay || (Boolean(d.startDate) && Boolean(d.endDate) && d.endDate! >= d.startDate!), {
    message: 'All-day events require valid startDate and endDate (endDate >= startDate)',
    path: ['endDate'],
  });
export type CreateCalendarEventInput = z.infer<typeof createCalendarEventSchema>;

export const updateCalendarEventSchema = z
  .object({
    scope: z.enum(['single', 'series']).default('series'),
    occurrenceDate: calendarDateOnlySchema.optional(),
    title: z.string().trim().min(1).max(140).optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    startAt: z.string().datetime({ offset: true }).optional(),
    endAt: z.string().datetime({ offset: true }).optional(),
    allDay: z.boolean().optional(),
    startDate: calendarDateOnlySchema.nullable().optional(),
    endDate: calendarDateOnlySchema.nullable().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    color: z.string().regex(hexColorRegex).optional(),
    locationText: z.string().trim().max(240).nullable().optional(),
    linkedChannelId: z.string().uuid().nullable().optional(),
    rsvpEnabled: z.boolean().optional(),
    maxAttendees: z.number().int().min(1).max(10000).nullable().optional(),
    recurrenceFreq: z.enum(CALENDAR_RECURRENCE_FREQUENCIES).optional(),
    recurrenceUntil: calendarDateOnlySchema.nullable().optional(),
    recurrenceCount: z.number().int().min(1).max(365).nullable().optional(),
    reminderMinutes: calendarReminderMinutesSchema.optional(),
  })
  .refine((d) => d.scope !== 'single' || Boolean(d.occurrenceDate), {
    message: 'occurrenceDate is required when editing a single occurrence',
    path: ['occurrenceDate'],
  });
export type UpdateCalendarEventInput = z.infer<typeof updateCalendarEventSchema>;

export const deleteCalendarEventQuerySchema = z
  .object({
    scope: z.enum(['single', 'series']).default('series'),
    occurrenceDate: calendarDateOnlySchema.optional(),
  })
  .refine((d) => d.scope !== 'single' || Boolean(d.occurrenceDate), {
    message: 'occurrenceDate is required when deleting a single occurrence',
    path: ['occurrenceDate'],
  });

export const upsertCalendarRsvpSchema = z.object({
  occurrenceDate: calendarDateOnlySchema,
  status: z.enum(CALENDAR_RSVP_STATUSES),
  remindersMuted: z.boolean().optional(),
});
export type UpsertCalendarRsvpInput = z.infer<typeof upsertCalendarRsvpSchema>;

export const updateCalendarRsvpMuteSchema = z.object({
  occurrenceDate: calendarDateOnlySchema,
  remindersMuted: z.boolean(),
});
export type UpdateCalendarRsvpMuteInput = z.infer<typeof updateCalendarRsvpMuteSchema>;
