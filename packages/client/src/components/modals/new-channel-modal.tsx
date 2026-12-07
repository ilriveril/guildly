'use client';

import { useState, type FormEvent } from 'react';
import {
  channelSupportsBotResponses,
  Permissions,
  serializePermissions,
  type ChannelDTO,
  type ChannelPermissionOverwriteDTO,
  type ChannelType,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { requestComposerFocus } from '@/lib/composer-focus';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

export function NewChannelModal({
  open,
  onClose,
  defaultCategoryId,
}: {
  open: boolean;
  onClose: () => void;
  defaultCategoryId?: string;
}) {
  const categories = useGuildStore((s) => s.categories);
  const roles = useGuildStore((s) => s.roles);
  const bots = useGuildStore((s) => s.bots);
  const membersMap = useGuildStore((s) => s.members);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);

  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<{
    defaultId?: string;
    value: string;
  } | null>(null);
  const [type, setType] = useState<ChannelType>('TEXT');
  const [isPrivate, setIsPrivate] = useState(false);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [allowAiAgents, setAllowAiAgents] = useState(true);
  const [botId, setBotId] = useState<string | null>(null);
  const [botRequireMention, setBotRequireMention] = useState(true);
  const [managerUserIds, setManagerUserIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const aiAgentRole = roles.find((r) => r.name === 'AI Agent');
  const humanMembers = Object.values(membersMap).filter(
    (m) => !m.user.isBot && !(aiAgentRole && m.roleIds.includes(aiAgentRole.id)),
  );

  const fallbackCategoryId =
    defaultCategoryId && categories.some((c) => c.id === defaultCategoryId)
      ? defaultCategoryId
      : categories[0]?.id || '';
  const categoryId =
    selectedCategory &&
    selectedCategory.defaultId === defaultCategoryId &&
    categories.some((c) => c.id === selectedCategory.value)
      ? selectedCategory.value
      : fallbackCategoryId;

  if (!open) return null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!categoryId) {
      setError('Please select a category');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const permissionOverwrites: ChannelPermissionOverwriteDTO[] = [];
      if (isReadOnly && type !== 'ANNOUNCEMENT') {
        const defaultRole = roles.find((r) => r.isDefault);
        const modRole = roles.find((r) => r.name === 'Moderator');
        const readOnlyBits =
          type === 'CANVAS_WIDGET'
            ? Permissions.SEND_MESSAGES | Permissions.MANAGE_CANVAS
            : type === 'CALENDAR'
              ? Permissions.MANAGE_CALENDAR
              : Permissions.SEND_MESSAGES;
        if (defaultRole) {
          permissionOverwrites.push({
            targetType: 'ROLE',
            targetId: defaultRole.id,
            allow: '0',
            deny: serializePermissions(readOnlyBits),
          });
        }
        if (modRole) {
          permissionOverwrites.push({
            targetType: 'ROLE',
            targetId: modRole.id,
            allow: serializePermissions(readOnlyBits),
            deny: '0',
          });
        }
      }

      const supportsBots = channelSupportsBotResponses(type);
      const res = await api.post<{ channel: ChannelDTO }>('/api/channels', {
        name,
        topic: topic.trim() || undefined,
        categoryId,
        type,
        isPrivate,
        allowAiAgents,
        ...(supportsBots ? { botId, botRequireMention } : {}),
        managerUserIds: type === 'VOICE_STAGE' && managerUserIds.length > 0 ? managerUserIds : undefined,
        ...(permissionOverwrites.length > 0 ? { permissionOverwrites } : {}),
      });
      setActiveChannel(res.channel.id);
      setName('');
      setTopic('');
      setIsPrivate(false);
      setIsReadOnly(false);
      setAllowAiAgents(true);
      setBotId(null);
      setBotRequireMention(true);
      setManagerUserIds([]);
      onClose();
      if (res.channel.type !== 'VOICE_STAGE' && res.channel.type !== 'CALENDAR') {
        requestComposerFocus();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create channel');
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
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-semibold text-white">Create Channel</h3>
          <button onClick={onClose} className="text-[#8b95a7] hover:text-white text-sm cursor-pointer">
            ✕
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label className="block text-xs text-[#8b95a7] mb-1">Channel Name</label>
            <input
              type="text"
              autoFocus
              required
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
              placeholder="research-feed"
              className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">Category</label>
              <select
                value={categoryId}
                onChange={(e) =>
                  setSelectedCategory({ defaultId: defaultCategoryId, value: e.target.value })
                }
                required
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">Channel Type</label>
              <select
                value={type}
                onChange={(e) => {
                  const nextType = e.target.value as ChannelType;
                  setType(nextType);
                }}
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value="TEXT"># Text Stream</option>
                <option value="VOICE_STAGE">🔊 Voice & Screen Stage</option>
                <option value="CANVAS_WIDGET">◈ Web Canvas / Widget</option>
                <option value="CALENDAR">📅 Shared Calendar</option>
                <option value="ANNOUNCEMENT">📣 Announcement</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs text-[#8b95a7] mb-1">Topic (optional)</label>
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="What happens in this channel?"
              className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {type === 'VOICE_STAGE' && (
            <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                  <span>👑 Designate Stage Host(s)</span>
                </div>
                <span className="text-[10px] text-amber-300/80">Optional</span>
              </div>
              <p className="text-[11px] text-[#8b95a7] leading-relaxed">
                Stage hosts can server-mute participants, disconnect users, and control music & whiteboard for this stage room.
              </p>
              <div className="max-h-32 overflow-y-auto space-y-1 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-2">
                {humanMembers.map((m) => (
                  <label
                    key={m.userId}
                    className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-white hover:bg-[#161a24] cursor-pointer"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <span className="h-5 w-5 rounded-full bg-amber-500/20 text-amber-300 flex items-center justify-center text-[10px] font-bold shrink-0">
                        {m.nickname?.slice(0, 2) ?? m.user.displayName.slice(0, 2)}
                      </span>
                      <span className="truncate">
                        {m.nickname ?? m.user.displayName}{' '}
                        <span className="text-[#6e778c]">@{m.user.username}</span>
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      checked={managerUserIds.includes(m.userId)}
                      onChange={() =>
                        setManagerUserIds((prev) =>
                          prev.includes(m.userId)
                            ? prev.filter((id) => id !== m.userId)
                            : [...prev, m.userId],
                        )
                      }
                      className="h-3.5 w-3.5 accent-amber-500"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs text-[#e6e9f0] cursor-pointer">
            <input
              type="checkbox"
              checked={isPrivate}
              onChange={(e) => {
                const nextPrivate = e.target.checked;
                setIsPrivate(nextPrivate);
                setAllowAiAgents(!nextPrivate);
              }}
              className="rounded border-[#232a3b] bg-[#0b0d12]"
            />
            <span>Private channel (restricted to admins, hosts &amp; selected members)</span>
          </label>

          {type !== 'ANNOUNCEMENT' && (
            <label className="flex items-center gap-2.5 text-xs text-[#e6e9f0] cursor-pointer">
              <input
                type="checkbox"
                checked={isReadOnly}
                onChange={(e) => setIsReadOnly(e.target.checked)}
                className="rounded border-[#232a3b] bg-[#0b0d12] accent-amber-500"
              />
              <span>Read-only channel (only admins &amp; moderators can post)</span>
            </label>
          )}

          <label className="flex items-center gap-2.5 text-xs text-[#e6e9f0] cursor-pointer">
            <input
              type="checkbox"
              checked={allowAiAgents}
              onChange={(e) => setAllowAiAgents(e.target.checked)}
              className="rounded border-[#232a3b] bg-[#0b0d12] accent-purple-500"
            />
            <span>
              {type === 'ANNOUNCEMENT'
                ? 'Allow AI Agents to index this channel for semantic memory'
                : 'Allow AI Agents in this channel'}
            </span>
          </label>

          {allowAiAgents && channelSupportsBotResponses(type) && (
            <div className="rounded-xl border border-purple-500/20 bg-purple-500/5 p-3 space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-purple-200 mb-1">
                  Assigned AI Bot
                </label>
                <select
                  value={botId ?? ''}
                  onChange={(e) => setBotId(e.target.value || null)}
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-purple-500 focus:outline-none"
                >
                  <option value="">
                    {(() => {
                      const def =
                        bots.find((b) => b.isDefault && b.isEnabled) ??
                        bots.find((b) => b.isEnabled);
                      return def
                        ? `Guild Default (${def.displayName} · @${def.username})`
                        : 'Guild Default Bot';
                    })()}
                  </option>
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.displayName} (@{b.username})
                      {!b.isEnabled ? ' — Disabled' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-start gap-2.5 text-xs text-[#e6e9f0] cursor-pointer">
                <input
                  type="checkbox"
                  checked={botRequireMention}
                  onChange={(e) => setBotRequireMention(e.target.checked)}
                  className="mt-0.5 rounded border-[#232a3b] bg-[#0b0d12] accent-purple-500"
                />
                <span>
                  <span className="font-medium">Require @mention</span>
                  <span className="block text-[10px] text-[#8b95a7] mt-0.5">
                    {botRequireMention
                      ? 'Bot only responds when @mentioned or directly replied to.'
                      : 'Bot auto-replies without needing @mention (skips replies & @mentions to other humans).'}
                  </span>
                </span>
              </label>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
          >
            {busy ? 'Creating…' : 'Create Channel'}
          </button>
        </form>
      </div>
    </ModalBackdrop>
  );
}
