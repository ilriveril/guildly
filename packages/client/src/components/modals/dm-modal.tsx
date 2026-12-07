'use client';

import { useState, type FormEvent } from 'react';
import type { ChannelDTO } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { requestComposerFocus } from '@/lib/composer-focus';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

export function DmModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const self = useGuildStore((s) => s.self);
  const membersMap = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const upsertChannel = useGuildStore((s) => s.upsertChannel);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open || !self) return null;

  const aiAgentRole = roles.find((r) => r.name === 'AI Agent');
  const candidates = Object.values(membersMap).filter(
    (m) =>
      m.userId !== self.id &&
      !m.user.isBot &&
      !(aiAgentRole && m.roleIds.includes(aiAgentRole.id)),
  );

  function toggleUser(userId: string) {
    setSelectedIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (selectedIds.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<{ channel: ChannelDTO }>('/api/dms', {
        recipientIds: selectedIds,
        ...(selectedIds.length > 1 && groupName.trim() ? { name: groupName.trim() } : {}),
      });
      upsertChannel(res.channel);
      setActiveChannel(res.channel.id);
      setSelectedIds([]);
      setGroupName('');
      onClose();
      requestComposerFocus();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open direct message');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-semibold text-white">New Direct Message</h3>
          <button onClick={onClose} className="text-[#8b95a7] hover:text-white text-sm cursor-pointer">
            ✕
          </button>
        </div>

        <p className="text-xs text-[#8b95a7] mb-4">
          Select 1 member for a private 1-on-1 DM, or multiple members for a private Group DM.
        </p>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-4">
          <div className="max-h-56 overflow-y-auto space-y-1.5 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-2">
            {candidates.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#6e778c]">
                No other members have joined this guild yet.
              </div>
            ) : (
              candidates.map((m) => {
                const checked = selectedIds.includes(m.userId);
                return (
                  <label
                    key={m.userId}
                    className={`flex items-center justify-between rounded-lg px-3 py-2 cursor-pointer ${
                      checked ? 'bg-indigo-600/20 text-white' : 'hover:bg-[#161a24] text-[#c2c9d6]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="h-7 w-7 rounded-full bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-xs font-semibold text-indigo-200">
                        {(m.nickname ?? m.user.displayName).slice(0, 2).toUpperCase()}
                      </div>
                      <div>
                        <div className="text-xs font-medium">{m.nickname ?? m.user.displayName}</div>
                        <div className="text-[10px] text-[#6e778c]">@{m.user.username}</div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleUser(m.userId)}
                      className="h-4 w-4 accent-indigo-500"
                    />
                  </label>
                );
              })
            )}
          </div>

          {selectedIds.length > 1 && (
            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">Group Name (optional)</label>
              <input
                type="text"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="Core Team"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy || selectedIds.length === 0}
            className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
          >
            {busy
              ? 'Opening…'
              : selectedIds.length > 1
                ? `Start Group DM (${selectedIds.length + 1} members)`
                : 'Open Direct Message'}
          </button>
        </form>
      </div>
    </ModalBackdrop>
  );
}

/** Modal for creating a new Group DM from a 2-person DM or adding members to an existing Group DM. */
export function AddDmMembersModal({
  channel,
  onClose,
}: {
  channel: ChannelDTO | null;
  onClose: () => void;
}) {
  if (!channel) return null;
  return <AddDmMembersModalContent key={channel.id} channel={channel} onClose={onClose} />;
}

function AddDmMembersModalContent({
  channel,
  onClose,
}: {
  channel: ChannelDTO;
  onClose: () => void;
}) {
  const self = useGuildStore((s) => s.self);
  const membersMap = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const upsertChannel = useGuildStore((s) => s.upsertChannel);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);

  const isTwoPersonDm = channel.type === 'DM';
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const [includeHistory, setIncludeHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!self) return null;

  const aiAgentRole = roles.find((r) => r.name === 'AI Agent');
  const candidates = Object.values(membersMap).filter(
    (m) =>
      m.userId !== self.id &&
      !channel.participantIds.includes(m.userId) &&
      !m.user.isBot &&
      !(aiAgentRole && m.roleIds.includes(aiAgentRole.id)),
  );

  function toggleUser(userId: string) {
    setSelectedIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  }

  function handleClose() {
    if (busy) return;
    setSelectedIds([]);
    setGroupName('');
    setIncludeHistory(false);
    setError(null);
    onClose();
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (selectedIds.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      const payload = isTwoPersonDm
        ? {
            recipientIds: selectedIds,
            ...(groupName.trim() ? { name: groupName.trim() } : {}),
          }
        : {
            recipientIds: selectedIds,
            includeHistory,
          };
      const res = await api.post<{ channel: ChannelDTO; createdNewGroup?: boolean }>(
        `/api/dms/${channel.id}/participants`,
        payload,
      );
      upsertChannel(res.channel);
      if (isTwoPersonDm || res.createdNewGroup) {
        setActiveChannel(res.channel.id);
      }
      setSelectedIds([]);
      setGroupName('');
      setIncludeHistory(false);
      onClose();
      requestComposerFocus();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : isTwoPersonDm
            ? 'Could not create Group DM'
            : 'Could not add members',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClose={handleClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-semibold text-white">
            {isTwoPersonDm ? 'Create Group DM' : 'Add People to Group DM'}
          </h3>
          <button
            type="button"
            onClick={handleClose}
            className="text-[#8b95a7] hover:text-white text-sm cursor-pointer"
          >
            ✕
          </button>
        </div>

        <p className="text-xs text-[#8b95a7] mb-4">
          {isTwoPersonDm
            ? 'Select members to start a new Group DM. Your 2-person DM and its message history stay private.'
            : 'Select guild members to add to this Group DM.'}
        </p>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-4">
          <div className="max-h-56 overflow-y-auto space-y-1.5 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-2">
            {candidates.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#6e778c]">
                All eligible guild members are already in this conversation.
              </div>
            ) : (
              candidates.map((m) => {
                const checked = selectedIds.includes(m.userId);
                return (
                  <label
                    key={m.userId}
                    className={`flex items-center justify-between rounded-lg px-3 py-2 cursor-pointer ${
                      checked ? 'bg-indigo-600/20 text-white' : 'hover:bg-[#161a24] text-[#c2c9d6]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="h-7 w-7 rounded-full bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-xs font-semibold text-indigo-200">
                        {(m.nickname ?? m.user.displayName).slice(0, 2).toUpperCase()}
                      </div>
                      <div>
                        <div className="text-xs font-medium">{m.nickname ?? m.user.displayName}</div>
                        <div className="text-[10px] text-[#6e778c]">@{m.user.username}</div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleUser(m.userId)}
                      className="h-4 w-4 accent-indigo-500"
                    />
                  </label>
                );
              })
            )}
          </div>

          {isTwoPersonDm ? (
            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">Group Name (optional)</label>
              <input
                type="text"
                maxLength={64}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="Core Team"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
          ) : (
            <label className="flex items-start gap-2.5 rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3 py-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeHistory}
                onChange={(e) => setIncludeHistory(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-500 shrink-0"
              />
              <div>
                <div className="text-xs font-medium text-white">
                  Allow new members to see message history
                </div>
                <div className="text-[11px] text-[#6e778c]">
                  When unchecked, added members only see messages sent after they join.
                </div>
              </div>
            </label>
          )}

          <button
            type="submit"
            disabled={busy || selectedIds.length === 0}
            className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
          >
            {busy
              ? isTwoPersonDm
                ? 'Creating…'
                : 'Adding…'
              : isTwoPersonDm
                ? `Create Group DM (${channel.participantIds.length + selectedIds.length} members)`
                : 'Add to Group DM'}
          </button>
        </form>
      </div>
    </ModalBackdrop>
  );
}

/** Modal for renaming an existing Group DM conversation. */
export function RenameGroupDmModal({
  channel,
  onClose,
}: {
  channel: ChannelDTO | null;
  onClose: () => void;
}) {
  if (!channel || channel.type !== 'GROUP_DM') return null;
  return <RenameGroupDmModalContent key={channel.id} channel={channel} onClose={onClose} />;
}

function RenameGroupDmModalContent({
  channel,
  onClose,
}: {
  channel: ChannelDTO;
  onClose: () => void;
}) {
  const upsertChannel = useGuildStore((s) => s.upsertChannel);
  const [name, setName] = useState(channel.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function handleClose() {
    if (busy) return;
    onClose();
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Group name is required');
      return;
    }
    if (trimmed === channel.name) {
      onClose();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await api.patch<{ channel: ChannelDTO }>(`/api/dms/${channel.id}`, {
        name: trimmed,
      });
      upsertChannel(res.channel);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not rename Group DM');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClose={handleClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-semibold text-white">Rename Group DM</h3>
          <button
            type="button"
            onClick={handleClose}
            className="text-[#8b95a7] hover:text-white text-sm cursor-pointer"
          >
            ✕
          </button>
        </div>

        <p className="text-xs text-[#8b95a7] mb-4">
          Choose a new name for this Group DM. All members will see the updated name.
        </p>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label className="block text-xs text-[#8b95a7] mb-1">Group Name</label>
            <input
              type="text"
              autoFocus
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Core Team"
              className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleClose}
              className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-3 py-1.5 text-xs text-[#e6e9f0] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              {busy ? 'Saving…' : 'Save Name'}
            </button>
          </div>
        </form>
      </div>
    </ModalBackdrop>
  );
}
