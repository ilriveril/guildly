'use client';

import { useState, useId, useMemo, type FormEvent } from 'react';
import type { ChannelDTO, MessageDTO, PublicUser } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

export function PurgeMessagesPanel({
  channel,
  onPurged,
  onCancel,
  initialUser = null,
  channelMessages = [],
}: {
  channel: ChannelDTO;
  onPurged?: () => void;
  onCancel?: () => void;
  initialUser?: PublicUser | null;
  channelMessages?: MessageDTO[];
}) {
  return (
    <PurgeMessagesForm
      key={`${channel.id}:${initialUser?.id ?? ''}`}
      channel={channel}
      onDone={onPurged}
      onCancel={onCancel}
      initialUser={initialUser}
      channelMessages={channelMessages}
      embedded
    />
  );
}

export function PurgeMessagesModal({
  open,
  channel,
  onClose,
  initialUser = null,
  channelMessages = [],
}: {
  open: boolean;
  channel: ChannelDTO | null;
  onClose: () => void;
  initialUser?: PublicUser | null;
  channelMessages?: MessageDTO[];
}) {
  if (!open || !channel) return null;

  return (
    <PurgeMessagesForm
      key={`${channel.id}:${initialUser?.id ?? ''}`}
      channel={channel}
      onDone={onClose}
      onCancel={onClose}
      initialUser={initialUser}
      channelMessages={channelMessages}
      embedded={false}
    />
  );
}

