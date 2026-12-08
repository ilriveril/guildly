'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Permissions,
  hasChannelPermission,
  hasPermission,
  type CalendarEventOccurrenceDTO,
} from '@guildly/shared';
import { api } from '@/lib/api';
import { buildSelfViewer } from '@/lib/channel-access';
import { useGuildStore } from '@/stores/guild-store';
import { CalendarEventModal } from './calendar-event-modal';
import { CalendarEventDrawer } from './calendar-event-drawer';

type CalendarViewMode = 'month' | 'week' | 'agenda';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const HOURS = Array.from({ length: 24 }, (_, i) => i);

function formatYmdLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfWeek(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() - copy.getDay());
  return copy;
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + days);
  return copy;
}

function formatHourLabel(hour: number): string {
  if (hour === 0) return '12 AM';
  if (hour < 12) return `${hour} AM`;
  if (hour === 12) return '12 PM';
  return `${hour - 12} PM`;
}

function formatShortTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function eventOverlapsLocalDay(ev: CalendarEventOccurrenceDTO, dayYmd: string): boolean {
  if (ev.allDay) {
    const start = ev.startDate || ev.occurrenceDate;
    const end = ev.endDate || start;
    return dayYmd >= start && dayYmd <= end;
  }
  const [y, m, d] = dayYmd.split('-').map(Number);
  const dayStart = new Date(y || 1970, (m || 1) - 1, d || 1, 0, 0, 0, 0).getTime();
  const dayEnd = new Date(y || 1970, (m || 1) - 1, d || 1, 23, 59, 59, 999).getTime();
  const s = new Date(ev.startAt).getTime();
  const e = new Date(ev.endAt).getTime();
  return e >= dayStart && s <= dayEnd;
}

