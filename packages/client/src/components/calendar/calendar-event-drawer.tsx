'use client';

import { useState } from 'react';
import {
  safeHttpUrl,
  type CalendarEventOccurrenceDTO,
  type CalendarRsvpStatus,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { voiceController } from '@/lib/webrtc-manager';
import { MarkdownContent } from '@/components/chat/markdown';

const RECURRENCE_BADGE: Record<string, string> = {
  DAILY: 'Repeats daily',
  WEEKLY: 'Repeats weekly',
  BIWEEKLY: 'Repeats every 2 weeks',
  MONTHLY: 'Repeats monthly',
  YEARLY: 'Repeats yearly',
};

function formatDateRange(ev: CalendarEventOccurrenceDTO): string {
  if (ev.allDay) {
    const start = ev.startDate || ev.occurrenceDate;
    const end = ev.endDate || start;
    const fmt = (dStr: string) => {
      const [y, m, d] = dStr.split('-').map(Number);
      return new Date(y || 1970, (m || 1) - 1, d || 1).toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    };
    return start === end ? `${fmt(start)} · All day` : `${fmt(start)} – ${fmt(end)} · All day`;
  }

  const s = new Date(ev.startAt);
  const e = new Date(ev.endAt);
  const sameDay =
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate();

  const dateFmt: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  };
  const timeFmt: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
  };

  if (sameDay) {
    return `${s.toLocaleDateString(undefined, dateFmt)} · ${s.toLocaleTimeString(undefined, timeFmt)} – ${e.toLocaleTimeString(undefined, timeFmt)}`;
  }
  return `${s.toLocaleDateString(undefined, dateFmt)} ${s.toLocaleTimeString(undefined, timeFmt)} – ${e.toLocaleDateString(undefined, dateFmt)} ${e.toLocaleTimeString(undefined, timeFmt)}`;
}

export interface CalendarEventDrawerProps {
  event: CalendarEventOccurrenceDTO | null;
  canEdit: boolean;
  onClose: () => void;
  onEdit: (event: CalendarEventOccurrenceDTO) => void;
  onChanged: () => void;
}