function PurgeMessagesForm({
  channel,
  onDone,
  onCancel,
  initialUser = null,
  channelMessages = [],
  embedded = false,
}: {
  channel: ChannelDTO;
  onDone?: () => void;
  onCancel?: () => void;
  initialUser?: PublicUser | null;
  channelMessages?: MessageDTO[];
  embedded?: boolean;
}) {
  const membersMap = useGuildStore((s) => s.members);

  const [mode, setMode] = useState<'all' | 'user'>(initialUser ? 'user' : 'all');
  const [selectedUserId, setSelectedUserId] = useState<string>(initialUser?.id ?? '');
  const [count, setCount] = useState<number>(initialUser ? 25 : 10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [purgedNotice, setPurgedNotice] = useState<string | null>(null);

  const countInputId = useId();

  // Aggregate candidate authors: current guild members + recent authors in this channel (including deleted bots)
  const candidateUsers = useMemo(() => {
    const map = new Map<string, { id: string; name: string; username: string; isBot: boolean }>();

    // Add all current guild members
    for (const m of Object.values(membersMap)) {
      map.set(m.userId, {
        id: m.userId,
        name: m.nickname ?? m.user.displayName,
        username: m.user.username,
        isBot: m.user.isBot,
      });
    }

    // Add any authors from the current message stream (captures deleted bots/users)
    for (const msg of channelMessages) {
      if (!map.has(msg.author.id)) {
        map.set(msg.author.id, {
          id: msg.author.id,
          name: msg.author.displayName,
          username: msg.author.username.split('#deleted#')[0],
          isBot: msg.author.isBot,
        });
      }
    }

    // Include initialUser if provided
    if (initialUser && !map.has(initialUser.id)) {
      map.set(initialUser.id, {
        id: initialUser.id,
        name: initialUser.displayName,
        username: initialUser.username.split('#deleted#')[0],
        isBot: initialUser.isBot,
      });
    }

    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [membersMap, channelMessages, initialUser]);

  const resolvedSelectedUserId =
    mode === 'user' ? selectedUserId || candidateUsers[0]?.id || '' : '';

  const selectedUserObj =
    mode === 'user' ? candidateUsers.find((u) => u.id === resolvedSelectedUserId) : null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPurgedNotice(null);
    setBusy(true);

    try {
      await api.post(`/api/channels/${channel.id}/messages/purge`, {
        count,
        userId: resolvedSelectedUserId || undefined,
      });
      if (embedded) {
        setPurgedNotice(`Purged up to ${count} message${count === 1 ? '' : 's'} from #${channel.name}.`);
      }
      onDone?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to purge messages');
    } finally {
      setBusy(false);
    }
  }

  const PRESETS = [5, 10, 25, 50, 100];

  const formContent = (
    <div className="space-y-4">
      {!embedded && (
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xl">🧹</span>
            <h3 className="text-base font-bold text-white">Purge Messages</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="text-[#8b95a7] hover:text-white text-sm cursor-pointer disabled:opacity-50"
          >
            ✕
          </button>
        </div>
      )}

      <p className="text-xs text-[#8ba1bd]">
        Permanently delete recent messages in bulk from <strong className="text-cyan-300">#{channel.name}</strong>.
      </p>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {purgedNotice && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {purgedNotice}
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-4">
        {/* Purge Target Filter */}
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#8ba1bd] uppercase tracking-wider">
            Filter By Author
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setMode('all')}
              className={`rounded-xl border px-3 py-2 text-xs font-medium text-center transition-colors cursor-pointer ${
                mode === 'all'
                  ? 'border-cyan-400 bg-cyan-950/40 text-cyan-200'
                  : 'border-[#232a3b] bg-[#0b0f17] text-[#8ba1bd] hover:text-white hover:border-cyan-500/30'
              }`}
            >
              All Messages
            </button>
            <button
              type="button"
              onClick={() => setMode('user')}
              className={`rounded-xl border px-3 py-2 text-xs font-medium text-center transition-colors cursor-pointer ${
                mode === 'user'
                  ? 'border-cyan-400 bg-cyan-950/40 text-cyan-200'
                  : 'border-[#232a3b] bg-[#0b0f17] text-[#8ba1bd] hover:text-white hover:border-cyan-500/30'
              }`}
            >
              Specific User / Bot
            </button>
          </div>
        </div>

        {/* User selection dropdown when filtered */}
        {mode === 'user' && (
          <div className="space-y-1.5">
            <label htmlFor="purge-user-select" className="text-xs font-semibold text-[#8ba1bd]">
              Select User or Bot
            </label>
            <select
              id="purge-user-select"
              value={resolvedSelectedUserId}
              onChange={(e) => setSelectedUserId(e.target.value)}
              className="w-full rounded-xl border border-[#232a3b] bg-[#0b0f17] px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
            >
              {candidateUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} (@{u.username}){u.isBot ? ' [BOT]' : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Message Count Slider & Presets */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor={countInputId} className="text-xs font-semibold text-[#8ba1bd]">
              Number of Messages to Delete
            </label>
            <span className="font-mono text-sm font-bold text-cyan-300">{count}</span>
          </div>

          <div className="flex items-center gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setCount(p)}
                className={`flex-1 rounded-lg border py-1 text-xs font-mono transition-colors cursor-pointer ${
                  count === p
                    ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200 font-bold'
                    : 'border-[#232a3b] bg-[#0b0f17] text-[#8ba1bd] hover:text-white'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <input
            id={countInputId}
            type="range"
            min={1}
            max={100}
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
            className="w-full accent-cyan-400 cursor-pointer"
          />
        </div>

        {/* Confirmation Callout */}
        <div className="rounded-xl border border-rose-500/25 bg-rose-950/20 p-3 text-xs text-rose-200/90 space-y-1">
          <div className="font-semibold text-rose-200 flex items-center gap-1.5">
            <span>⚠️</span>
            <span>This action cannot be undone</span>
          </div>
          <p className="text-[11px] text-rose-300/80 leading-relaxed">
            Will permanently delete up to the last <strong className="text-white">{count}</strong> messages
            {selectedUserObj ? (
              <>
                {' '}from <strong className="text-white">{selectedUserObj.name}</strong> (@{selectedUserObj.username})
              </>
            ) : null}{' '}
            in <strong className="text-white">#{channel.name}</strong>.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-2 pt-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="rounded-xl border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-4 py-2 text-xs font-medium text-[#e6e9f0] transition-colors cursor-pointer disabled:opacity-50"
            >
              {embedded ? 'Close' : 'Cancel'}
            </button>
          )}
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-rose-900/40 transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
          >
            {busy ? (
              <>
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />
                <span>Purging...</span>
              </>
            ) : (
              <>
                <span>🧹</span>
                <span>Purge {count} Message{count === 1 ? '' : 's'}</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );

  if (embedded) return formContent;

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClose={() => !busy && onCancel?.()}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-cyan-500/25 bg-[#0f141f] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {formContent}
      </div>
    </ModalBackdrop>
  );
}
