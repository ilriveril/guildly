'use client';

import { useState, type FormEvent } from 'react';
import {
  CHANNEL_PERMISSION_DESCRIPTORS,
  channelSupportsBotResponses,
  hasPermission,
  isChannelManager,
  parsePermissions,
  Permissions,
  serializePermissions,
  type ChannelDTO,
  type ChannelOverwritePermissionName,
  type ChannelPermissionOverwriteDTO,
  type ChannelType,
  type MemberDTO,
  type PermissionOverwriteTargetType,
  type PublicUser,
} from '@guildly/shared';
import {
  buildSelfViewer,
  resolveChannelPermissions,
  resolveMemberPermissions,
} from '@/lib/channel-access';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';
import { PurgeMessagesPanel } from './purge-messages-modal';

type EditableChannelType = 'TEXT' | 'CANVAS_WIDGET' | 'VOICE_STAGE' | 'ANNOUNCEMENT' | 'CALENDAR';
export type ChannelOptionsTab = 'overview' | 'access' | 'permissions' | 'purge';
type OverwriteState = 'deny' | 'inherit' | 'allow';

interface OverwriteTargetKey {
  targetType: PermissionOverwriteTargetType;
  targetId: string;
}

interface PermissionGroup {
  id: 'general' | 'text' | 'canvas' | 'calendar' | 'voice';
  label: string;
  keys: readonly ChannelOverwritePermissionName[];
}

const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  {
    id: 'general',
    label: 'General Access',
    keys: ['VIEW_CHANNEL'],
  },
  {
    id: 'text',
    label: 'Text & Chat',
    keys: [
      'SEND_MESSAGES',
      'ATTACH_FILES',
      'INTERACT_WIDGETS',
      'MANAGE_MESSAGES',
      'TRIGGER_AI_BOTS',
    ],
  },
  {
    id: 'canvas',
    label: 'Canvas Workspace',
    keys: ['MANAGE_CANVAS'],
  },
  {
    id: 'calendar',
    label: 'Shared Calendar',
    keys: ['MANAGE_CALENDAR'],
  },
  {
    id: 'voice',
    label: 'Voice & Stage',
    keys: [
      'CONNECT_VOICE',
      'SPEAK_VOICE',
      'STREAM_VIDEO',
      'USE_SOUNDBOARD',
      'MANAGE_VOICE_MUSIC',
    ],
  },
];

const DESCRIPTOR_BY_KEY = new Map(CHANNEL_PERMISSION_DESCRIPTORS.map((d) => [d.key, d]));

function normalizeOverwrites(
  list: readonly ChannelPermissionOverwriteDTO[] | undefined,
): ChannelPermissionOverwriteDTO[] {
  if (!list || list.length === 0) return [];
  const map = new Map<string, ChannelPermissionOverwriteDTO>();
  for (const item of list) {
    const deny = parsePermissions(item.deny);
    const allow = parsePermissions(item.allow) & ~deny;
    if (allow === 0n && deny === 0n) continue;
    const key = `${item.targetType}:${item.targetId}`;
    map.set(key, {
      targetType: item.targetType,
      targetId: item.targetId,
      allow: serializePermissions(allow),
      deny: serializePermissions(deny),
    });
  }
  return Array.from(map.values()).sort((a, b) =>
    `${a.targetType}:${a.targetId}`.localeCompare(`${b.targetType}:${b.targetId}`),
  );
}

function sameOverwrites(
  a: readonly ChannelPermissionOverwriteDTO[] | undefined,
  b: readonly ChannelPermissionOverwriteDTO[] | undefined,
): boolean {
  const na = normalizeOverwrites(a);
  const nb = normalizeOverwrites(b);
  if (na.length !== nb.length) return false;
  return na.every(
    (item, i) =>
      item.targetType === nb[i]!.targetType &&
      item.targetId === nb[i]!.targetId &&
      item.allow === nb[i]!.allow &&
      item.deny === nb[i]!.deny,
  );
}

const EDITABLE_CHANNEL_TYPES: readonly { value: EditableChannelType; label: string }[] = [
  { value: 'TEXT', label: '# Text Stream' },
  { value: 'VOICE_STAGE', label: '🔊 Voice & Screen Stage' },
  { value: 'CANVAS_WIDGET', label: '◈ Web Canvas / Widget' },
  { value: 'CALENDAR', label: '📅 Shared Calendar' },
  { value: 'ANNOUNCEMENT', label: '📣 Announcement' },
];

function isEditableType(type: ChannelType): type is EditableChannelType {
  return EDITABLE_CHANNEL_TYPES.some((t) => t.value === type);
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((item) => setA.has(item));
}

