'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CALENDAR_EVENT_COLORS,
  CALENDAR_RECURRENCE_FREQUENCIES,
  CALENDAR_REMINDER_OFFSETS,
  DEFAULT_CALENDAR_COLOR,
  type CalendarEventOccurrenceDTO,
  type CalendarRecurrenceFrequency,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';

const RECURRENCE_LABELS: Record<CalendarRecurrenceFrequency, string> = {
  NONE: 'Does not repeat',
  DAILY: 'Daily',
  WEEKLY: 'Weekly',
  BIWEEKLY: 'Every 2 weeks',
  MONTHLY: 'Monthly',
  YEARLY: 'Yearly',
};

const REMINDER_LABELS: Record<number, string> = {
  15: '15 min before',
  60: '1 hour before',
  1440: '1 day before',
};

function toLocalDateInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toLocalTimeInput(d: Date): string {
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${min}`;
}

function localDateAndTimeToIso(dateStr: string, timeStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const local = new Date(y || 1970, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0);
  return local.toISOString();
}

export interface CalendarEventModalProps {
  open: boolean;
  channelId: string;
  editingEvent?: CalendarEventOccurrenceDTO | null;
  initialDate?: string | null; // YYYY-MM-DD
  initialHour?: number | null; // 0-23
  onClose: () => void;
  onSaved: () => void;
}

export function CalendarEventModal({
  open,
  channelId,
  editingEvent = null,
  initialDate = null,
  initialHour = null,
  onClose,
  onSaved,
}: CalendarEventModalProps) {
  const channels = useGuildStore((s) => s.channels);
  const linkableChannels = useMemo(
    () =>
      channels
        .filter((c) => c.type !== 'DM' && c.type !== 'GROUP_DM' && c.id !== channelId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [channels, channelId],
  );

  const browserTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }, []);

  const [editScope, setEditScope] = useState<'single' | 'series'>('single');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('18:00');
  const [endDate, setEndDate] = useState('');
  const [endTime, setEndTime] = useState('19:00');
  const [color, setColor] = useState<string>(DEFAULT_CALENDAR_COLOR);
  const [locationMode, setLocationMode] = useState<'none' | 'text' | 'channel'>('none');
  const [locationText, setLocationText] = useState('');
  const [linkedChannelId, setLinkedChannelId] = useState('');
  const [rsvpEnabled, setRsvpEnabled] = useState(true);
  const [maxAttendees, setMaxAttendees] = useState('');
  const [recurrenceFreq, setRecurrenceFreq] = useState<CalendarRecurrenceFrequency>('NONE');
  const [recurrenceEndMode, setRecurrenceEndMode] = useState<'never' | 'until' | 'count'>('never');
  const [recurrenceUntil, setRecurrenceUntil] = useState('');
  const [recurrenceCount, setRecurrenceCount] = useState('10');
  const [reminderMinutes, setReminderMinutes] = useState<number[]>([15]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (editingEvent) {
      setEditScope(editingEvent.isRecurring ? 'single' : 'series');
      setTitle(editingEvent.title);
      setDescription(editingEvent.description ?? '');
      setAllDay(editingEvent.allDay);
      if (editingEvent.allDay) {
        setStartDate(editingEvent.startDate ?? editingEvent.occurrenceDate);
        setEndDate(editingEvent.endDate ?? editingEvent.startDate ?? editingEvent.occurrenceDate);
        setStartTime('09:00');
        setEndTime('10:00');
      } else {
        const s = new Date(editingEvent.startAt);
        const e = new Date(editingEvent.endAt);
        setStartDate(toLocalDateInput(s));
        setStartTime(toLocalTimeInput(s));
        setEndDate(toLocalDateInput(e));
        setEndTime(toLocalTimeInput(e));
      }
      setColor(editingEvent.color || DEFAULT_CALENDAR_COLOR);
      if (editingEvent.linkedChannelId) {
        setLocationMode('channel');
        setLinkedChannelId(editingEvent.linkedChannelId);
        setLocationText('');
      } else if (editingEvent.locationText) {
        setLocationMode('text');
        setLocationText(editingEvent.locationText);
        setLinkedChannelId('');
      } else {
        setLocationMode('none');
        setLocationText('');
        setLinkedChannelId('');
      }
      setRsvpEnabled(editingEvent.rsvpEnabled);
      setMaxAttendees(editingEvent.maxAttendees != null ? String(editingEvent.maxAttendees) : '');
      setRecurrenceFreq(editingEvent.recurrenceFreq);
      if (editingEvent.recurrenceUntil) {
        setRecurrenceEndMode('until');
        setRecurrenceUntil(editingEvent.recurrenceUntil);
        setRecurrenceCount('10');
      } else if (editingEvent.recurrenceCount != null) {
        setRecurrenceEndMode('count');
        setRecurrenceCount(String(editingEvent.recurrenceCount));
        setRecurrenceUntil('');
      } else {
        setRecurrenceEndMode('never');
        setRecurrenceUntil('');
        setRecurrenceCount('10');
      }
      setReminderMinutes(editingEvent.reminderMinutes ?? [15]);
    } else {
      const now = new Date();
      const dateStr = initialDate || toLocalDateInput(now);
      const startHr = initialHour != null ? initialHour : Math.min(22, now.getHours() + 1);
      const endHr = Math.min(23, startHr + 1);
      setEditScope('series');
      setTitle('');
      setDescription('');
      setAllDay(false);
      setStartDate(dateStr);
      setEndDate(dateStr);
      setStartTime(`${String(startHr).padStart(2, '0')}:00`);
      setEndTime(`${String(endHr).padStart(2, '0')}:${startHr === 23 ? '59' : '00'}`);
      setColor(DEFAULT_CALENDAR_COLOR);
      setLocationMode('none');
      setLocationText('');
      setLinkedChannelId('');
      setRsvpEnabled(true);
      setMaxAttendees('');
      setRecurrenceFreq('NONE');
      setRecurrenceEndMode('never');
      setRecurrenceUntil('');
      setRecurrenceCount('10');
      setReminderMinutes([15]);
    }
  }, [open, editingEvent, initialDate, initialHour]);

  if (!open) return null;

  function toggleReminder(offset: number) {
    setReminderMinutes((prev) =>
      prev.includes(offset) ? prev.filter((x) => x !== offset) : [...prev, offset].sort((a, b) => a - b),
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError('Title is required');
      return;
    }

    const startIso = allDay
      ? `${startDate}T00:00:00.000Z`
      : localDateAndTimeToIso(startDate, startTime);
    const endIso = allDay
      ? `${endDate || startDate}T23:59:59.999Z`
      : localDateAndTimeToIso(endDate || startDate, endTime);

    if (new Date(endIso).getTime() < new Date(startIso).getTime()) {
      setError('End date/time must be after start date/time');
      return;
    }

    const parsedMax = rsvpEnabled && maxAttendees.trim() ? Number(maxAttendees.trim()) : null;
    if (parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax < 1)) {
      setError('Max attendees must be a positive whole number');
      return;
    }

    const parsedCount =
      recurrenceFreq !== 'NONE' && recurrenceEndMode === 'count'
        ? Number(recurrenceCount.trim())
        : null;
    if (parsedCount !== null && (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 365)) {
      setError('Recurrence count must be between 1 and 365');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim() || null,
        startAt: startIso,
        endAt: endIso,
        allDay,
        startDate: allDay ? startDate : null,
        endDate: allDay ? endDate || startDate : null,
        timezone: editingEvent?.timezone || browserTz,
        color,
        locationText: locationMode === 'text' ? locationText.trim() || null : null,
        linkedChannelId: locationMode === 'channel' ? linkedChannelId || null : null,
        rsvpEnabled,
        maxAttendees: rsvpEnabled ? parsedMax : null,
        recurrenceFreq,
        recurrenceUntil:
          recurrenceFreq !== 'NONE' && recurrenceEndMode === 'until'
            ? recurrenceUntil || null
            : null,
        recurrenceCount: parsedCount,
        reminderMinutes: allDay || !rsvpEnabled ? [] : reminderMinutes,
      };

      if (editingEvent) {
        await api.patch(`/api/channels/${channelId}/calendar/events/${editingEvent.eventId}`, {
          ...payload,
          scope: editingEvent.isRecurring ? editScope : 'series',
          ...(editingEvent.isRecurring && editScope === 'single'
            ? { occurrenceDate: editingEvent.occurrenceDate }
            : {}),
        });
      } else {
        await api.post(`/api/channels/${channelId}/calendar/events`, payload);
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save event');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-2xl h-[680px] max-h-[90dvh] flex flex-col rounded-2xl border border-[#232a3b] bg-[#11141c] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#232a3b] shrink-0">
          <div>
            <h3 className="text-base font-semibold text-white">
              {editingEvent ? 'Edit Calendar Event' : 'New Calendar Event'}
            </h3>
            <p className="text-[11px] text-[#8b95a7] mt-0.5">
              Timezone: <span className="text-slate-300 font-medium">{editingEvent?.timezone || browserTz}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#8b95a7] hover:text-white text-sm cursor-pointer px-1.5 py-1"
            aria-label="Close modal"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            {editingEvent?.isRecurring && (
              <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-indigo-200">
                  Apply changes to:
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditScope('single')}
                    className={`px-3 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
                      editScope === 'single'
                        ? 'bg-indigo-500 text-white'
                        : 'bg-[#0b0d12] text-[#8b95a7] hover:text-white border border-[#232a3b]'
                    }`}
                  >
                    This event ({editingEvent.occurrenceDate})
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditScope('series')}
                    className={`px-3 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
                      editScope === 'series'
                        ? 'bg-indigo-500 text-white'
                        : 'bg-[#0b0d12] text-[#8b95a7] hover:text-white border border-[#232a3b]'
                    }`}
                  >
                    All events in series
                  </button>
                </div>
              </div>
            )}

            {/* Title & Color */}
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[#8b95a7]">Event Title</label>
              <input
                type="text"
                autoFocus
                required
                maxLength={140}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Weekly Guild Raid, Community Movie Night, Sprint Planning..."
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-sm text-white placeholder-[#566074] focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex items-center gap-2 pt-1">
                <span className="text-[11px] text-[#8b95a7]">Color:</span>
                {CALENDAR_EVENT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    title={c.label}
                    onClick={() => setColor(c.hex)}
                    className={`h-5 w-5 rounded-full transition cursor-pointer ${
                      color === c.hex ? 'ring-2 ring-white ring-offset-2 ring-offset-[#11141c] scale-110' : 'opacity-75 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
            </div>

            {/* Date & Time */}
            <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12]/70 p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-200">Date & Time</span>
                <label className="flex items-center gap-2 text-xs text-[#8b95a7] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allDay}
                    onChange={(e) => setAllDay(e.target.checked)}
                    className="rounded border-[#232a3b] bg-[#0b0d12] text-indigo-500 focus:ring-indigo-500"
                  />
                  All-day event
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[#8b95a7] mb-1">Start</label>
                  <div className="flex gap-2">
                    <input
                      type="date"
                      required
                      value={startDate}
                      onChange={(e) => {
                        setStartDate(e.target.value);
                        if (!endDate || e.target.value > endDate) {
                          setEndDate(e.target.value);
                        }
                      }}
                      className="flex-1 min-w-0 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                    />
                    {!allDay && (
                      <input
                        type="time"
                        required
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                        className="w-28 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[#8b95a7] mb-1">End</label>
                  <div className="flex gap-2">
                    <input
                      type="date"
                      required
                      min={startDate}
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="flex-1 min-w-0 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                    />
                    {!allDay && (
                      <input
                        type="time"
                        required
                        value={endTime}
                        onChange={(e) => setEndTime(e.target.value)}
                        className="w-28 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Recurrence (hidden when editing a single occurrence) */}
            {(!editingEvent || editScope === 'series') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#8b95a7] mb-1">Recurrence</label>
                  <select
                    value={recurrenceFreq}
                    onChange={(e) => setRecurrenceFreq(e.target.value as CalendarRecurrenceFrequency)}
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                  >
                    {CALENDAR_RECURRENCE_FREQUENCIES.map((freq) => (
                      <option key={freq} value={freq}>
                        {RECURRENCE_LABELS[freq]}
                      </option>
                    ))}
                  </select>
                </div>

                {recurrenceFreq !== 'NONE' && (
                  <div>
                    <label className="block text-xs font-medium text-[#8b95a7] mb-1">Ends</label>
                    <div className="flex gap-2">
                      <select
                        value={recurrenceEndMode}
                        onChange={(e) => setRecurrenceEndMode(e.target.value as 'never' | 'until' | 'count')}
                        className="rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      >
                        <option value="never">Never</option>
                        <option value="until">On date</option>
                        <option value="count">After #</option>
                      </select>
                      {recurrenceEndMode === 'until' && (
                        <input
                          type="date"
                          min={startDate}
                          value={recurrenceUntil}
                          onChange={(e) => setRecurrenceUntil(e.target.value)}
                          className="flex-1 min-w-0 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                        />
                      )}
                      {recurrenceEndMode === 'count' && (
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={recurrenceCount}
                          onChange={(e) => setRecurrenceCount(e.target.value)}
                          className="w-24 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                          placeholder="10"
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* RSVP Toggle & Capacity */}
            <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12]/70 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-slate-200">Allow RSVPs</div>
                  <p className="text-[11px] text-[#8b95a7] mt-0.5">
                    Turn off for holidays, birthdays, deadlines, or informational dates.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none shrink-0">
                  <input
                    type="checkbox"
                    checked={rsvpEnabled}
                    onChange={(e) => setRsvpEnabled(e.target.checked)}
                    className="rounded border-[#232a3b] bg-[#0b0d12] text-indigo-500 focus:ring-indigo-500"
                  />
                  <span>{rsvpEnabled ? 'Enabled' : 'Off'}</span>
                </label>
              </div>
            </div>

            {/* Location & Capacity */}
            <div className={`grid grid-cols-1 ${rsvpEnabled ? 'sm:grid-cols-3' : ''} gap-3`}>
              <div className={`${rsvpEnabled ? 'sm:col-span-2' : ''} space-y-2`}>
                <label className="block text-xs font-medium text-[#8b95a7]">Location</label>
                <div className="flex gap-1.5">
                  {(['none', 'channel', 'text'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setLocationMode(mode)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                        locationMode === mode
                          ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                          : 'bg-[#0b0d12] text-[#8b95a7] border border-[#232a3b] hover:text-white'
                      }`}
                    >
                      {mode === 'none' ? 'None' : mode === 'channel' ? 'Guild Channel' : 'Text / URL'}
                    </button>
                  ))}
                </div>
                {locationMode === 'channel' && (
                  <select
                    value={linkedChannelId}
                    onChange={(e) => setLinkedChannelId(e.target.value)}
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">Select a voice or text channel...</option>
                    {linkableChannels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.type === 'VOICE_STAGE' ? '🔊 ' : '# '}
                        {ch.name}
                      </option>
                    ))}
                  </select>
                )}
                {locationMode === 'text' && (
                  <input
                    type="text"
                    maxLength={240}
                    value={locationText}
                    onChange={(e) => setLocationText(e.target.value)}
                    placeholder="Meeting link, address, or server IP..."
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white placeholder-[#566074] focus:border-indigo-500 focus:outline-none"
                  />
                )}
              </div>

              {rsvpEnabled && (
                <div>
                  <label className="block text-xs font-medium text-[#8b95a7] mb-1">
                    Max Attendees
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={maxAttendees}
                    onChange={(e) => setMaxAttendees(e.target.value)}
                    placeholder="Unlimited"
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white placeholder-[#566074] focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              )}
            </div>

            {/* Reminders */}
            {!allDay && rsvpEnabled && (
              <div>
                <label className="block text-xs font-medium text-[#8b95a7] mb-1.5">
                  Reminders (sent to Going / Maybe RSVPs)
                </label>
                <div className="flex flex-wrap gap-2">
                  {CALENDAR_REMINDER_OFFSETS.map((offset) => {
                    const active = reminderMinutes.includes(offset);
                    return (
                      <button
                        key={offset}
                        type="button"
                        onClick={() => toggleReminder(offset)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer border ${
                          active
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-[#0b0d12] border-[#232a3b] text-[#8b95a7] hover:text-white'
                        }`}
                      >
                        {active ? '✓ ' : ''}
                        {REMINDER_LABELS[offset]}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Description */}
            <div>
              <label className="block text-xs font-medium text-[#8b95a7] mb-1">
                Description (Markdown supported)
              </label>
              <textarea
                rows={4}
                maxLength={4000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add agenda, notes, links, or preparation details..."
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white placeholder-[#566074] focus:border-indigo-500 focus:outline-none resize-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-[#232a3b] bg-[#0e1118] shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-xs font-medium text-[#8b95a7] hover:text-white hover:bg-white/5 transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white transition cursor-pointer shadow-lg shadow-indigo-500/20"
            >
              {busy ? 'Saving...' : editingEvent ? 'Save Changes' : 'Create Event'}
            </button>
          </div>
        </form>
      </div>
    </ModalBackdrop>
  );
}
