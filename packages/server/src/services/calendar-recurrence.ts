import type {
  CalendarEvent,
  CalendarEventException,
  CalendarEventRsvp,
} from '@prisma/client';
import type {
  CalendarEventOccurrenceDTO,
  CalendarRecurrenceFrequency,
  CalendarRsvpDTO,
} from '@guildly/shared';

export type CalendarEventWithRelations = CalendarEvent & {
  exceptions: CalendarEventException[];
  rsvps: CalendarEventRsvp[];
};

const MAX_OCCURRENCES_PER_SERIES = 500;

/** Validates an IANA timezone string, falling back to 'UTC' if invalid. */
export function normalizeTimezone(tz: string | null | undefined): string {
  if (!tz || typeof tz !== 'string') return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return tz;
  } catch {
    return 'UTC';
  }
}

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Extracts calendar date and wall-clock time components of a UTC Date in a given IANA timezone. */
export function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const tz = normalizeTimezone(timeZone);
  const parts = getPartsFormatter(tz).formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
  }
  return { year, month, day, hour, minute, second };
}

export function formatDateOnly(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateOnly(dateStr: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  return { year: y || 1970, month: m || 1, day: d || 1 };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysToDateOnly(dateStr: string, deltaDays: number): string {
  const { year, month, day } = parseDateOnly(dateStr);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatDateOnly(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function diffDateOnlyDays(startDate: string, endDate: string): number {
  const a = parseDateOnly(startDate);
  const b = parseDateOnly(endDate);
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Converts a local wall-clock date/time in `timeZone` to a UTC Date,
 * preserving the intended wall-clock time across DST transitions.
 */
export function zonedWallTimeToUtc(parts: ZonedParts, timeZone: string): Date {
  const tz = normalizeTimezone(timeZone);
  const targetUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  // First guess: treat wall time as UTC, then adjust by the timezone's offset at that instant.
  let guess = new Date(targetUtcMs);
  for (let i = 0; i < 2; i++) {
    const actual = getZonedParts(guess, tz);
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const diffMs = targetUtcMs - actualAsUtcMs;
    if (diffMs === 0) break;
    guess = new Date(guess.getTime() + diffMs);
  }
  return guess;
}

/** Computes the occurrence date (YYYY-MM-DD in event timezone) for a base event. */
export function getBaseOccurrenceDate(event: Pick<CalendarEvent, 'allDay' | 'startDate' | 'startAt' | 'timezone'>): string {
  if (event.allDay && event.startDate) {
    return event.startDate;
  }
  const p = getZonedParts(event.startAt, event.timezone);
  return formatDateOnly(p.year, p.month, p.day);
}

function advanceDateOnly(
  anchor: { year: number; month: number; day: number },
  freq: CalendarRecurrenceFrequency,
  stepIndex: number,
): { year: number; month: number; day: number } {
  if (stepIndex === 0 || freq === 'NONE') return anchor;
  switch (freq) {
    case 'DAILY': {
      const dt = new Date(Date.UTC(anchor.year, anchor.month - 1, anchor.day + stepIndex));
      return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
    }
    case 'WEEKLY': {
      const dt = new Date(Date.UTC(anchor.year, anchor.month - 1, anchor.day + stepIndex * 7));
      return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
    }
    case 'BIWEEKLY': {
      const dt = new Date(Date.UTC(anchor.year, anchor.month - 1, anchor.day + stepIndex * 14));
      return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
    }
    case 'MONTHLY': {
      const totalMonths = anchor.year * 12 + (anchor.month - 1) + stepIndex;
      const year = Math.floor(totalMonths / 12);
      const month = (totalMonths % 12) + 1;
      const maxDay = daysInMonth(year, month);
      return { year, month, day: Math.min(anchor.day, maxDay) };
    }
    case 'YEARLY': {
      const year = anchor.year + stepIndex;
      const month = anchor.month;
      const maxDay = daysInMonth(year, month);
      return { year, month, day: Math.min(anchor.day, maxDay) };
    }
  }
}

function serializeRsvps(rsvps: CalendarEventRsvp[]): CalendarRsvpDTO[] {
  return rsvps.map((r) => ({
    userId: r.userId,
    status: r.status,
    remindersMuted: r.remindersMuted,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/**
 * Expands a single CalendarEvent (with its exceptions and RSVPs) into concrete occurrences
 * that overlap the `[rangeStart, rangeEnd]` UTC window.
 */
export function expandCalendarEventOccurrences(
  event: CalendarEventWithRelations,
  rangeStart: Date,
  rangeEnd: Date,
): CalendarEventOccurrenceDTO[] {
  const tz = normalizeTimezone(event.timezone);
  const exceptionsByDate = new Map<string, CalendarEventException>();
  for (const ex of event.exceptions) {
    exceptionsByDate.set(ex.occurrenceDate, ex);
  }

  const rsvpsByDate = new Map<string, CalendarEventRsvp[]>();
  for (const rsvp of event.rsvps) {
    const list = rsvpsByDate.get(rsvp.occurrenceDate) ?? [];
    list.push(rsvp);
    rsvpsByDate.set(rsvp.occurrenceDate, list);
  }

  const baseOccDate = getBaseOccurrenceDate(event);
  const anchor = parseDateOnly(baseOccDate);
  const startParts = getZonedParts(event.startAt, tz);
  const durationMs = Math.max(0, event.endAt.getTime() - event.startAt.getTime());
  const allDaySpanDays =
    event.allDay && event.startDate && event.endDate
      ? Math.max(0, diffDateOnlyDays(event.startDate, event.endDate))
      : 0;

  const isRecurring = event.recurrenceFreq !== 'NONE';
  const maxSteps = isRecurring
    ? Math.min(event.recurrenceCount ?? MAX_OCCURRENCES_PER_SERIES, MAX_OCCURRENCES_PER_SERIES)
    : 1;

  // Pad range bounds by 24h for timezone edge cases when checking termination
  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  const hardStopMs = rangeEndMs + 48 * 3_600_000;

  const results: CalendarEventOccurrenceDTO[] = [];

  // Fast-forward stepIndex for long-running daily/weekly series that started far in the past
  let startStep = 0;
  if (isRecurring && !event.recurrenceCount) {
    const anchorMs = event.startAt.getTime();
    const diffMs = rangeStartMs - durationMs - 48 * 3_600_000 - anchorMs;
    if (diffMs > 0) {
      if (event.recurrenceFreq === 'DAILY') {
        startStep = Math.max(0, Math.floor(diffMs / 86_400_000) - 2);
      } else if (event.recurrenceFreq === 'WEEKLY') {
        startStep = Math.max(0, Math.floor(diffMs / (7 * 86_400_000)) - 2);
      } else if (event.recurrenceFreq === 'BIWEEKLY') {
        startStep = Math.max(0, Math.floor(diffMs / (14 * 86_400_000)) - 2);
      }
    }
  }

  let produced = 0;
  for (let step = startStep; step < startStep + MAX_OCCURRENCES_PER_SERIES; step++) {
    if (event.recurrenceCount != null && step >= event.recurrenceCount) break;
    if (!isRecurring && step > 0) break;
    if (produced >= maxSteps) break;

    const occYmd = advanceDateOnly(anchor, event.recurrenceFreq, step);
    const occurrenceDate = formatDateOnly(occYmd.year, occYmd.month, occYmd.day);

    if (event.recurrenceUntil && occurrenceDate > event.recurrenceUntil) {
      break;
    }

    let occStartAt: Date;
    let occEndAt: Date;
    let occStartDate: string | null = null;
    let occEndDate: string | null = null;

    if (event.allDay) {
      occStartDate = occurrenceDate;
      occEndDate = addDaysToDateOnly(occurrenceDate, allDaySpanDays);
      occStartAt = new Date(`${occStartDate}T00:00:00.000Z`);
      occEndAt = new Date(`${occEndDate}T23:59:59.999Z`);
    } else {
      occStartAt = zonedWallTimeToUtc(
        {
          year: occYmd.year,
          month: occYmd.month,
          day: occYmd.day,
          hour: startParts.hour,
          minute: startParts.minute,
          second: startParts.second,
        },
        tz,
      );
      occEndAt = new Date(occStartAt.getTime() + durationMs);
    }

    const ex = exceptionsByDate.get(occurrenceDate);
    if (ex?.isCancelled) {
      if (occStartAt.getTime() > hardStopMs) break;
      continue;
    }

    const finalRsvpEnabled = ex?.rsvpEnabled ?? event.rsvpEnabled;
    const finalAllDay = ex?.allDay ?? event.allDay;
    const finalStartAt = ex?.startAt ?? occStartAt;
    const finalEndAt = ex?.endAt ?? occEndAt;
    const finalStartDate = finalAllDay ? (ex?.startDate ?? occStartDate ?? occurrenceDate) : null;
    const finalEndDate = finalAllDay ? (ex?.endDate ?? occEndDate ?? finalStartDate) : null;

    // Stop expanding if the nominal occurrence is well past the query window
    if (occStartAt.getTime() > hardStopMs && finalStartAt.getTime() > hardStopMs) {
      break;
    }

    const overlaps =
      finalEndAt.getTime() >= rangeStartMs && finalStartAt.getTime() <= rangeEndMs;

    if (overlaps) {
      produced++;
      results.push({
        id: `${event.id}:${occurrenceDate}`,
        eventId: event.id,
        channelId: event.channelId,
        creatorId: event.creatorId,
        occurrenceDate,
        title: ex?.title ?? event.title,
        description: ex?.hasDescriptionOverride ? (ex.description ?? null) : event.description,
        startAt: finalStartAt.toISOString(),
        endAt: finalEndAt.toISOString(),
        allDay: finalAllDay,
        startDate: finalStartDate,
        endDate: finalEndDate,
        timezone: tz,
        color: ex?.color ?? event.color,
        locationText: ex?.hasLocationOverride ? (ex.locationText ?? null) : event.locationText,
        linkedChannelId: ex?.hasLinkedChannelOverride
          ? (ex.linkedChannelId ?? null)
          : event.linkedChannelId,
        rsvpEnabled: finalRsvpEnabled,
        maxAttendees: finalRsvpEnabled
          ? ex?.hasMaxAttendeesOverride
            ? (ex.maxAttendees ?? null)
            : event.maxAttendees
          : null,
        recurrenceFreq: event.recurrenceFreq,
        recurrenceUntil: event.recurrenceUntil,
        recurrenceCount: event.recurrenceCount,
        isRecurring,
        isException: Boolean(ex),
        reminderMinutes: ex?.hasReminderOverride ? ex.reminderMinutes : event.reminderMinutes,
        rsvps: finalRsvpEnabled ? serializeRsvps(rsvpsByDate.get(occurrenceDate) ?? []) : [],
        createdAt: event.createdAt.toISOString(),
        updatedAt: (ex?.updatedAt ?? event.updatedAt).toISOString(),
      });
    }
  }

  return results;
}