export function CalendarWorkspace({ channelId }: { channelId: string }) {
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const channels = useGuildStore((s) => s.channels);
  const revision = useGuildStore((s) => s.calendarRevisions[channelId] ?? 0);

  const channel = useMemo(
    () => channels.find((c) => c.id === channelId) ?? null,
    [channels, channelId],
  );
  const viewer = useMemo(() => buildSelfViewer(self, members, roles), [self, members, roles]);

  const canManageAny = useMemo(() => {
    if (!channel || !self) return false;
    return (
      hasPermission(permissions, Permissions.ADMINISTRATOR) ||
      hasPermission(permissions, Permissions.MANAGE_CHANNELS) ||
      channel.managerUserIds.includes(self.id)
    );
  }, [channel, self, permissions]);

  const canCreateEvents = useMemo(() => {
    if (!channel) return false;
    return (
      canManageAny ||
      hasChannelPermission(permissions, channel, Permissions.MANAGE_CALENDAR, viewer)
    );
  }, [channel, canManageAny, permissions, viewer]);

  const canEditEvent = useCallback(
    (ev: CalendarEventOccurrenceDTO) => {
      if (canManageAny) return true;
      return Boolean(self && ev.creatorId === self.id && canCreateEvents);
    },
    [canManageAny, self, canCreateEvents],
  );

  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [cursorDate, setCursorDate] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyMyRsvps, setOnlyMyRsvps] = useState(false);

  const [events, setEvents] = useState<CalendarEventOccurrenceDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEventOccurrenceDTO | null>(null);
  const [prefillDate, setPrefillDate] = useState<string | null>(null);
  const [prefillHour, setPrefillHour] = useState<number | null>(null);

  const weekScrollRef = useRef<HTMLDivElement | null>(null);
  const todayYmd = formatYmdLocal(new Date());

  const localTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return 'Local';
    }
  }, []);

  // Compute the visible range for API fetching
  const { fetchFrom, fetchTo, monthDays, weekDays, headerTitle } = useMemo(() => {
    if (viewMode === 'month') {
      const firstOfMonth = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), 1);
      const gridStart = startOfWeek(firstOfMonth);
      const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
      const from = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() - 1);
      const last = days[days.length - 1]!;
      const to = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 2);
      const title = firstOfMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      return {
        fetchFrom: from.toISOString(),
        fetchTo: to.toISOString(),
        monthDays: days,
        weekDays: [] as Date[],
        headerTitle: title,
      };
    }

    if (viewMode === 'week') {
      const ws = startOfWeek(cursorDate);
      const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
      const from = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() - 1);
      const to = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + 8);
      const endDay = days[6]!;
      const sameMonth = ws.getMonth() === endDay.getMonth();
      const title = sameMonth
        ? `${ws.toLocaleDateString(undefined, { month: 'long' })} ${ws.getDate()}–${endDay.getDate()}, ${ws.getFullYear()}`
        : `${ws.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${endDay.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
      return {
        fetchFrom: from.toISOString(),
        fetchTo: to.toISOString(),
        monthDays: [] as Date[],
        weekDays: days,
        headerTitle: title,
      };
    }

    // Agenda: 60-day window starting from cursorDate
    const start = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), cursorDate.getDate());
    const end = addDays(start, 60);
    const title = `${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    return {
      fetchFrom: new Date(start.getTime() - 86_400_000).toISOString(),
      fetchTo: new Date(end.getTime() + 86_400_000).toISOString(),
      monthDays: [] as Date[],
      weekDays: [] as Date[],
      headerTitle: title,
    };
  }, [viewMode, cursorDate]);

  const loadEvents = useCallback(async () => {
    setFetchError(null);
    try {
      const qs = new URLSearchParams({ from: fetchFrom, to: fetchTo });
      const res = await api.get<{ events: CalendarEventOccurrenceDTO[] }>(
        `/api/channels/${channelId}/calendar/events?${qs.toString()}`,
      );
      setEvents(res.events);
    } catch {
      setFetchError('Failed to load calendar events');
    } finally {
      setLoading(false);
    }
  }, [channelId, fetchFrom, fetchTo]);

  useEffect(() => {
    setLoading(true);
    void loadEvents();
  }, [loadEvents, revision]);

  // Auto-scroll Week view to 8:00 AM on first render of week view
  useEffect(() => {
    if (viewMode === 'week' && weekScrollRef.current) {
      weekScrollRef.current.scrollTop = 8 * 56 - 24;
    }
  }, [viewMode]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (onlyMyRsvps && self) {
        const mine = ev.rsvps.find((r) => r.userId === self.id);
        if (!mine || (mine.status !== 'GOING' && mine.status !== 'MAYBE')) return false;
      }
      if (q) {
        const hay = `${ev.title} ${ev.description ?? ''} ${ev.locationText ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, onlyMyRsvps, searchQuery, self]);

  const selectedEvent = useMemo(
    () => (selectedEventId ? events.find((e) => e.id === selectedEventId) ?? null : null),
    [events, selectedEventId],
  );

  function navigate(dir: -1 | 1) {
    setCursorDate((prev) => {
      if (viewMode === 'month') {
        return new Date(prev.getFullYear(), prev.getMonth() + dir, 1);
      }
      if (viewMode === 'week') {
        return addDays(prev, dir * 7);
      }
      return addDays(prev, dir * 30);
    });
  }

  function goToday() {
    const now = new Date();
    setCursorDate(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  function openCreateModal(dateYmd?: string, hour?: number) {
    if (!canCreateEvents) return;
    setEditingEvent(null);
    setPrefillDate(dateYmd ?? todayYmd);
    setPrefillHour(hour ?? null);
    setModalOpen(true);
  }

  function openEditModal(ev: CalendarEventOccurrenceDTO) {
    setEditingEvent(ev);
    setPrefillDate(null);
    setPrefillHour(null);
    setModalOpen(true);
  }

  // Group events by local date for Agenda view
  const agendaGroups = useMemo(() => {
    if (viewMode !== 'agenda') return [];
    const map = new Map<string, CalendarEventOccurrenceDTO[]>();
    for (const ev of filteredEvents) {
      const key = ev.allDay
        ? ev.startDate || ev.occurrenceDate
        : formatYmdLocal(new Date(ev.startAt));
      const list = map.get(key) ?? [];
      list.push(ev);
      map.set(key, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [viewMode, filteredEvents]);

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0c0f16] text-white overflow-hidden">
      {/* Calendar Toolbar */}
      <div className="px-4 py-3 border-b border-[#1f2536] bg-[#10141e]/90 flex flex-wrap items-center justify-between gap-3 shrink-0">
        {/* Left: Navigation & Range Title */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={goToday}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[#252d40] bg-[#141926] hover:bg-[#1c2335] text-slate-200 transition cursor-pointer"
          >
            Today
          </button>
          <div className="flex items-center rounded-lg border border-[#252d40] bg-[#141926] overflow-hidden">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="px-2.5 py-1.5 text-xs text-[#8b95a7] hover:text-white hover:bg-white/5 transition cursor-pointer"
              aria-label="Previous"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={() => navigate(1)}
              className="px-2.5 py-1.5 text-xs text-[#8b95a7] hover:text-white hover:bg-white/5 transition cursor-pointer border-l border-[#252d40]"
              aria-label="Next"
            >
              ›
            </button>
          </div>
          <h2 className="text-sm sm:text-base font-semibold text-white ml-1">{headerTitle}</h2>
          <span
            className="hidden lg:inline-flex items-center rounded-md border border-[#232a3b] bg-[#0b0d12] px-2 py-0.5 text-[10px] text-[#8b95a7]"
            title="Events are displayed in your local browser timezone"
          >
            🌐 {localTz}
          </span>
        </div>

        {/* Right: Search, My RSVPs, View Switcher, New Event */}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search events..."
            className="w-36 sm:w-44 rounded-lg border border-[#252d40] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white placeholder-[#566074] focus:border-indigo-500 focus:outline-none"
          />

          <button
            type="button"
            onClick={() => setOnlyMyRsvps((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
              onlyMyRsvps
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                : 'bg-[#141926] border-[#252d40] text-[#8b95a7] hover:text-white'
            }`}
          >
            {onlyMyRsvps ? '✓ My RSVPs' : 'My RSVPs'}
          </button>

          <div className="inline-flex rounded-lg border border-[#252d40] bg-[#0b0d12] p-0.5">
            {(['month', 'week', 'agenda'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize transition cursor-pointer ${
                  viewMode === mode
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-[#8b95a7] hover:text-white'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          {canCreateEvents && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer shadow-md shadow-indigo-500/20"
            >
              + New Event
            </button>
          )}
        </div>
      </div>

      {fetchError && (
        <div className="px-4 py-2 bg-rose-500/10 border-b border-rose-500/30 text-xs text-rose-300 flex items-center justify-between">
          <span>{fetchError}</span>
          <button
            type="button"
            onClick={() => void loadEvents()}
            className="underline hover:text-white cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main View Area */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">
        {loading && events.length === 0 && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0c0f16]/70">
            <div className="text-xs text-[#8b95a7]">Loading calendar...</div>
          </div>
        )}

        {/* MONTH VIEW */}
        {viewMode === 'month' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="grid grid-cols-7 border-b border-[#1f2536] bg-[#10141e]/60 shrink-0">
              {WEEKDAYS.map((day) => (
                <div
                  key={day}
                  className="px-2 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#6e778c] text-center"
                >
                  {day}
                </div>
              ))}
            </div>

            <div className="flex-1 min-h-0 grid grid-cols-7 grid-rows-6 overflow-y-auto">
              {monthDays.map((day) => {
                const ymd = formatYmdLocal(day);
                const isCurrentMonth = day.getMonth() === cursorDate.getMonth();
                const isToday = ymd === todayYmd;
                const dayEvents = filteredEvents.filter((ev) => eventOverlapsLocalDay(ev, ymd));
                const visibleEvents = dayEvents.slice(0, 3);
                const overflowCount = dayEvents.length - visibleEvents.length;

                return (
                  <div
                    key={ymd}
                    onClick={() => openCreateModal(ymd)}
                    className={`min-h-[104px] border-b border-r border-[#1a2030] p-1.5 flex flex-col gap-1 transition ${
                      canCreateEvents ? 'cursor-pointer hover:bg-[#141926]/60' : ''
                    } ${isCurrentMonth ? 'bg-[#0c0f16]' : 'bg-[#090b10]/80 text-[#525b70]'}`}
                  >
                    <div className="flex items-center justify-between px-1">
                      <span
                        className={`text-[11px] font-semibold h-5 min-w-5 px-1 rounded-full inline-flex items-center justify-center ${
                          isToday
                            ? 'bg-indigo-600 text-white'
                            : isCurrentMonth
                              ? 'text-slate-300'
                              : 'text-[#525b70]'
                        }`}
                      >
                        {day.getDate()}
                      </span>
                      {dayEvents.length > 0 && (
                        <span className="text-[10px] text-[#525b70]">{dayEvents.length}</span>
                      )}
                    </div>

                    <div className="space-y-1 overflow-hidden">
                      {visibleEvents.map((ev) => {
                        const myRsvp = self ? ev.rsvps.find((r) => r.userId === self.id) : null;
                        return (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedEventId(ev.id);
                            }}
                            className="w-full text-left rounded-md px-1.5 py-0.5 text-[11px] font-medium truncate flex items-center gap-1 transition hover:brightness-110 cursor-pointer"
                            style={{
                              backgroundColor: `${ev.color}24`,
                              borderLeft: `3px solid ${ev.color}`,
                              color: '#eef2ff',
                            }}
                            title={`${ev.title}${ev.allDay ? ' (All day)' : ` (${formatShortTime(ev.startAt)})`}`}
                          >
                            {myRsvp?.status === 'GOING' && (
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" />
                            )}
                            {myRsvp?.status === 'MAYBE' && (
                              <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" />
                            )}
                            {!ev.allDay && (
                              <span className="text-[10px] text-slate-300/80 shrink-0">
                                {formatShortTime(ev.startAt)}
                              </span>
                            )}
                            <span className="truncate">{ev.title}</span>
                          </button>
                        );
                      })}
                      {overflowCount > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCursorDate(day);
                            setViewMode('agenda');
                          }}
                          className="w-full text-left px-1.5 text-[10px] font-medium text-indigo-400 hover:text-indigo-300 cursor-pointer"
                        >
                          +{overflowCount} more
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* WEEK VIEW */}
        {viewMode === 'week' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* Day headers + All-day strip */}
            <div className="grid grid-cols-[56px_repeat(7,1fr)] border-b border-[#1f2536] bg-[#10141e]/70 shrink-0">
              <div className="border-r border-[#1a2030] p-2 text-[10px] text-[#6e778c] flex items-end justify-center">
                All day
              </div>
              {weekDays.map((day) => {
                const ymd = formatYmdLocal(day);
                const isToday = ymd === todayYmd;
                const allDayEvents = filteredEvents.filter(
                  (ev) => ev.allDay && eventOverlapsLocalDay(ev, ymd),
                );
                return (
                  <div key={ymd} className="border-r border-[#1a2030] p-1.5 space-y-1 min-w-0">
                    <div className="flex items-center justify-center gap-1.5">
                      <span className="text-[11px] text-[#8b95a7]">{WEEKDAYS[day.getDay()]}</span>
                      <span
                        className={`text-xs font-semibold h-6 w-6 rounded-full inline-flex items-center justify-center ${
                          isToday ? 'bg-indigo-600 text-white' : 'text-slate-200'
                        }`}
                      >
                        {day.getDate()}
                      </span>
                    </div>
                    {allDayEvents.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setSelectedEventId(ev.id)}
                        className="w-full text-left rounded px-1.5 py-0.5 text-[10px] font-medium truncate cursor-pointer hover:brightness-110"
                        style={{
                          backgroundColor: `${ev.color}30`,
                          borderLeft: `3px solid ${ev.color}`,
                          color: '#eef2ff',
                        }}
                      >
                        {ev.title}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>

            {/* Hourly grid */}
            <div ref={weekScrollRef} className="flex-1 min-h-0 overflow-y-auto">
              <div className="grid grid-cols-[56px_repeat(7,1fr)] relative">
                {/* Hour labels column */}
                <div className="border-r border-[#1a2030] bg-[#0e1118]">
                  {HOURS.map((hr) => (
                    <div
                      key={hr}
                      className="h-14 pr-2 pt-1 text-right text-[10px] text-[#6e778c] border-b border-[#161b28]"
                    >
                      {formatHourLabel(hr)}
                    </div>
                  ))}
                </div>

                {/* 7 day columns */}
                {weekDays.map((day) => {
                  const ymd = formatYmdLocal(day);
                  const dayStartMs = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, 0).getTime();
                  const dayEndMs = dayStartMs + 86_400_000;
                  const timedEvents = filteredEvents.filter(
                    (ev) => !ev.allDay && eventOverlapsLocalDay(ev, ymd),
                  );

                  return (
                    <div key={ymd} className="relative border-r border-[#1a2030]">
                      {HOURS.map((hr) => (
                        <div
                          key={hr}
                          onClick={() => openCreateModal(ymd, hr)}
                          className={`h-14 border-b border-[#161b28] ${
                            canCreateEvents ? 'cursor-pointer hover:bg-indigo-500/5' : ''
                          }`}
                        />
                      ))}

                      {/* Positioned timed events */}
                      {timedEvents.map((ev) => {
                        const sMs = Math.max(dayStartMs, new Date(ev.startAt).getTime());
                        const eMs = Math.min(dayEndMs, new Date(ev.endAt).getTime());
                        const startMin = (sMs - dayStartMs) / 60_000;
                        const durMin = Math.max(25, (eMs - sMs) / 60_000);
                        const topPx = (startMin / 60) * 56;
                        const heightPx = Math.max(22, (durMin / 60) * 56);

                        return (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedEventId(ev.id);
                            }}
                            className="absolute left-1 right-1 rounded-md px-1.5 py-1 text-left overflow-hidden shadow-sm hover:brightness-110 transition cursor-pointer z-10"
                            style={{
                              top: `${topPx}px`,
                              height: `${heightPx}px`,
                              backgroundColor: `${ev.color}36`,
                              borderLeft: `3px solid ${ev.color}`,
                              color: '#eef2ff',
                            }}
                          >
                            <div className="text-[11px] font-semibold truncate leading-tight">
                              {ev.title}
                            </div>
                            {heightPx >= 36 && (
                              <div className="text-[10px] text-slate-300/85 truncate">
                                {formatShortTime(ev.startAt)} – {formatShortTime(ev.endAt)}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* AGENDA VIEW */}
        {viewMode === 'agenda' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">
            <div className="max-w-3xl mx-auto space-y-5">
              {agendaGroups.length === 0 ? (
                <div className="rounded-2xl border border-[#1f2536] bg-[#10141e] p-10 text-center space-y-2">
                  <div className="text-2xl">📅</div>
                  <h3 className="text-sm font-semibold text-white">No upcoming events</h3>
                  <p className="text-xs text-[#8b95a7]">
                    {onlyMyRsvps
                      ? 'You have not RSVP’d Going or Maybe to any events in this window.'
                      : 'No events scheduled in this 60-day window.'}
                  </p>
                  {canCreateEvents && !onlyMyRsvps && (
                    <button
                      type="button"
                      onClick={() => openCreateModal()}
                      className="mt-2 inline-flex items-center px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
                    >
                      + Schedule First Event
                    </button>
                  )}
                </div>
              ) : (
                agendaGroups.map(([dayYmd, dayEvents]) => {
                  const [y, m, d] = dayYmd.split('-').map(Number);
                  const dateObj = new Date(y || 1970, (m || 1) - 1, d || 1);
                  const isToday = dayYmd === todayYmd;

                  return (
                    <div key={dayYmd} className="space-y-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-xs font-semibold uppercase tracking-wider ${
                            isToday ? 'text-indigo-400' : 'text-[#8b95a7]'
                          }`}
                        >
                          {isToday ? 'Today · ' : ''}
                          {dateObj.toLocaleDateString(undefined, {
                            weekday: 'long',
                            month: 'short',
                            day: 'numeric',
                          })}
                        </span>
                        <div className="flex-1 h-px bg-[#1f2536]" />
                      </div>

                      <div className="space-y-2">
                        {dayEvents.map((ev) => {
                          const myRsvp = self ? ev.rsvps.find((r) => r.userId === self.id) : null;
                          const goingCount = ev.rsvps.filter((r) => r.status === 'GOING').length;
                          const linkedCh = ev.linkedChannelId
                            ? channels.find((c) => c.id === ev.linkedChannelId)
                            : null;

                          return (
                            <button
                              key={ev.id}
                              type="button"
                              onClick={() => setSelectedEventId(ev.id)}
                              className="w-full text-left rounded-xl border border-[#232a3b] bg-[#111520] hover:bg-[#161c2b] p-3.5 flex items-center justify-between gap-4 transition cursor-pointer"
                              style={{ borderLeft: `4px solid ${ev.color}` }}
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-semibold text-white truncate">
                                    {ev.title}
                                  </span>
                                  {ev.isRecurring && (
                                    <span className="text-[10px] text-indigo-300 bg-indigo-500/15 px-1.5 py-0.5 rounded">
                                      ↻ Recurring
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-3 text-xs text-[#8b95a7] flex-wrap">
                                  <span>
                                    {ev.allDay
                                      ? 'All day'
                                      : `${formatShortTime(ev.startAt)} – ${formatShortTime(ev.endAt)}`}
                                  </span>
                                  {linkedCh && (
                                    <span className="text-emerald-400">
                                      {linkedCh.type === 'VOICE_STAGE' ? '🔊 ' : '# '}
                                      {linkedCh.name}
                                    </span>
                                  )}
                                  {!linkedCh && ev.locationText && (
                                    <span className="truncate max-w-[200px]">📍 {ev.locationText}</span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {ev.rsvpEnabled ? (
                                  <>
                                    <span className="text-[11px] text-[#8b95a7]">
                                      {goingCount}
                                      {ev.maxAttendees != null ? `/${ev.maxAttendees}` : ''} going
                                    </span>
                                    {myRsvp && (
                                      <span
                                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                          myRsvp.status === 'GOING'
                                            ? 'bg-emerald-500/20 text-emerald-300'
                                            : myRsvp.status === 'MAYBE'
                                              ? 'bg-amber-500/20 text-amber-300'
                                              : 'bg-rose-500/20 text-rose-300'
                                        }`}
                                      >
                                        {myRsvp.status === 'GOING'
                                          ? 'Going'
                                          : myRsvp.status === 'MAYBE'
                                            ? 'Maybe'
                                            : 'Declined'}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-500/15 text-slate-300">
                                    Note
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      <CalendarEventModal
        open={modalOpen}
        channelId={channelId}
        editingEvent={editingEvent}
        initialDate={prefillDate}
        initialHour={prefillHour}
        onClose={() => setModalOpen(false)}
        onSaved={() => void loadEvents()}
      />

      {/* Event Detail Slide-over Drawer */}
      <CalendarEventDrawer
        event={selectedEvent}
        canEdit={selectedEvent ? canEditEvent(selectedEvent) : false}
        onClose={() => setSelectedEventId(null)}
        onEdit={(ev) => openEditModal(ev)}
        onChanged={() => void loadEvents()}
      />
    </div>
  );
}