export function ChannelOptionsModal({
  channel,
  open,
  onClose,
  initialTab = 'overview',
  initialPurgeUser = null,
}: {
  channel: ChannelDTO | null;
  open: boolean;
  onClose: () => void;
  initialTab?: ChannelOptionsTab;
  initialPurgeUser?: PublicUser | null;
}) {
  const self = useGuildStore((s) => s.self);
  const channels = useGuildStore((s) => s.channels);
  const categories = useGuildStore((s) => s.categories);
  const roles = useGuildStore((s) => s.roles);
  const bots = useGuildStore((s) => s.bots);
  const membersMap = useGuildStore((s) => s.members);
  const messagesByChannel = useGuildStore((s) => s.messages);
  const permissions = useGuildStore((s) => s.permissions);
  const upsertChannel = useGuildStore((s) => s.upsertChannel);

  const liveChannel = (channel && channels.find((c) => c.id === channel.id)) ?? channel;
  const channelMessages = liveChannel ? (messagesByChannel[liveChannel.id]?.items ?? []) : [];

  const canManageGuildChannels =
    hasPermission(permissions, Permissions.ADMINISTRATOR) ||
    hasPermission(permissions, Permissions.MANAGE_CHANNELS);
  const isChannelMgr = liveChannel ? isChannelManager(liveChannel, self?.id, permissions) : false;
  const canEditChannelSettings = canManageGuildChannels || isChannelMgr;
  const channelPerms = liveChannel
    ? resolveChannelPermissions(permissions, liveChannel, buildSelfViewer(self, membersMap, roles))
    : 0n;
  const canPurgeMessages =
    Boolean(liveChannel && liveChannel.type !== 'DM' && liveChannel.type !== 'GROUP_DM') &&
    (hasPermission(channelPerms, Permissions.MANAGE_MESSAGES) || isChannelMgr);

  const [tab, setTab] = useState<ChannelOptionsTab>(
    initialTab === 'purge' && canPurgeMessages
      ? 'purge'
      : !canEditChannelSettings && canPurgeMessages
        ? 'purge'
        : initialTab === 'purge'
          ? 'overview'
          : initialTab,
  );
  const [name, setName] = useState(liveChannel?.name ?? '');
  const [topic, setTopic] = useState(liveChannel?.topic ?? '');
  const [categoryId, setCategoryId] = useState(
    liveChannel?.categoryId ?? categories[0]?.id ?? '',
  );
  const [type, setType] = useState<EditableChannelType>(
    liveChannel && isEditableType(liveChannel.type) ? liveChannel.type : 'TEXT',
  );

  const [isPrivate, setIsPrivate] = useState(liveChannel?.isPrivate ?? false);
  const [allowAiAgents, setAllowAiAgents] = useState(liveChannel?.allowAiAgents ?? true);
  const [botId, setBotId] = useState<string | null>(liveChannel?.botId ?? null);
  const [botRequireMention, setBotRequireMention] = useState<boolean>(
    liveChannel?.botRequireMention ?? true,
  );
  const [allowedUsers, setAllowedUsers] = useState<string[]>(liveChannel?.participantIds ?? []);
  const [managerUsers, setManagerUsers] = useState<string[]>(liveChannel?.managerUserIds ?? []);
  const [overwrites, setOverwrites] = useState<ChannelPermissionOverwriteDTO[]>(() =>
    normalizeOverwrites(liveChannel?.permissionOverwrites),
  );

  const defaultRole = roles.find((r) => r.isDefault) ?? null;
  const [selectedTarget, setSelectedTarget] = useState<OverwriteTargetKey | null>(() => {
    const firstExisting = liveChannel?.permissionOverwrites?.[0];
    if (firstExisting) {
      return { targetType: firstExisting.targetType, targetId: firstExisting.targetId };
    }
    if (defaultRole) {
      return { targetType: 'ROLE', targetId: defaultRole.id };
    }
    return null;
  });
  const [pinnedTargets, setPinnedTargets] = useState<OverwriteTargetKey[]>([]);
  const [addRoleId, setAddRoleId] = useState('');
  const [addMemberId, setAddMemberId] = useState('');

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open || !liveChannel) return null;

  const aiAgentRole = roles.find((r) => r.name === 'AI Agent');
  const isAiMember = (m: MemberDTO) =>
    m.user.isBot || Boolean(aiAgentRole && m.roleIds.includes(aiAgentRole.id));
  const isAdminMember = (m: MemberDTO) =>
    hasPermission(resolveMemberPermissions(m.roleIds, roles), Permissions.MANAGE_CHANNELS);
  const isFullAdminMember = (m: MemberDTO) =>
    hasPermission(resolveMemberPermissions(m.roleIds, roles), Permissions.ADMINISTRATOR);
  const isAdminRole = (r: { permissions: string }) =>
    hasPermission(parsePermissions(r.permissions), Permissions.ADMINISTRATOR);
  const isStageHostMember = (m: MemberDTO) =>
    Boolean(liveChannel.managerUserIds?.includes(m.userId));

  const allGuildMembers = Object.values(membersMap);
  const selectableHumanMembers = allGuildMembers.filter((m) => !isAiMember(m) && !isAdminMember(m));
  const overwriteHumanMembers = allGuildMembers.filter(
    (m) => !isAiMember(m) && !isFullAdminMember(m) && !isStageHostMember(m),
  );
  const overwriteRoles = roles.filter((r) => r.name !== 'AI Agent' && !isAdminRole(r));
  const stageHostCandidates = allGuildMembers.filter((m) => !isAiMember(m));

  const activeOverwriteMap = new Map<string, ChannelPermissionOverwriteDTO>(
    overwrites.map((o) => [`${o.targetType}:${o.targetId}`, o]),
  );

  // Build ordered list of visible role and member targets in the Permissions tab
  const listedRoleIds = Array.from(
    new Set([
      ...(defaultRole ? [defaultRole.id] : []),
      ...overwrites.filter((o) => o.targetType === 'ROLE').map((o) => o.targetId),
      ...pinnedTargets.filter((t) => t.targetType === 'ROLE').map((t) => t.targetId),
    ]),
  ).filter((id) => overwriteRoles.some((r) => r.id === id));

  const listedMemberIds = Array.from(
    new Set([
      ...overwrites.filter((o) => o.targetType === 'MEMBER').map((o) => o.targetId),
      ...pinnedTargets.filter((t) => t.targetType === 'MEMBER').map((t) => t.targetId),
    ]),
  ).filter((id) => overwriteHumanMembers.some((m) => m.userId === id));

  const addableRoles = overwriteRoles.filter((r) => !listedRoleIds.includes(r.id));
  const addableMembers = overwriteHumanMembers.filter((m) => !listedMemberIds.includes(m.userId));

  const effectiveSelectedTarget: OverwriteTargetKey | null =
    selectedTarget &&
    ((selectedTarget.targetType === 'ROLE' && listedRoleIds.includes(selectedTarget.targetId)) ||
      (selectedTarget.targetType === 'MEMBER' && listedMemberIds.includes(selectedTarget.targetId)))
      ? selectedTarget
      : listedRoleIds[0]
        ? { targetType: 'ROLE', targetId: listedRoleIds[0] }
        : listedMemberIds[0]
          ? { targetType: 'MEMBER', targetId: listedMemberIds[0] }
          : null;

  function getOverwriteFor(target: OverwriteTargetKey | null): { allow: bigint; deny: bigint } {
    if (!target) return { allow: 0n, deny: 0n };
    const found = activeOverwriteMap.get(`${target.targetType}:${target.targetId}`);
    if (!found) return { allow: 0n, deny: 0n };
    return {
      allow: parsePermissions(found.allow),
      deny: parsePermissions(found.deny),
    };
  }

  function setTargetBit(target: OverwriteTargetKey, bit: bigint, state: OverwriteState) {
    setOverwrites((prev) => {
      const key = `${target.targetType}:${target.targetId}`;
      const existing = prev.find((o) => `${o.targetType}:${o.targetId}` === key);
      let allow = existing ? parsePermissions(existing.allow) : 0n;
      let deny = existing ? parsePermissions(existing.deny) : 0n;

      allow &= ~bit;
      deny &= ~bit;
      if (state === 'allow') allow |= bit;
      if (state === 'deny') deny |= bit;

      const others = prev.filter((o) => `${o.targetType}:${o.targetId}` !== key);
      if (allow === 0n && deny === 0n) return others;
      return [
        ...others,
        {
          targetType: target.targetType,
          targetId: target.targetId,
          allow: serializePermissions(allow),
          deny: serializePermissions(deny),
        },
      ];
    });
  }

  function clearTargetOverwrite(target: OverwriteTargetKey) {
    const key = `${target.targetType}:${target.targetId}`;
    setOverwrites((prev) => prev.filter((o) => `${o.targetType}:${o.targetId}` !== key));
    if (!(target.targetType === 'ROLE' && defaultRole && target.targetId === defaultRole.id)) {
      setPinnedTargets((prev) =>
        prev.filter((t) => `${t.targetType}:${t.targetId}` !== key),
      );
    }
  }

  const readOnlyPresetBits =
    type === 'CANVAS_WIDGET'
      ? Permissions.SEND_MESSAGES | Permissions.MANAGE_CANVAS
      : type === 'CALENDAR'
        ? Permissions.MANAGE_CALENDAR
        : Permissions.SEND_MESSAGES;

  const isDefaultRoleReadOnly = (() => {
    if (!defaultRole) return false;
    const ow = getOverwriteFor({ targetType: 'ROLE', targetId: defaultRole.id });
    return (ow.deny & readOnlyPresetBits) === readOnlyPresetBits;
  })();

  function applyReadOnlyPreset() {
    if (!defaultRole) return;
    const modRole = overwriteRoles.find((r) => r.name === 'Moderator');
    const presetBits = [
      Permissions.SEND_MESSAGES,
      Permissions.MANAGE_CANVAS,
      Permissions.MANAGE_CALENDAR,
    ];
    if (isDefaultRoleReadOnly) {
      // Remove the read-only deny bits from Initiate
      for (const bit of presetBits) {
        if ((readOnlyPresetBits & bit) !== 0n) {
          setTargetBit({ targetType: 'ROLE', targetId: defaultRole.id }, bit, 'inherit');
          if (modRole) {
            setTargetBit({ targetType: 'ROLE', targetId: modRole.id }, bit, 'inherit');
          }
        }
      }
      return;
    }
    for (const bit of presetBits) {
      if ((readOnlyPresetBits & bit) !== 0n) {
        setTargetBit({ targetType: 'ROLE', targetId: defaultRole.id }, bit, 'deny');
        if (modRole) {
          setTargetBit({ targetType: 'ROLE', targetId: modRole.id }, bit, 'allow');
        }
      }
    }
    setSelectedTarget({ targetType: 'ROLE', targetId: defaultRole.id });
  }

  const stageMutePresetBits =
    Permissions.SPEAK_VOICE | Permissions.STREAM_VIDEO | Permissions.USE_SOUNDBOARD;

  const isStageAudienceMuted = (() => {
    if (!defaultRole || type !== 'VOICE_STAGE') return false;
    const ow = getOverwriteFor({ targetType: 'ROLE', targetId: defaultRole.id });
    return (ow.deny & stageMutePresetBits) === stageMutePresetBits;
  })();

  function applyStageMutePreset() {
    if (!defaultRole) return;
    const bits = [Permissions.SPEAK_VOICE, Permissions.STREAM_VIDEO, Permissions.USE_SOUNDBOARD];
    const nextState: OverwriteState = isStageAudienceMuted ? 'inherit' : 'deny';
    for (const bit of bits) {
      setTargetBit({ targetType: 'ROLE', targetId: defaultRole.id }, bit, nextState);
    }
    setSelectedTarget({ targetType: 'ROLE', targetId: defaultRole.id });
  }

  function handleAddRoleTarget(roleId: string) {
    if (!roleId) return;
    const key: OverwriteTargetKey = { targetType: 'ROLE', targetId: roleId };
    setPinnedTargets((prev) =>
      prev.some((t) => t.targetType === 'ROLE' && t.targetId === roleId) ? prev : [...prev, key],
    );
    setSelectedTarget(key);
    setAddRoleId('');
  }

  function handleAddMemberTarget(userId: string) {
    if (!userId) return;
    const key: OverwriteTargetKey = { targetType: 'MEMBER', targetId: userId };
    setPinnedTargets((prev) =>
      prev.some((t) => t.targetType === 'MEMBER' && t.targetId === userId) ? prev : [...prev, key],
    );
    setSelectedTarget(key);
    setAddMemberId('');
  }

  function handlePrivateChange(nextPrivate: boolean) {
    setIsPrivate(nextPrivate);
    setAllowAiAgents(!nextPrivate);
  }

  function toggleUser(id: string) {
    setAllowedUsers((prev) =>
      prev.includes(id) ? prev.filter((u) => u !== id) : [...prev, id],
    );
  }

  function toggleManager(id: string) {
    setManagerUsers((prev) =>
      prev.includes(id) ? prev.filter((u) => u !== id) : [...prev, id],
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!liveChannel) return;

    const normalizedName = name.trim().toLowerCase().replace(/\s+/g, '-');
    if (!normalizedName) {
      setTab('overview');
      setError('Channel name cannot be empty.');
      return;
    }

    const normalizedTopic = topic.trim();
    const originalTopic = (liveChannel.topic ?? '').trim();

    const overviewChanged =
      normalizedName !== liveChannel.name ||
      normalizedTopic !== originalTopic ||
      (canManageGuildChannels &&
        ((Boolean(categoryId) && categoryId !== (liveChannel.categoryId ?? '')) ||
          type !== liveChannel.type));

    const normalizedOverwrites = normalizeOverwrites(overwrites);
    const overwritesChanged = !sameOverwrites(
      normalizedOverwrites,
      liveChannel.permissionOverwrites,
    );

    const supportsBots = channelSupportsBotResponses(type);
    const originalBotId = liveChannel.botId ?? null;
    const originalRequireMention = liveChannel.botRequireMention ?? true;
    const botSettingsChanged =
      supportsBots && (botId !== originalBotId || botRequireMention !== originalRequireMention);

    const accessChanged =
      isPrivate !== liveChannel.isPrivate ||
      allowAiAgents !== liveChannel.allowAiAgents ||
      botSettingsChanged ||
      !sameStringSet(allowedUsers, liveChannel.participantIds) ||
      overwritesChanged ||
      (type === 'VOICE_STAGE' &&
        canManageGuildChannels &&
        !sameStringSet(managerUsers, liveChannel.managerUserIds ?? []));

    if (!overviewChanged && !accessChanged) {
      onClose();
      return;
    }

    setError(null);
    setBusy(true);
    try {
      let latestChannel: ChannelDTO = liveChannel;

      if (overviewChanged) {
        const res = await api.patch<{ channel: ChannelDTO }>(`/api/channels/${liveChannel.id}`, {
          name: normalizedName,
          topic: normalizedTopic || null,
          ...(canManageGuildChannels && categoryId ? { categoryId } : {}),
          ...(canManageGuildChannels ? { type } : {}),
        });
        latestChannel = res.channel;
      }

      if (accessChanged) {
        const payload: {
          isPrivate: boolean;
          allowAiAgents: boolean;
          botId?: string | null;
          botRequireMention?: boolean;
          participantIds: string[];
          managerUserIds?: string[];
          permissionOverwrites: ChannelPermissionOverwriteDTO[];
        } = {
          isPrivate,
          allowAiAgents,
          ...(supportsBots ? { botId, botRequireMention } : {}),
          participantIds: allowedUsers,
          permissionOverwrites: normalizedOverwrites,
        };
        if (type === 'VOICE_STAGE' && canManageGuildChannels) {
          payload.managerUserIds = managerUsers;
        }
        const res = await api.put<{ channel: ChannelDTO }>(
          `/api/channels/${liveChannel.id}/access`,
          payload,
        );
        latestChannel = res.channel;
      }

      upsertChannel(latestChannel);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update channel options');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteChannel() {
    if (!liveChannel) return;
    setError(null);
    setBusy(true);
    try {
      await api.del(`/api/channels/${liveChannel.id}`);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete channel');
      setBusy(false);
    }
  }

  const isDefaultGeneral = liveChannel.name === 'general';
  const activeOverwriteCount = normalizeOverwrites(overwrites).length;
  const selectedBits = getOverwriteFor(effectiveSelectedTarget);

  const visiblePermissionGroups = PERMISSION_GROUPS.filter((group) => {
    if (group.id === 'general' || group.id === 'text') return true;
    if (group.id === 'canvas') {
      return (
        type === 'CANVAS_WIDGET' ||
        group.keys.some(
          (k) =>
            (selectedBits.allow & Permissions[k]) !== 0n ||
            (selectedBits.deny & Permissions[k]) !== 0n,
        )
      );
    }
    if (group.id === 'calendar') {
      return (
        type === 'CALENDAR' ||
        group.keys.some(
          (k) =>
            (selectedBits.allow & Permissions[k]) !== 0n ||
            (selectedBits.deny & Permissions[k]) !== 0n,
        )
      );
    }
    if (group.id === 'voice') {
      return (
        type === 'VOICE_STAGE' ||
        group.keys.some(
          (k) =>
            (selectedBits.allow & Permissions[k]) !== 0n ||
            (selectedBits.deny & Permissions[k]) !== 0n,
        )
      );
    }
    return true;
  });

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-2xl h-[680px] max-h-[90dvh] rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 mb-4 shrink-0">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-white truncate">
              Channel Options — #{liveChannel.name}
            </h3>
            <p className="text-[11px] text-[#8b95a7] mt-0.5">
              Edit channel details, visibility, and per-role/member permission overwrites.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close channel options"
            className="text-[#8b95a7] hover:text-white text-sm cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>

        {/* Modal Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-1 mb-4 shrink-0">
          {canEditChannelSettings && (
            <>
              <button
                type="button"
                onClick={() => setTab('overview')}
                className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  tab === 'overview'
                    ? 'bg-indigo-600/30 text-white border border-indigo-500/45 shadow-xs'
                    : 'text-[#8b95a7] hover:text-white border border-transparent'
                }`}
              >
                ⚙️ Overview
              </button>
              <button
                type="button"
                onClick={() => setTab('access')}
                className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                  tab === 'access'
                    ? 'bg-indigo-600/30 text-white border border-indigo-500/45 shadow-xs'
                    : 'text-[#8b95a7] hover:text-white border border-transparent'
                }`}
              >
                <span>🔒 Access &amp; Hosts</span>
                {isPrivate && (
                  <span className="rounded bg-cyan-500/20 border border-cyan-500/35 px-1.5 py-0.2 text-[9px] text-cyan-200">
                    Private
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setTab('permissions')}
                className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                  tab === 'permissions'
                    ? 'bg-indigo-600/30 text-white border border-indigo-500/45 shadow-xs'
                    : 'text-[#8b95a7] hover:text-white border border-transparent'
                }`}
              >
                <span>🛡️ Permissions</span>
                {activeOverwriteCount > 0 && (
                  <span className="rounded bg-amber-500/20 border border-amber-500/35 px-1.5 py-0.2 text-[9px] text-amber-200">
                    {activeOverwriteCount}
                  </span>
                )}
              </button>
            </>
          )}
          {canPurgeMessages && (
            <button
              type="button"
              onClick={() => setTab('purge')}
              className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                tab === 'purge'
                  ? 'bg-rose-600/25 text-rose-100 border border-rose-500/45 shadow-xs'
                  : 'text-[#8b95a7] hover:text-rose-200 border border-transparent'
              }`}
            >
              <span>🧹 Purge</span>
            </button>
          )}
        </div>

        {error && tab !== 'purge' && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 shrink-0">
            {error}
          </div>
        )}

        {tab === 'purge' && canPurgeMessages ? (
          <div className="flex-1 min-h-0 overflow-y-auto pr-1">
            <PurgeMessagesPanel
              channel={liveChannel}
              initialUser={initialPurgeUser}
              channelMessages={channelMessages}
              onCancel={onClose}
            />
          </div>
        ) : (
        <form onSubmit={onSubmit} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 overflow-y-auto pr-1 space-y-4">
            {tab === 'overview' ? (
              <>
                <div>
                  <label className="block text-xs text-[#8b95a7] mb-1">Channel Name</label>
                  <div className="relative flex items-center">
                    <span className="absolute left-3 text-xs font-mono text-[#6e778c]">#</span>
                    <input
                      type="text"
                      required
                      maxLength={64}
                      value={name}
                      onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
                      placeholder="channel-name"
                      className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] pl-7 pr-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs text-[#8b95a7]">Channel Topic</label>
                    <span className="text-[10px] font-mono text-[#6e778c]">
                      {topic.length}/256
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    maxLength={256}
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="Describe what happens in this channel…"
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white placeholder-[#59647a] focus:border-indigo-500 focus:outline-none resize-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#8b95a7] mb-1">Category</label>
                    <select
                      value={categoryId}
                      disabled={!canManageGuildChannels}
                      onChange={(e) => setCategoryId(e.target.value)}
                      className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] disabled:opacity-50 px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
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
                      disabled={!canManageGuildChannels}
                      onChange={(e) => setType(e.target.value as EditableChannelType)}
                      className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] disabled:opacity-50 px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                    >
                      {EDITABLE_CHANNEL_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {!canManageGuildChannels && (
                  <p className="text-[11px] text-[#6e778c]">
                    As Stage Host, you have full control over this channel&apos;s name, topic, access, and permissions. Only guild channel managers can move categories or delete channels.
                  </p>
                )}

                {liveChannel.type === 'VOICE_STAGE' && type !== 'VOICE_STAGE' && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                    Changing away from Voice &amp; Screen Stage will disconnect any active voice participants in this room.
                  </div>
                )}

                {/* Danger Zone */}
                {canManageGuildChannels && (
                <div className="rounded-xl border border-rose-500/25 bg-rose-950/15 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-rose-300">Delete Channel</div>
                      <p className="text-[11px] text-[#8b95a7] mt-0.5">
                        {isDefaultGeneral
                          ? 'The default #general channel cannot be deleted.'
                          : 'Permanently removes this channel, its messages, and attachments.'}
                      </p>
                    </div>
                    {!isDefaultGeneral && !confirmDelete && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDelete(true)}
                        className="shrink-0 rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-xs font-medium text-rose-300 cursor-pointer"
                      >
                        Delete
                      </button>
                    )}
                  </div>

                  {!isDefaultGeneral && confirmDelete && (
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDelete(false)}
                        className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-3 py-1 text-xs text-[#9aa3b5] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteChannel()}
                        className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-3 py-1 text-xs font-medium text-white cursor-pointer"
                      >
                        {busy ? 'Deleting…' : 'Confirm Delete'}
                      </button>
                    </div>
                  )}
                </div>
                )}
              </>
            ) : tab === 'access' ? (
              <>
                <label className="flex items-center justify-between rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-white">Private Channel</div>
                    <div className="text-[11px] text-[#8b95a7]">
                      Only selected members, roles granted View Channel in Permissions, and channel managers can view. Guild admins always have access.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={isPrivate}
                    onChange={(e) => handlePrivateChange(e.target.checked)}
                    className="h-4 w-4 accent-indigo-500"
                  />
                </label>

                <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] overflow-hidden">
                  <label className="flex items-center justify-between px-3.5 py-2.5 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Allow AI Agents</div>
                      <div className="text-[11px] text-[#8b95a7]">
                        {type === 'ANNOUNCEMENT'
                          ? 'Allow AI bots to index messages in this channel for semantic memory (bots cannot post in Announcement channels).'
                          : 'Allow AI bots to read, respond, and index messages in this channel.'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={allowAiAgents}
                      onChange={(e) => setAllowAiAgents(e.target.checked)}
                      className="h-4 w-4 accent-purple-500"
                    />
                  </label>

                  {allowAiAgents && channelSupportsBotResponses(type) && (
                    <div className="border-t border-[#1c2333] bg-[#0e121c] px-3.5 py-3 space-y-3">
                      <div>
                        <label className="block text-[11px] font-medium text-[#b5bfd3] mb-1">
                          Channel AI Bot
                        </label>
                        <select
                          value={botId ?? ''}
                          onChange={(e) => setBotId(e.target.value || null)}
                          className="w-full rounded-lg border border-[#232a3b] bg-[#090c14] px-2.5 py-1.5 text-xs text-white focus:border-purple-500 focus:outline-none"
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
                              {!b.isEnabled ? ' — Disabled (falls back to default)' : ''}
                            </option>
                          ))}
                        </select>
                        <p className="text-[10px] text-[#6e778c] mt-1">
                          Other enabled bots can still respond when explicitly @mentioned.
                        </p>
                      </div>

                      <label className="flex items-start justify-between gap-3 cursor-pointer">
                        <div>
                          <div className="text-xs font-medium text-white">Require @mention</div>
                          <div className="text-[11px] text-[#8b95a7]">
                            {botRequireMention
                              ? 'Bot only responds when @mentioned or directly replied to.'
                              : 'Bot auto-replies to messages here (skips replies & @mentions to other humans).'}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={botRequireMention}
                          onChange={(e) => setBotRequireMention(e.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-purple-500"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {isPrivate && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-medium text-[#8b95a7]">Allowed Members</span>
                      <span className="text-[10px] text-[#6e778c]">
                        Admins always have access
                      </span>
                    </div>
                    <div className="max-h-44 overflow-y-auto space-y-1 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-2">
                      {selectableHumanMembers.length === 0 ? (
                        <div className="px-2.5 py-2 text-[11px] text-[#6e778c]">
                          No non-admin members in this guild.
                        </div>
                      ) : (
                        selectableHumanMembers.map((m) => (
                          <label
                            key={m.userId}
                            className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-white hover:bg-[#161a24] cursor-pointer"
                          >
                            <span>
                              {m.nickname ?? m.user.displayName}{' '}
                              <span className="text-[#6e778c]">@{m.user.username}</span>
                            </span>
                            <input
                              type="checkbox"
                              checked={allowedUsers.includes(m.userId)}
                              onChange={() => toggleUser(m.userId)}
                              className="h-3.5 w-3.5 accent-indigo-500"
                            />
                          </label>
                        ))
                      )}
                    </div>
                  </div>
                )}

                {/* Stage Channel Hosts / Managers (for VOICE_STAGE) */}
                {type === 'VOICE_STAGE' && canManageGuildChannels && (
                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                        <span>👑 Stage Hosts / Managers</span>
                      </div>
                      <span className="text-[10px] text-amber-300/80">
                        Channel-only admin powers
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8b95a7] leading-relaxed">
                      Designated stage hosts can server-mute participants, disconnect users, and
                      control music &amp; whiteboard for this stage room.
                    </p>
                    <div className="max-h-36 overflow-y-auto space-y-1 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-2">
                      {stageHostCandidates.map((m) => (
                        <label
                          key={m.userId}
                          className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-white hover:bg-[#161a24] cursor-pointer"
                        >
                          <span className="flex items-center gap-2 truncate">
                            <span className="h-6 w-6 rounded-full bg-amber-500/20 text-amber-300 flex items-center justify-center text-[10px] font-bold shrink-0">
                              {m.nickname?.slice(0, 2) ?? m.user.displayName.slice(0, 2)}
                            </span>
                            <span className="truncate">
                              {m.nickname ?? m.user.displayName}{' '}
                              <span className="text-[#6e778c]">@{m.user.username}</span>
                            </span>
                          </span>
                          <input
                            type="checkbox"
                            checked={managerUsers.includes(m.userId)}
                            onChange={() => toggleManager(m.userId)}
                            className="h-3.5 w-3.5 accent-amber-500"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-3">
                {/* Quick Preset Banner */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-white">
                      Per-Channel Permission Overwrites
                    </div>
                    <div className="text-[11px] text-[#8b95a7]">
                      Order: Default role → Assigned roles (Allow beats Deny) → Member. Admins &amp; Stage Hosts always bypass.
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {defaultRole && type === 'VOICE_STAGE' && (
                      <button
                        type="button"
                        onClick={applyStageMutePreset}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                          isStageAudienceMuted
                            ? 'border-cyan-500/45 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
                            : 'border-purple-500/40 bg-purple-500/15 text-purple-200 hover:bg-purple-500/25'
                        }`}
                      >
                        {isStageAudienceMuted ? '🎙️ Unmute Audience' : '🔇 Listen-Only Stage'}
                      </button>
                    )}
                    {defaultRole && type !== 'ANNOUNCEMENT' && (
                      <button
                        type="button"
                        onClick={applyReadOnlyPreset}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                          isDefaultRoleReadOnly
                            ? 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                            : 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                        }`}
                      >
                        {isDefaultRoleReadOnly ? '🔓 Remove Read-Only' : '🔒 Make Read-Only'}
                      </button>
                    )}
                    {activeOverwriteCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setOverwrites([]);
                          setPinnedTargets([]);
                        }}
                        className="rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-300 cursor-pointer"
                      >
                        Reset All
                      </button>
                    )}
                  </div>
                </div>

                {type === 'ANNOUNCEMENT' && (
                  <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-[11px] text-cyan-200">
                    Announcement channels default to read-only for members without Manage Channels. Grant{' '}
                    <span className="font-semibold">Send Messages</span> to a role or member below to let them post here.
                  </div>
                )}

                {/* Two-Pane Overwrite Matrix */}
                <div className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-3">
                  {/* Target Selector Column */}
                  <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-2.5 space-y-3">
                    <div>
                      <div className="flex items-center justify-between px-1 mb-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
                          Roles
                        </span>
                      </div>
                      <div className="space-y-1">
                        {listedRoleIds.map((roleId) => {
                          const role = overwriteRoles.find((r) => r.id === roleId);
                          if (!role) return null;
                          const isSelected =
                            effectiveSelectedTarget?.targetType === 'ROLE' &&
                            effectiveSelectedTarget.targetId === roleId;
                          const hasRules = activeOverwriteMap.has(`ROLE:${roleId}`);
                          return (
                            <div
                              key={roleId}
                              className={`flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                                isSelected
                                  ? 'bg-indigo-600/30 text-white border border-indigo-500/40'
                                  : 'text-[#c4cad4] hover:bg-[#161a24] border border-transparent'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedTarget({ targetType: 'ROLE', targetId: roleId })
                                }
                                className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
                              >
                                <span
                                  className="h-2.5 w-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: role.color ?? '#94a3b8' }}
                                />
                                <span className="truncate">
                                  {role.name}
                                  {role.isDefault ? ' (Default)' : ''}
                                </span>
                                {hasRules && (
                                  <span
                                    title="Has custom overrides"
                                    className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0"
                                  />
                                )}
                              </button>
                              {!role.isDefault && (
                                <button
                                  type="button"
                                  title={`Remove ${role.name} override`}
                                  onClick={() =>
                                    clearTargetOverwrite({ targetType: 'ROLE', targetId: roleId })
                                  }
                                  className="text-[10px] text-[#6e778c] hover:text-rose-300 px-1 cursor-pointer"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {addableRoles.length > 0 && (
                        <select
                          value={addRoleId}
                          onChange={(e) => handleAddRoleTarget(e.target.value)}
                          aria-label="Add role overwrite"
                          className="mt-1.5 w-full rounded-lg border border-[#232a3b] bg-[#11141c] px-2 py-1 text-[11px] text-[#9aa3b5] focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="">+ Add Role…</option>
                          {addableRoles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="border-t border-[#1e2433] pt-2.5">
                      <div className="flex items-center justify-between px-1 mb-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
                          Members
                        </span>
                      </div>
                      <div className="space-y-1">
                        {listedMemberIds.length === 0 ? (
                          <div className="px-2 py-1 text-[11px] text-[#59647a]">
                            No member overrides
                          </div>
                        ) : (
                          listedMemberIds.map((userId) => {
                            const member = overwriteHumanMembers.find((m) => m.userId === userId);
                            if (!member) return null;
                            const isSelected =
                              effectiveSelectedTarget?.targetType === 'MEMBER' &&
                              effectiveSelectedTarget.targetId === userId;
                            const hasRules = activeOverwriteMap.has(`MEMBER:${userId}`);
                            return (
                              <div
                                key={userId}
                                className={`flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                                  isSelected
                                    ? 'bg-indigo-600/30 text-white border border-indigo-500/40'
                                    : 'text-[#c4cad4] hover:bg-[#161a24] border border-transparent'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedTarget({ targetType: 'MEMBER', targetId: userId })
                                  }
                                  className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
                                >
                                  <span className="h-4 w-4 rounded-full bg-indigo-500/25 text-indigo-200 flex items-center justify-center text-[9px] font-bold shrink-0">
                                    {(member.nickname ?? member.user.displayName).slice(0, 1).toUpperCase()}
                                  </span>
                                  <span className="truncate">
                                    {member.nickname ?? member.user.displayName}
                                  </span>
                                  {hasRules && (
                                    <span
                                      title="Has custom overrides"
                                      className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0"
                                    />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  title={`Remove ${member.user.displayName} override`}
                                  onClick={() =>
                                    clearTargetOverwrite({
                                      targetType: 'MEMBER',
                                      targetId: userId,
                                    })
                                  }
                                  className="text-[10px] text-[#6e778c] hover:text-rose-300 px-1 cursor-pointer"
                                >
                                  ✕
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                      {addableMembers.length > 0 && (
                        <select
                          value={addMemberId}
                          onChange={(e) => handleAddMemberTarget(e.target.value)}
                          aria-label="Add member overwrite"
                          className="mt-1.5 w-full rounded-lg border border-[#232a3b] bg-[#11141c] px-2 py-1 text-[11px] text-[#9aa3b5] focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="">+ Add Member…</option>
                          {addableMembers.map((m) => (
                            <option key={m.userId} value={m.userId}>
                              {m.nickname ?? m.user.displayName} (@{m.user.username})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>

                  {/* Permission Switches Column */}
                  <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3 space-y-3">
                    {!effectiveSelectedTarget ? (
                      <div className="py-8 text-center text-xs text-[#6e778c]">
                        Select or add a role or member on the left to configure channel permissions.
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#1e2433]">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {effectiveSelectedTarget.targetType === 'ROLE'
                                ? `Role: ${
                                    overwriteRoles.find(
                                      (r) => r.id === effectiveSelectedTarget.targetId,
                                    )?.name ?? 'Role'
                                  }`
                                : `Member: ${
                                    overwriteHumanMembers.find(
                                      (m) => m.userId === effectiveSelectedTarget.targetId,
                                    )?.nickname ??
                                    overwriteHumanMembers.find(
                                      (m) => m.userId === effectiveSelectedTarget.targetId,
                                    )?.user.displayName ??
                                    'Member'
                                  }`}
                            </div>
                            <div className="text-[10px] text-[#6e778c]">
                              ✕ Deny · / Inherit · ✓ Allow
                            </div>
                          </div>
                          {(selectedBits.allow !== 0n || selectedBits.deny !== 0n) && (
                            <button
                              type="button"
                              onClick={() => clearTargetOverwrite(effectiveSelectedTarget)}
                              className="text-[11px] text-[#8b95a7] hover:text-white cursor-pointer shrink-0"
                            >
                              Clear
                            </button>
                          )}
                        </div>

                        <div className="space-y-3">
                          {visiblePermissionGroups.map((group) => (
                            <div key={group.id} className="space-y-1.5">
                              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
                                {group.label}
                              </div>
                              {group.keys.map((key) => {
                                const desc = DESCRIPTOR_BY_KEY.get(key);
                                if (!desc) return null;
                                const state: OverwriteState =
                                  (selectedBits.deny & desc.bit) !== 0n
                                    ? 'deny'
                                    : (selectedBits.allow & desc.bit) !== 0n
                                      ? 'allow'
                                      : 'inherit';
                                return (
                                  <div
                                    key={key}
                                    className="flex items-center justify-between gap-2 rounded-lg border border-[#1a2030] bg-[#11141c]/80 px-2.5 py-2"
                                  >
                                    <div className="min-w-0">
                                      <div className="text-xs font-medium text-white truncate">
                                        {desc.label}
                                      </div>
                                      <div className="text-[10px] text-[#7c869a] leading-snug">
                                        {desc.description}
                                      </div>
                                    </div>
                                    <div
                                      role="radiogroup"
                                      aria-label={desc.label}
                                      className="flex items-center rounded-lg border border-[#232a3b] bg-[#0b0d12] p-0.5 shrink-0"
                                    >
                                      <button
                                        type="button"
                                        aria-label={`Deny ${desc.label}`}
                                        aria-pressed={state === 'deny'}
                                        onClick={() =>
                                          setTargetBit(effectiveSelectedTarget, desc.bit, 'deny')
                                        }
                                        className={`h-6 w-7 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                                          state === 'deny'
                                            ? 'bg-rose-600 text-white shadow-xs'
                                            : 'text-[#6e778c] hover:text-rose-300'
                                        }`}
                                      >
                                        ✕
                                      </button>
                                      <button
                                        type="button"
                                        aria-label={`Inherit ${desc.label}`}
                                        aria-pressed={state === 'inherit'}
                                        onClick={() =>
                                          setTargetBit(effectiveSelectedTarget, desc.bit, 'inherit')
                                        }
                                        className={`h-6 w-7 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                                          state === 'inherit'
                                            ? 'bg-[#263046] text-white shadow-xs'
                                            : 'text-[#6e778c] hover:text-white'
                                        }`}
                                      >
                                        /
                                      </button>
                                      <button
                                        type="button"
                                        aria-label={`Allow ${desc.label}`}
                                        aria-pressed={state === 'allow'}
                                        onClick={() =>
                                          setTargetBit(effectiveSelectedTarget, desc.bit, 'allow')
                                        }
                                        className={`h-6 w-7 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                                          state === 'allow'
                                            ? 'bg-emerald-600 text-white shadow-xs'
                                            : 'text-[#6e778c] hover:text-emerald-300'
                                        }`}
                                      >
                                        ✓
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="pt-4 mt-4 border-t border-[#232a3b] flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:opacity-50 px-4 py-2 text-xs font-medium text-[#c4cad4] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
            >
              {busy ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </form>
        )}
      </div>
    </ModalBackdrop>
  );
}