export function CalendarEventDrawer({
  event,
  canEdit,
  onClose,
  onEdit,
  onChanged,
}: CalendarEventDrawerProps) {
  const self = useGuildStore((s) => s.self);
  const members = useGuildStore((s) => s.members);
  const channels = useGuildStore((s) => s.channels);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);

  const [rsvpBusy, setRsvpBusy] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!event) return null;

  const myRsvp = self ? event.rsvps.find((r) => r.userId === self.id) ?? null : null;
  const goingRsvps = event.rsvps.filter((r) => r.status === 'GOING');
  const maybeRsvps = event.rsvps.filter((r) => r.status === 'MAYBE');
  const declinedRsvps = event.rsvps.filter((r) => r.status === 'DECLINED');

  const isAtCapacity =
    event.maxAttendees != null &&
    goingRsvps.length >= event.maxAttendees &&
    myRsvp?.status !== 'GOING';

  const linkedChannel = event.linkedChannelId
    ? channels.find((c) => c.id === event.linkedChannelId) ?? null
    : null;
  const creator = members[event.creatorId];
  const creatorName = creator?.nickname || creator?.user.displayName || 'Unknown member';
  const safeLocationUrl = event.locationText ? safeHttpUrl(event.locationText) : null;

  const localTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return 'Local';
    }
  })();

  async function handleRsvp(status: CalendarRsvpStatus) {
    if (!event) return;
    setRsvpBusy(true);
    setError(null);
    try {
      if (myRsvp?.status === status) {
        await api.del(
          `/api/channels/${event.channelId}/calendar/events/${event.eventId}/rsvp?occurrenceDate=${encodeURIComponent(event.occurrenceDate)}`,
        );
      } else {
        await api.put(`/api/channels/${event.channelId}/calendar/events/${event.eventId}/rsvp`, {
          occurrenceDate: event.occurrenceDate,
          status,
        });
      }
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update RSVP');
    } finally {
      setRsvpBusy(false);
    }
  }

  async function handleToggleMute() {
    if (!event || !myRsvp) return;
    setRsvpBusy(true);
    setError(null);
    try {
      await api.patch(
        `/api/channels/${event.channelId}/calendar/events/${event.eventId}/rsvp/mute`,
        {
          occurrenceDate: event.occurrenceDate,
          remindersMuted: !myRsvp.remindersMuted,
        },
      );
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update reminder preference');
    } finally {
      setRsvpBusy(false);
    }
  }

  async function handleDelete(scope: 'single' | 'series') {
    if (!event) return;
    setDeleteBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        scope,
        ...(scope === 'single' ? { occurrenceDate: event.occurrenceDate } : {}),
      });
      await api.del(
        `/api/channels/${event.channelId}/calendar/events/${event.eventId}?${qs.toString()}`,
      );
      setDeleteConfirm(false);
      onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete event');
    } finally {
      setDeleteBusy(false);
    }
  }

  function handleJumpToLinkedChannel() {
    if (!linkedChannel) return;
    setActiveChannel(linkedChannel.id);
    if (linkedChannel.type === 'VOICE_STAGE') {
      void voiceController.joinRoom(linkedChannel.id);
    }
    onClose();
  }

  function renderAttendeeChips(rsvps: CalendarEventOccurrenceDTO['rsvps'], emptyLabel: string) {
    if (rsvps.length === 0) {
      return <p className="text-[11px] text-[#566074] italic">{emptyLabel}</p>;
    }
    return (
      <div className="flex flex-wrap gap-1.5">
        {rsvps.map((r) => {
          const m = members[r.userId];
          const label = m?.nickname || m?.user.displayName || 'Member';
          return (
            <span
              key={r.userId}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1 text-[11px] text-slate-200"
            >
              {m?.user.avatarUrl ? (
                <img
                  src={m.user.avatarUrl}
                  alt=""
                  className="h-4 w-4 rounded-full object-cover"
                />
              ) : (
                <span className="h-4 w-4 rounded-full bg-indigo-500/25 text-indigo-300 flex items-center justify-center text-[9px] font-bold">
                  {label.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="max-w-[130px] truncate">{label}</span>
            </span>
          );
        })}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-[1px]" onClick={onClose}>
      <aside
        className="w-full max-w-md h-full bg-[#11141c] border-l border-[#232a3b] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top color bar */}
        <div className="h-1.5 w-full shrink-0" style={{ backgroundColor: event.color }} />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[#232a3b] shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {event.isRecurring && (
                <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                  ↻ {RECURRENCE_BADGE[event.recurrenceFreq] || 'Recurring'}
                </span>
              )}
              {!event.rsvpEnabled && (
                <span className="inline-flex items-center rounded-md bg-slate-500/15 border border-slate-500/30 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                  Informational
                </span>
              )}
              {event.isException && (
                <span className="inline-flex items-center rounded-md bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                  Edited occurrence
                </span>
              )}
            </div>
            <h2 className="text-base font-semibold text-white mt-1 break-words">{event.title}</h2>
            <p className="text-[11px] text-[#8b95a7] mt-0.5">
              Organized by <span className="text-slate-300">{creatorName}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#8b95a7] hover:text-white text-sm cursor-pointer p-1"
            aria-label="Close event details"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Date/Time & Timezone */}
          <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12]/70 p-3.5 space-y-2">
            <div className="text-xs font-medium text-white">{formatDateRange(event)}</div>
            {!event.allDay && (
              <div className="text-[11px] text-[#8b95a7]">
                Displayed in your local time ({localTz})
                {event.timezone && event.timezone !== localTz && (
                  <span className="text-[#6e778c]"> · Event TZ: {event.timezone}</span>
                )}
              </div>
            )}
            {event.rsvpEnabled && event.reminderMinutes.length > 0 && !event.allDay && (
              <div className="text-[11px] text-emerald-400/90 flex items-center gap-1.5">
                <span>🔔</span>
                <span>
                  Reminders:{' '}
                  {event.reminderMinutes
                    .map((m) => (m >= 1440 ? '1 day' : m >= 60 ? `${m / 60} hr` : `${m} min`))
                    .join(', ')}{' '}
                  before
                </span>
              </div>
            )}
          </div>

          {/* Location / Linked Channel */}
          {(linkedChannel || event.locationText) && (
            <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12]/70 p-3.5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6e778c]">
                Location
              </div>
              {linkedChannel ? (
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs text-white font-medium truncate">
                    {linkedChannel.type === 'VOICE_STAGE' ? '🔊 ' : '# '}
                    {linkedChannel.name}
                  </div>
                  <button
                    type="button"
                    onClick={handleJumpToLinkedChannel}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition cursor-pointer shrink-0"
                  >
                    {linkedChannel.type === 'VOICE_STAGE' ? 'Join Voice' : 'Open Channel'}
                  </button>
                </div>
              ) : safeLocationUrl ? (
                <a
                  href={safeLocationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-indigo-400 hover:text-indigo-300 underline break-all"
                >
                  {event.locationText}
                </a>
              ) : (
                <div className="text-xs text-slate-200 break-words">{event.locationText}</div>
              )}
            </div>
          )}

          {/* RSVP Controls */}
          {event.rsvpEnabled && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6e778c]">
                  Your RSVP
                </span>
                {event.maxAttendees != null && (
                  <span
                    className={`text-[11px] font-medium ${
                      isAtCapacity ? 'text-rose-400' : 'text-[#8b95a7]'
                    }`}
                  >
                    {goingRsvps.length} / {event.maxAttendees} spots filled
                  </span>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { status: 'GOING', label: '✓ Going', activeCls: 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' },
                    { status: 'MAYBE', label: '? Maybe', activeCls: 'bg-amber-500/20 border-amber-500/50 text-amber-300' },
                    { status: 'DECLINED', label: '✕ Declined', activeCls: 'bg-rose-500/20 border-rose-500/50 text-rose-300' },
                  ] as const
                ).map((opt) => {
                  const active = myRsvp?.status === opt.status;
                  const disabled = rsvpBusy || (opt.status === 'GOING' && isAtCapacity);
                  return (
                    <button
                      key={opt.status}
                      type="button"
                      disabled={disabled}
                      onClick={() => handleRsvp(opt.status)}
                      title={
                        opt.status === 'GOING' && isAtCapacity
                          ? 'Event is at full capacity'
                          : active
                            ? 'Click to clear RSVP'
                            : undefined
                      }
                      className={`py-2 px-2 rounded-xl text-xs font-semibold border transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        active
                          ? opt.activeCls
                          : 'bg-[#0b0d12] border-[#232a3b] text-[#8b95a7] hover:text-white hover:border-[#344058]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {myRsvp && (myRsvp.status === 'GOING' || myRsvp.status === 'MAYBE') && !event.allDay && (
                <button
                  type="button"
                  disabled={rsvpBusy}
                  onClick={handleToggleMute}
                  className="w-full flex items-center justify-between rounded-lg border border-[#232a3b] bg-[#0b0d12]/60 px-3 py-2 text-xs text-[#8b95a7] hover:text-white transition cursor-pointer"
                >
                  <span>Event reminders</span>
                  <span className={myRsvp.remindersMuted ? 'text-rose-400 font-medium' : 'text-emerald-400 font-medium'}>
                    {myRsvp.remindersMuted ? '🔇 Muted' : '🔔 Active'}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* Description */}
          {event.description && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6e778c]">
                Description
              </div>
              <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12]/60 p-3.5 text-xs text-slate-200 leading-relaxed">
                <MarkdownContent content={event.description} />
              </div>
            </div>
          )}

          {/* Attendee Lists */}
          {event.rsvpEnabled && (
            <div className="space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6e778c]">
                Attendees
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-emerald-400">
                  Going ({goingRsvps.length})
                </div>
                {renderAttendeeChips(goingRsvps, 'No one confirmed yet')}
              </div>

              {maybeRsvps.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-amber-400">
                    Maybe ({maybeRsvps.length})
                  </div>
                  {renderAttendeeChips(maybeRsvps, '')}
                </div>
              )}

              {declinedRsvps.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-rose-400">
                    Declined ({declinedRsvps.length})
                  </div>
                  {renderAttendeeChips(declinedRsvps, '')}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        {canEdit && (
          <div className="px-5 py-3.5 border-t border-[#232a3b] bg-[#0e1118] shrink-0 space-y-2">
            {deleteConfirm ? (
              <div className="space-y-2">
                <p className="text-xs text-rose-300 font-medium">
                  {event.isRecurring
                    ? 'Delete just this occurrence or the entire recurring series?'
                    : 'Permanently delete this event?'}
                </p>
                <div className="flex flex-wrap gap-2">
                  {event.isRecurring && (
                    <button
                      type="button"
                      disabled={deleteBusy}
                      onClick={() => handleDelete('single')}
                      className="flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold bg-rose-600/80 hover:bg-rose-500 text-white transition cursor-pointer"
                    >
                      This event
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={deleteBusy}
                    onClick={() => handleDelete('series')}
                    className="flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white transition cursor-pointer"
                  >
                    {event.isRecurring ? 'Entire series' : 'Confirm Delete'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteConfirm(false)}
                    className="py-1.5 px-3 rounded-lg text-xs font-medium text-[#8b95a7] hover:text-white border border-[#232a3b] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onEdit(event)}
                  className="flex-1 py-2 px-3 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
                >
                  Edit Event
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteConfirm(true)}
                  className="py-2 px-3 rounded-lg text-xs font-medium border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 transition cursor-pointer"
                >
                  Delete
                </button>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
