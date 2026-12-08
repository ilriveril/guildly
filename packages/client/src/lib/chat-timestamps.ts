function parseValidDate(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function getLocalDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isSameLocalDay(isoA: string, isoB: string): boolean {
  const a = parseValidDate(isoA);
  const b = parseValidDate(isoB);
  if (!a || !b) return false;
  return getLocalDayKey(a) === getLocalDayKey(b);
}

function getLocalDayDiff(date: Date, now: Date): number {
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((startOfNow.getTime() - startOfDate.getTime()) / (24 * 60 * 60 * 1000));
}

/**
 * Time-only formatter (e.g. "3:34 PM") for compact follow-up messages.
 */
export function formatMessageTime(iso: string): string {
  const date = parseValidDate(iso);
  if (!date) return '';
  try {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

/**
 * Context-aware timestamp for message headers:
 * - Today: "Today at 3:34 PM"
 * - Yesterday: "Yesterday at 3:34 PM"
 * - Same year: "Dec 6, 3:34 PM"
 * - Different year: "Dec 6, 2025, 3:34 PM"
 */
export function formatMessageTimestamp(iso: string, now: Date = new Date()): string {
  const date = parseValidDate(iso);
  if (!date) return '';
  try {
    const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const dayDiff = getLocalDayDiff(date, now);
    if (dayDiff === 0) return `Today at ${time}`;
    if (dayDiff === 1) return `Yesterday at ${time}`;

    const sameYear = date.getFullYear() === now.getFullYear();
    const datePart = date.toLocaleDateString([], {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
    return `${datePart}, ${time}`;
  } catch {
    return '';
  }
}

/**
 * Label for horizontal day divider separators in the chat stream:
 * - Today / Yesterday
 * - Same year: "Sunday, December 6"
 * - Different year: "Saturday, December 6, 2025"
 */
export function formatDayDividerLabel(iso: string, now: Date = new Date()): string {
  const date = parseValidDate(iso);
  if (!date) return '';
  try {
    const dayDiff = getLocalDayDiff(date, now);
    if (dayDiff === 0) return 'Today';
    if (dayDiff === 1) return 'Yesterday';

    const sameYear = date.getFullYear() === now.getFullYear();
    return date.toLocaleDateString([], {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
  } catch {
    return '';
  }
}

/**
 * Exact local date and time for hover tooltips.
 */
export function formatFullTimestamp(iso: string): string {
  const date = parseValidDate(iso);
  if (!date) return '';
  try {
    return date.toLocaleString([], {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Milliseconds until the next local midnight (+500ms buffer).
 */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 500);
  return Math.max(1000, nextMidnight.getTime() - now.getTime());
}
