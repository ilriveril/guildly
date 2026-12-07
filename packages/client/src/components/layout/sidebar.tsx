'use client';

import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  canMemberAccessChannel,
  canMoveVoiceMember,
  hasPermission,
  isChannelManager,
  isChannelMuteActive,
  Permissions,
  type CategoryDTO,
  type ChannelDTO,
  type ChannelType,
  type PresenceStatus,
} from '@guildly/shared';
import { api } from '@/lib/api';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { requestComposerFocus } from '@/lib/composer-focus';
import {
  sortCategoriesForUser,
  sortChannelsForUser,
  useGuildStore,
} from '@/stores/guild-store';
import { useSoundboardStore } from '@/stores/soundboard-store';
import type { SettingsModalTab } from '@/lib/desktop-bridge';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import {
  ChannelNotificationMenu,
  formatMuteRemaining,
} from '@/components/notifications/channel-notification-menu';
import { RenameGroupDmModal } from '@/components/modals/dm-modal';

const DEFAULT_VOLUME = 100;
import { ModalBackdrop } from '@/components/modals/modal-backdrop';

function channelGlyph(type: ChannelType, isActive = false) {
  switch (type) {
    case 'CANVAS_WIDGET':
      return <span className="text-purple-400 drop-shadow-[0_0_6px_rgba(168,85,247,0.6)] font-semibold">✦</span>;
    case 'CALENDAR':
      return (
        <svg
          className={`w-[1.05em] h-[1.05em] shrink-0 ${
            isActive
              ? 'text-emerald-300 drop-shadow-[0_0_6px_rgba(52,211,153,0.8)]'
              : 'text-emerald-400/85'
          }`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.1}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      );
    case 'VOICE_STAGE':
      return (
        <svg
          className={`w-[1.1em] h-[1.1em] shrink-0 ${isActive ? 'text-cyan-300 drop-shadow-[0_0_6px_rgba(34,211,238,0.8)]' : 'text-cyan-400/80'}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" x2="12" y1="19" y2="22" />
        </svg>
      );
    case 'ANNOUNCEMENT':
      return <span className="text-amber-400 font-semibold">#</span>;
    case 'GROUP_DM':
      return (
        <svg
          className={`w-[1.15em] h-[1.15em] shrink-0 ${
            isActive
              ? 'text-indigo-300 drop-shadow-[0_0_6px_rgba(129,140,248,0.85)]'
              : 'text-indigo-400/90'
          }`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.1}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    default:
      return <span className="text-[#6d839e] font-mono font-semibold">#</span>;
  }
}

function MiniEqualizer({ active }: { active: boolean }) {
  const bars = [
    { h: 'h-2', anim: 'animate-eq-1' },
    { h: 'h-3.5', anim: 'animate-eq-2' },
    { h: 'h-2.5', anim: 'animate-eq-3' },
    { h: 'h-4', anim: 'animate-eq-1' },
    { h: 'h-2', anim: 'animate-eq-2' },
    { h: 'h-3', anim: 'animate-eq-3' },
    { h: 'h-1.5', anim: 'animate-eq-1' },
    { h: 'h-3.5', anim: 'animate-eq-2' },
    { h: 'h-2.5', anim: 'animate-eq-3' },
  ];
  return (
    <div className="flex items-center gap-[2px] h-4 px-1 shrink-0" aria-hidden="true">
      {bars.map((b, i) => (
        <span
          key={i}
          className={`mini-equalizer-bar w-[2px] rounded-full bg-gradient-to-t from-purple-400 via-cyan-300 to-emerald-300 ${b.h} ${
            active ? b.anim : 'opacity-65'
          }`}
        />
      ))}
    </div>
  );
}

const STATUS_DOT: Record<PresenceStatus, string> = {
  online: 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]',
  idle: 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]',
  dnd: 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.9)]',
  offline: 'bg-slate-600',
};

export function Sidebar({
  mobileOpen = false,
  onCloseMobile,
  onOpenCommandPalette,
  onOpenHelp,
  onOpenInvite,
  onOpenNewChannel,
  onOpenDm,
  onOpenSettings,
  onChangeStatus,
  onLogout,
}: {
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onOpenCommandPalette: () => void;
  onOpenHelp: () => void;
  onOpenInvite: () => void;
  onOpenNewChannel: (categoryId?: string) => void;
  onOpenDm: () => void;
  onOpenSettings: (tab?: SettingsModalTab) => void;
  onChangeStatus: (status: 'online' | 'idle' | 'dnd') => void;
  onLogout: () => void;
}) {
  const guild = useGuildStore((s) => s.guild);
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const categories = useGuildStore((s) => s.categories);
  const channels = useGuildStore((s) => s.channels);
  const activeChannelId = useGuildStore((s) => s.activeChannelId);
  const unread = useGuildStore((s) => s.unread);
  const unreadMentions = useGuildStore((s) => s.unreadMentions);
  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const voiceStates = useGuildStore((s) => s.voiceStates);
  const voiceMusicStates = useGuildStore((s) => s.voiceMusicStates);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);
  const upsertCategory = useGuildStore((s) => s.upsertCategory);
  const deleteCategory = useGuildStore((s) => s.deleteCategory);
  const guildMuted = useGuildStore((s) => s.guildMuted);
  const channelNotifications = useGuildStore((s) => s.channelNotifications);
  const userChannelPreferences = useGuildStore((s) => s.userChannelPreferences);
  const userCategoryPreferences = useGuildStore((s) => s.userCategoryPreferences);
  const setChannelHidden = useGuildStore((s) => s.setChannelHidden);
  const setCategoryHidden = useGuildStore((s) => s.setCategoryHidden);
  const reorderPersonalChannels = useGuildStore((s) => s.reorderPersonalChannels);
  const reorderPersonalCategories = useGuildStore((s) => s.reorderPersonalCategories);
  const resetChannelPreferences = useGuildStore((s) => s.resetChannelPreferences);

  const connectedVoiceChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const currentVoiceMusic = connectedVoiceChannelId
    ? voiceMusicStates[connectedVoiceChannelId]
    : undefined;
  const voiceMuted = useVoiceMediaStore((s) => s.muted);
  const voiceDeafened = useVoiceMediaStore((s) => s.deafened);
  const voiceServerMuted = useVoiceMediaStore((s) => s.serverMuted);
  const voiceVideoEnabled = useVoiceMediaStore((s) => s.videoEnabled);
  const voiceScreenSharing = useVoiceMediaStore((s) => s.screenSharing);
  const peerVolumes = useVoiceMediaStore((s) => s.peerVolumes);
  const requestJoinVoice = useVoiceMediaStore((s) => s.requestJoinVoice);
  const soundboardOpen = useSoundboardStore((s) => s.isOpen);
  const setSoundboardOpen = useSoundboardStore((s) => s.setOpen);

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [customizeCollapsed, setCustomizeCollapsed] = useState<Record<string, boolean>>({});
  const [statusMenu, setStatusMenu] = useState(false);
  const statusMenuRef = useRef<HTMLDivElement | null>(null);
  const statusTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [confirmDeleteDm, setConfirmDeleteDm] = useState<ChannelDTO | null>(null);
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<CategoryDTO | null>(null);
  const [deletingCategory, setDeletingCategory] = useState(false);
  const [deleteCategoryError, setDeleteCategoryError] = useState<string | null>(null);
  const [renamingGroupDm, setRenamingGroupDm] = useState<ChannelDTO | null>(null);
  const [deletingDm, setDeletingDm] = useState(false);
  const [leavingDm, setLeavingDm] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    channel: ChannelDTO;
    x: number;
    y: number;
  } | null>(null);
  const [categoryContextMenu, setCategoryContextMenu] = useState<{
    category: CategoryDTO;
    x: number;
    y: number;
  } | null>(null);
  const categoryMenuRef = useRef<HTMLDivElement | null>(null);
  const [voiceParticipantMenu, setVoiceParticipantMenu] = useState<{
    userId: string;
    channelId: string;
    x: number;
    y: number;
  } | null>(null);
  const voiceParticipantMenuRef = useRef<HTMLDivElement | null>(null);

  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState<string>('');
  const [savingCat, setSavingCat] = useState(false);
  const [isAddingCat, setIsAddingCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [creatingCat, setCreatingCat] = useState(false);
  const [customizeView, setCustomizeView] = useState(false);
  const [showHiddenCategories, setShowHiddenCategories] = useState(false);
  const [showHiddenChannels, setShowHiddenChannels] = useState(false);
  const [draggedChannel, setDraggedChannel] = useState<{ id: string; categoryKey: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    channelId: string;
    position: 'before' | 'after';
  } | null>(null);
  const [draggedCategoryId, setDraggedCategoryId] = useState<string | null>(null);
  const [categoryDropTarget, setCategoryDropTarget] = useState<{
    categoryId: string;
    position: 'before' | 'after';
  } | null>(null);
  const [draggedVoiceMember, setDraggedVoiceMember] = useState<{
    userId: string;
    fromChannelId: string;
  } | null>(null);
  const [voiceMoveDropChannelId, setVoiceMoveDropChannelId] = useState<string | null>(null);

  const canInvite = hasPermission(permissions, Permissions.CREATE_INVITES);
  const canManageChannels = hasPermission(permissions, Permissions.MANAGE_CHANNELS);
  const connectedVoiceChannel = connectedVoiceChannelId
    ? channels.find((c) => c.id === connectedVoiceChannelId)
    : undefined;
  const connectedVoicePerms = resolveChannelPermissions(
    permissions,
    connectedVoiceChannel,
    buildSelfViewer(self, members, roles),
  );
  const canSpeakVoice = hasPermission(connectedVoicePerms, Permissions.SPEAK_VOICE);
  const canStreamVideo = hasPermission(connectedVoicePerms, Permissions.STREAM_VIDEO);
  const myStatus: PresenceStatus = (self && members[self.id]?.status) || 'online';

  useEffect(() => {
    if (!statusMenu) return;

    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (
        (statusMenuRef.current && target && statusMenuRef.current.contains(target)) ||
        (statusTriggerRef.current && target && statusTriggerRef.current.contains(target))
      ) {
        return;
      }
      setStatusMenu(false);
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setStatusMenu(false);
      }
    }

    function handleWindowBlur() {
      setStatusMenu(false);
    }

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [statusMenu]);

  useEffect(() => {
    if (!categoryContextMenu) return;

    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (categoryMenuRef.current && target && categoryMenuRef.current.contains(target)) {
        return;
      }
      setCategoryContextMenu(null);
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setCategoryContextMenu(null);
      }
    }

    function handleDismiss() {
      setCategoryContextMenu(null);
    }

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
    };
  }, [categoryContextMenu]);

  useEffect(() => {
    if (!voiceParticipantMenu) return;

    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (voiceParticipantMenuRef.current && target && voiceParticipantMenuRef.current.contains(target)) {
        return;
      }
      setVoiceParticipantMenu(null);
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setVoiceParticipantMenu(null);
      }
    }

    function handleDismiss() {
      setVoiceParticipantMenu(null);
    }

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
    };
  }, [voiceParticipantMenu]);

  const orderedCategories = sortCategoriesForUser(categories, userCategoryPreferences);
  const guildChannels = channels.filter((c) => c.type !== 'DM' && c.type !== 'GROUP_DM');
  const dmChannels = channels.filter((c) => c.type === 'DM' || c.type === 'GROUP_DM');
  const hiddenCategories = orderedCategories.filter((c) => Boolean(userCategoryPreferences[c.id]?.hidden));
  const hiddenCategoryIdSet = new Set(hiddenCategories.map((c) => c.id));
  const hasCustomChannelView =
    Object.keys(userChannelPreferences).length > 0 ||
    Object.keys(userCategoryPreferences).length > 0;
  const defaultCategoryId = categories[0]?.id ?? null;
  const hiddenGuildChannels = sortChannelsForUser(
    guildChannels.filter((c) => {
      if (!userChannelPreferences[c.id]?.hidden) return false;
      const effectiveCatId = c.categoryId ?? defaultCategoryId;
      return !(effectiveCatId && hiddenCategoryIdSet.has(effectiveCatId));
    }),
    userChannelPreferences,
  );

  function getSortedCategoryChannels(catId: string): ChannelDTO[] {
    const raw = guildChannels.filter(
      (c) => c.categoryId === catId || (!c.categoryId && catId === defaultCategoryId),
    );
    return sortChannelsForUser(raw, userChannelPreferences);
  }

  function findChannelCategory(ch: ChannelDTO): { catId: string } | null {
    const targetId = ch.categoryId ?? defaultCategoryId;
    if (!targetId) return null;
    const found = orderedCategories.find((cat) => cat.id === targetId);
    if (!found) return null;
    return { catId: found.id };
  }

  function handleMovePersonalChannel(
    catId: string,
    channelId: string,
    direction: 'up' | 'down',
    includeHidden: boolean,
  ) {
    const allCat = getSortedCategoryChannels(catId);
    const currentIdx = allCat.findIndex((c) => c.id === channelId);
    if (currentIdx === -1) return;

    const step = direction === 'up' ? -1 : 1;
    let targetIdx = currentIdx + step;
    while (
      targetIdx >= 0 &&
      targetIdx < allCat.length &&
      !includeHidden &&
      Boolean(userChannelPreferences[allCat[targetIdx]!.id]?.hidden)
    ) {
      targetIdx += step;
    }
    if (targetIdx < 0 || targetIdx >= allCat.length) return;

    const next = [...allCat];
    const [moved] = next.splice(currentIdx, 1);
    if (!moved) return;
    next.splice(targetIdx, 0, moved);
    void reorderPersonalChannels(next.map((c) => c.id));
  }

  function handleDropPersonalChannel(
    catId: string,
    targetChannelId: string,
    position: 'before' | 'after',
  ) {
    if (!draggedChannel || draggedChannel.categoryKey !== catId || draggedChannel.id === targetChannelId) {
      setDraggedChannel(null);
      setDropTarget(null);
      return;
    }
    const allCat = getSortedCategoryChannels(catId);
    const fromIdx = allCat.findIndex((c) => c.id === draggedChannel.id);
    if (fromIdx === -1) {
      setDraggedChannel(null);
      setDropTarget(null);
      return;
    }
    const next = [...allCat];
    const [moved] = next.splice(fromIdx, 1);
    if (!moved) return;
    const targetIdx = next.findIndex((c) => c.id === targetChannelId);
    if (targetIdx === -1) return;
    const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
    next.splice(insertIdx, 0, moved);
    setDraggedChannel(null);
    setDropTarget(null);
    void reorderPersonalChannels(next.map((c) => c.id));
  }

  function handleMovePersonalCategory(
    catId: string,
    direction: 'up' | 'down',
    includeHidden: boolean,
  ) {
    const currentIdx = orderedCategories.findIndex((c) => c.id === catId);
    if (currentIdx === -1) return;

    const step = direction === 'up' ? -1 : 1;
    let targetIdx = currentIdx + step;
    while (
      targetIdx >= 0 &&
      targetIdx < orderedCategories.length &&
      !includeHidden &&
      Boolean(userCategoryPreferences[orderedCategories[targetIdx]!.id]?.hidden)
    ) {
      targetIdx += step;
    }
    if (targetIdx < 0 || targetIdx >= orderedCategories.length) return;

    const next = [...orderedCategories];
    const [moved] = next.splice(currentIdx, 1);
    if (!moved) return;
    next.splice(targetIdx, 0, moved);
    void reorderPersonalCategories(next.map((c) => c.id));
  }

  function handleDropPersonalCategory(
    targetCategoryId: string,
    position: 'before' | 'after',
  ) {
    if (!draggedCategoryId || draggedCategoryId === targetCategoryId) {
      setDraggedCategoryId(null);
      setCategoryDropTarget(null);
      return;
    }
    const fromIdx = orderedCategories.findIndex((c) => c.id === draggedCategoryId);
    if (fromIdx === -1) {
      setDraggedCategoryId(null);
      setCategoryDropTarget(null);
      return;
    }
    const next = [...orderedCategories];
    const [moved] = next.splice(fromIdx, 1);
    if (!moved) return;
    const targetIdx = next.findIndex((c) => c.id === targetCategoryId);
    if (targetIdx === -1) return;
    const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
    next.splice(insertIdx, 0, moved);
    setDraggedCategoryId(null);
    setCategoryDropTarget(null);
    void reorderPersonalCategories(next.map((c) => c.id));
  }

  function handleStartRename(cat: CategoryDTO) {
    setEditingCatId(cat.id);
    setEditingCatName(cat.name);
  }

  async function handleSaveRename(catId: string) {
    const trimmed = editingCatName.trim();
    const currentCat = categories.find((c) => c.id === catId);
    if (!trimmed || !currentCat || trimmed === currentCat.name) {
      setEditingCatId(null);
      return;
    }

    setSavingCat(true);
    upsertCategory({ ...currentCat, name: trimmed });
    setEditingCatId(null);

    try {
      await api.patch<{ category: CategoryDTO }>(`/api/categories/${catId}`, {
        name: trimmed,
      });
    } catch {
      upsertCategory(currentCat);
    } finally {
      setSavingCat(false);
    }
  }

  async function handleConfirmDeleteCategory() {
    if (!confirmDeleteCategory || deletingCategory) return;
    setDeletingCategory(true);
    setDeleteCategoryError(null);
    try {
      const res = await api.del<{ ok: true; fallbackCategoryId?: string | null }>(
        `/api/categories/${confirmDeleteCategory.id}`,
      );
      deleteCategory(confirmDeleteCategory.id, res.fallbackCategoryId);
      setConfirmDeleteCategory(null);
    } catch (err) {
      setDeleteCategoryError(err instanceof Error ? err.message : 'Failed to delete category');
    } finally {
      setDeletingCategory(false);
    }
  }

  async function handleCreateCategory() {
    const trimmed = newCatName.trim();
    if (!trimmed) return;

    setCreatingCat(true);
    try {
      const res = await api.post<{ category: CategoryDTO }>('/api/categories', {
        name: trimmed,
      });
      upsertCategory(res.category);
      setIsAddingCat(false);
      setNewCatName('');
    } catch {
      // ignore
    } finally {
      setCreatingCat(false);
    }
  }

  function canConnectToVoice(ch: ChannelDTO): boolean {
    if (ch.type !== 'VOICE_STAGE') return false;
    const chPerms = resolveChannelPermissions(
      permissions,
      ch,
      buildSelfViewer(self, members, roles),
    );
    return hasPermission(chPerms, Permissions.CONNECT_VOICE);
  }

  function canMoveMemberToVoiceChannel(
    fromChannel: ChannelDTO | undefined,
    targetChannel: ChannelDTO,
    targetUserId: string,
  ): boolean {
    if (!fromChannel || fromChannel.id === targetChannel.id) return false;
    if (!canMoveVoiceMember(fromChannel, targetChannel, self?.id, permissions)) return false;
    const targetMember = members[targetUserId];
    if (!targetMember) return false;
    return canMemberAccessChannel(
      {
        userId: targetUserId,
        roleIds: targetMember.roleIds,
        isBot: Boolean(targetMember.user.isBot),
      },
      targetChannel,
      roles,
    );
  }

  function getMovableVoiceTargets(fromChannel: ChannelDTO, targetUserId: string): ChannelDTO[] {
    return guildChannels.filter(
      (c) => c.type === 'VOICE_STAGE' && canMoveMemberToVoiceChannel(fromChannel, c, targetUserId),
    );
  }

  function handleChannelClick(ch: ChannelDTO) {
    if (ch.type === 'VOICE_STAGE') {
      if (connectedVoiceChannelId === ch.id || !canConnectToVoice(ch)) {
        setActiveChannel(ch.id);
      } else {
        requestJoinVoice(ch.id);
      }
    } else {
      setActiveChannel(ch.id);
      requestComposerFocus();
    }
    onCloseMobile?.();
  }

  function dmDisplayName(ch: ChannelDTO) {
    if (ch.type === 'DM' && self) {
      const peerId = ch.participantIds.find((id) => id !== self.id);
      const peer = peerId ? members[peerId] : undefined;
      if (peer) return peer.nickname ?? peer.user.displayName;
    }
    return ch.name;
  }

  function dmPeerStatus(ch: ChannelDTO): PresenceStatus | null {
    if (ch.type === 'DM' && self) {
      const peerId = ch.participantIds.find((id) => id !== self.id);
      return (peerId ? members[peerId]?.status : undefined) ?? 'offline';
    }
    return null;
  }

  function renderChannel(
    ch: ChannelDTO,
    ctx: { catId: string; index: number; total: number },
  ) {
    const isHidden = Boolean(userChannelPreferences[ch.id]?.hidden);
    const isDragging = draggedChannel?.id === ch.id;
    const isDropBefore = dropTarget?.channelId === ch.id && dropTarget.position === 'before';
    const isDropAfter = dropTarget?.channelId === ch.id && dropTarget.position === 'after';

    const dragProps = {
      draggable: true,
      onDragStart: (e: DragEvent<HTMLDivElement>) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-guildly-channel', ch.id);
        e.dataTransfer.setData('text/plain', ch.id);
        setDraggedCategoryId(null);
        setCategoryDropTarget(null);
        setDraggedChannel({ id: ch.id, categoryKey: ctx.catId });
      },
      onDragOver: (e: DragEvent<HTMLDivElement>) => {
        if (!draggedChannel || draggedChannel.categoryKey !== ctx.catId || draggedChannel.id === ch.id) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const rect = e.currentTarget.getBoundingClientRect();
        const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        if (dropTarget?.channelId !== ch.id || dropTarget.position !== pos) {
          setDropTarget({ channelId: ch.id, position: pos });
        }
      },
      onDragLeave: (e: DragEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDropTarget((cur) => (cur?.channelId === ch.id ? null : cur));
        }
      },
      onDrop: (e: DragEvent<HTMLDivElement>) => {
        if (!draggedChannel) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        handleDropPersonalChannel(ctx.catId, ch.id, pos);
      },
      onDragEnd: (e: DragEvent<HTMLDivElement>) => {
        e.stopPropagation();
        setDraggedChannel(null);
        setDropTarget(null);
      },
    };

    const dropIndicatorClass = isDropBefore
      ? 'before:content-[""] before:absolute before:left-2 before:right-2 before:-top-0.5 before:h-0.5 before:rounded-full before:bg-cyan-400 before:shadow-[0_0_8px_rgba(34,211,238,0.9)]'
      : isDropAfter
        ? 'after:content-[""] after:absolute after:left-2 after:right-2 after:-bottom-0.5 after:h-0.5 after:rounded-full after:bg-cyan-400 after:shadow-[0_0_8px_rgba(34,211,238,0.9)]'
        : '';

    if (customizeView) {
      return (
        <div
          key={ch.id}
          {...dragProps}
          className={`relative flex items-center justify-between gap-1.5 rounded-xl px-2 py-1.5 text-xs transition-all cursor-grab active:cursor-grabbing ${dropIndicatorClass} ${
            isDragging ? 'opacity-40 scale-[0.98]' : ''
          } ${
            isHidden
              ? 'border border-dashed border-slate-600/50 bg-[#08101b]/60 text-slate-500'
              : 'border border-cyan-500/20 bg-[#0b1624]/80 text-slate-200 hover:border-cyan-400/40'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className="text-slate-500 text-[11px] leading-none shrink-0" aria-hidden="true">
              ⋮⋮
            </span>
            {channelGlyph(ch.type, false)}
            <span className={`truncate ${isHidden ? 'line-through opacity-75' : ''}`}>{ch.name}</span>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={ctx.index === 0}
              onClick={() => handleMovePersonalChannel(ctx.catId, ch.id, 'up', true)}
              title="Move up in your view"
              aria-label={`Move ${ch.name} up`}
              className="h-5 w-5 rounded flex items-center justify-center text-[#8ba1bd] hover:text-cyan-200 hover:bg-cyan-950/50 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 15l7-7 7 7" />
              </svg>
            </button>
            <button
              type="button"
              disabled={ctx.index === ctx.total - 1}
              onClick={() => handleMovePersonalChannel(ctx.catId, ch.id, 'down', true)}
              title="Move down in your view"
              aria-label={`Move ${ch.name} down`}
              className="h-5 w-5 rounded flex items-center justify-center text-[#8ba1bd] hover:text-cyan-200 hover:bg-cyan-950/50 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => void setChannelHidden(ch.id, !isHidden)}
              title={isHidden ? 'Show channel in your view' : 'Hide channel from your view'}
              aria-label={isHidden ? `Show ${ch.name}` : `Hide ${ch.name}`}
              className={`h-5 px-1.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                isHidden
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35 hover:bg-amber-500/30'
                  : 'bg-cyan-950/50 text-cyan-300 border border-cyan-500/25 hover:bg-cyan-500/20'
              }`}
            >
              {isHidden ? 'Hidden' : 'Shown'}
            </button>
          </div>
        </div>
      );
    }

    const isActive = ch.id === activeChannelId;
    const isUnread = unread[ch.id] && !isActive;
    const mentions = !isActive ? (unreadMentions[ch.id] ?? 0) : 0;
    const notifSetting = channelNotifications[ch.id];
    const isChannelMuted = isChannelMuteActive(notifSetting);
    const isAllChannel = !isChannelMuted && notifSetting?.level === 'ALL';
    const notifBadge = isChannelMuted ? (
      <span
        title={`Muted (${formatMuteRemaining(notifSetting?.mutedUntil ?? null)})`}
        className="text-amber-400/75 shrink-0 inline-flex items-center"
      >
        <svg
          className="w-3 h-3"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
          <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          <line x1="2" x2="22" y1="2" y2="22" />
        </svg>
      </span>
    ) : isAllChannel ? (
      <span
        title="Notifications: All Messages"
        className="text-cyan-400/75 shrink-0 inline-flex items-center"
      >
        <svg
          className="w-3 h-3"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
      </span>
    ) : null;

    const isVoice = ch.type === 'VOICE_STAGE';
    const isConnectedToVoice = isVoice && connectedVoiceChannelId === ch.id;
    const canConnectVoice = isVoice && canConnectToVoice(ch);
    const roomVoiceParticipants = isVoice
      ? voiceStates.filter((v) => v.channelId === ch.id)
      : [];

    if (isVoice) {
      const draggedSourceChannel = draggedVoiceMember
        ? channels.find((c) => c.id === draggedVoiceMember.fromChannelId)
        : undefined;
      const canAcceptVoiceMemberDrop = Boolean(
        draggedVoiceMember &&
          canMoveMemberToVoiceChannel(draggedSourceChannel, ch, draggedVoiceMember.userId),
      );
      const isVoiceMemberDropActive =
        canAcceptVoiceMemberDrop && voiceMoveDropChannelId === ch.id;

      const voiceDragProps = {
        ...dragProps,
        onDragOver: (e: DragEvent<HTMLDivElement>) => {
          if (draggedVoiceMember) {
            if (!canAcceptVoiceMemberDrop) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            if (voiceMoveDropChannelId !== ch.id) {
              setVoiceMoveDropChannelId(ch.id);
            }
            return;
          }
          dragProps.onDragOver(e);
        },
        onDragLeave: (e: DragEvent<HTMLDivElement>) => {
          if (draggedVoiceMember) {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setVoiceMoveDropChannelId((cur) => (cur === ch.id ? null : cur));
            }
            return;
          }
          dragProps.onDragLeave(e);
        },
        onDrop: (e: DragEvent<HTMLDivElement>) => {
          if (draggedVoiceMember) {
            e.preventDefault();
            e.stopPropagation();
            if (canAcceptVoiceMemberDrop) {
              voiceController.moveParticipant(
                draggedVoiceMember.fromChannelId,
                draggedVoiceMember.userId,
                ch.id,
              );
            }
            setDraggedVoiceMember(null);
            setVoiceMoveDropChannelId(null);
            return;
          }
          dragProps.onDrop(e);
        },
      };

      return (
        <div
          key={ch.id}
          {...voiceDragProps}
          className={`relative space-y-0.5 ${dropIndicatorClass} ${isDragging ? 'opacity-40' : ''}`}
        >
          <div
            onClick={() => handleChannelClick(ch)}
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu({ channel: ch, x: e.clientX, y: e.clientY });
            }}
            className={`group relative w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs transition-all duration-300 cursor-pointer ${
              isVoiceMemberDropActive
                ? 'bg-emerald-500/20 text-emerald-100 font-semibold border border-emerald-400/80 ring-2 ring-emerald-400/50 shadow-[0_0_14px_rgba(52,211,153,0.3)]'
                : isActive
                ? 'bg-gradient-to-r from-indigo-900/75 via-purple-900/60 to-cyan-900/70 text-white font-semibold border border-cyan-400/60 glow-cyan'
                : `${
                    isChannelMuted ? 'opacity-55 ' : ''
                  }text-[#a3b6cc] hover:bg-cyan-950/30 hover:text-white border border-transparent hover:border-cyan-500/25`
            }`}
          >
            {/* Clickable channel name row */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleChannelClick(ch);
              }}
              className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 min-w-0">
                {channelGlyph(ch.type, isActive)}
                {isConnectedToVoice && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0"
                    title="Connected in voice"
                  />
                )}
                <span className="truncate">{ch.name}</span>
                {ch.isPrivate && (
                  <span className="text-[10px] rounded bg-[#142030] px-1 py-0.5 text-cyan-300/70 shrink-0">🔒</span>
                )}
                {notifBadge}
              </span>
            </button>

            {isVoiceMemberDropActive ? (
              <span className="rounded-md bg-emerald-500/25 border border-emerald-400/60 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200 shrink-0">
                Drop to move
              </span>
            ) : (
            <>
            {/* Default badges + Equalizer (when not hovering, or always when view-only) */}
            <div
              className={`flex items-center gap-1.5 shrink-0 ${
                canConnectVoice ? 'group-hover:hidden group-focus-within:hidden' : ''
              }`}
            >
              <MiniEqualizer active={isConnectedToVoice || isActive || roomVoiceParticipants.length > 0} />
              {roomVoiceParticipants.length > 0 && (
                <span className="rounded-full bg-emerald-500/20 border border-emerald-400/40 px-1.5 py-0.2 text-[10px] font-mono text-emerald-300">
                  {roomVoiceParticipants.length}
                </span>
              )}
              {canConnectVoice && mentions > 0 ? (
                <span className="rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shadow-xs">
                  @{mentions}
                </span>
              ) : canConnectVoice && isUnread ? (
                <span className="h-2 w-2 rounded-full bg-cyan-400 shrink-0" />
              ) : null}
            </div>

            {/* Hover action: View chat (only when CONNECT_VOICE is granted; rest of bubble joins voice) */}
            {canConnectVoice && (
            <div className="hidden group-hover:flex group-focus-within:flex items-center gap-1 shrink-0">
              {mentions > 0 && (
                <span className="rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shadow-xs">
                  @{mentions}
                </span>
              )}

              {/* View chat button */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveChannel(ch.id, { revealChat: true });
                  window.dispatchEvent(
                    new CustomEvent('guildly:open-voice-chat', { detail: { channelId: ch.id } }),
                  );
                  requestComposerFocus({ revealChat: true });
                  onCloseMobile?.();
                }}
                title="View text chat"
                aria-label="View chat"
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-cyan-500/30 text-cyan-100 border border-cyan-400/60'
                    : 'bg-[#121e2e] hover:bg-[#1a2b42] text-slate-200 hover:text-white border border-cyan-500/30'
                }`}
              >
                <svg
                  className="w-3 h-3 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                <span>Chat</span>
              </button>
            </div>
            )}

            {/* Mobile touch actions: Chat + Notification menu */}
            <div className="flex md:hidden items-center gap-1 shrink-0 ml-1">
              {canConnectVoice && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveChannel(ch.id, { revealChat: true });
                  window.dispatchEvent(
                    new CustomEvent('guildly:open-voice-chat', { detail: { channelId: ch.id } }),
                  );
                  requestComposerFocus({ revealChat: true });
                  onCloseMobile?.();
                }}
                title="View text chat"
                aria-label="View text chat"
                className="h-6 px-1.5 rounded-md border border-cyan-500/30 bg-[#121e2e] text-[10px] text-slate-200 flex items-center justify-center cursor-pointer"
              >
                💬
              </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setContextMenu({ channel: ch, x: rect.left, y: rect.bottom + 4 });
                }}
                title="Channel notifications"
                aria-label={`Notification options for ${ch.name}`}
                className="h-6 w-6 rounded-md text-[#8ba1bd] hover:text-white flex items-center justify-center text-xs cursor-pointer"
              >
                ⋯
              </button>
            </div>
            </>
            )}
          </div>

          {/* Live Voice Roster under VOICE_STAGE channels */}
          {roomVoiceParticipants.length > 0 && (
            <div className="pl-6 pr-2 py-0.5 space-y-1">
              {roomVoiceParticipants.map((vp) => {
                const m = members[vp.userId];
                const label = m?.nickname ?? m?.user.displayName ?? 'Member';
                const avatarUrl = m?.user.avatarUrl;
                const isMe = vp.userId === self?.id;
                const peerVol = peerVolumes[vp.userId] ?? DEFAULT_VOLUME;
                const isLocallyMuted = !isMe && peerVol === 0;
                const isBoosted = !isMe && peerVol > DEFAULT_VOLUME;
                const movableTargets = getMovableVoiceTargets(ch, vp.userId);
                const canDragMember = movableTargets.length > 0;
                const canModerateRow = isChannelManager(ch, self?.id, permissions) && !isMe;
                const isBeingDragged = draggedVoiceMember?.userId === vp.userId;

                return (
                  <div
                    key={vp.userId}
                    draggable={canDragMember}
                    onDragStart={
                      canDragMember
                        ? (e: DragEvent<HTMLDivElement>) => {
                            e.stopPropagation();
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData(
                              'application/x-guildly-voice-member',
                              JSON.stringify({ userId: vp.userId, fromChannelId: ch.id }),
                            );
                            e.dataTransfer.setData('text/plain', label);
                            setDraggedChannel(null);
                            setDropTarget(null);
                            setDraggedCategoryId(null);
                            setCategoryDropTarget(null);
                            setVoiceParticipantMenu(null);
                            setDraggedVoiceMember({ userId: vp.userId, fromChannelId: ch.id });
                          }
                        : undefined
                    }
                    onDragEnd={
                      canDragMember
                        ? (e: DragEvent<HTMLDivElement>) => {
                            e.stopPropagation();
                            setDraggedVoiceMember(null);
                            setVoiceMoveDropChannelId(null);
                          }
                        : undefined
                    }
                    onContextMenu={
                      canDragMember || canModerateRow
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setContextMenu(null);
                            setCategoryContextMenu(null);
                            setVoiceParticipantMenu({
                              userId: vp.userId,
                              channelId: ch.id,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }
                        : undefined
                    }
                    title={
                      canDragMember
                        ? `Drag ${label} to another voice channel, or right-click for options`
                        : undefined
                    }
                    className={`group/vp rounded-lg hover:bg-cyan-950/30 transition-all ${
                      isBeingDragged ? 'opacity-45 scale-[0.98]' : ''
                    }`}
                  >
                    <div
                      onClick={() => handleChannelClick(ch)}
                      className={`flex items-center justify-between px-2 py-1 text-[11px] text-slate-300 ${
                        canDragMember ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className={`h-6 w-6 rounded-full overflow-hidden flex items-center justify-center text-[10px] font-bold shrink-0 ${
                            vp.speaking
                              ? 'bg-emerald-500/30 ring-2 ring-emerald-400 text-emerald-200'
                              : 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                          }`}
                        >
                          {avatarUrl ? (
                            <img src={avatarUrl} alt={label} className="h-full w-full object-cover" />
                          ) : (
                            label.slice(0, 1).toUpperCase()
                          )}
                        </span>
                        <span className="truncate flex items-center gap-1">
                          {ch.managerUserIds?.includes(vp.userId) && (
                            <span title="Stage Host" className="text-amber-400 text-[10px]">👑</span>
                          )}
                          <span className="truncate">{label}</span>
                        </span>
                      </span>
                      <span className="flex items-center gap-1 text-[10px] shrink-0">
                        {isLocallyMuted ? (
                          <span
                            title="Locally Muted (0%)"
                            className="rounded bg-rose-500/20 border border-rose-500/40 px-1 text-[9px] font-semibold text-rose-300"
                          >
                            🔇
                          </span>
                        ) : !isMe && peerVol !== DEFAULT_VOLUME ? (
                          <span
                            title={`User Volume: ${peerVol}%`}
                            className={`font-mono text-[9px] font-semibold ${
                              isBoosted ? 'text-amber-300' : 'text-cyan-300/90'
                            }`}
                          >
                            {peerVol}%
                          </span>
                        ) : null}
                        {vp.serverMuted ? (
                          <span title="Server-Muted by Host" className="text-rose-400">🔇</span>
                        ) : vp.muted ? (
                          <span>🔇</span>
                        ) : null}
                        {vp.deafened && <span>🎧</span>}
                        {vp.videoEnabled && <span>📹</span>}
                        {vp.screenSharing && (
                          <span className="rounded bg-emerald-500/20 px-1 text-[9px] font-semibold text-emerald-300">
                            LIVE
                          </span>
                        )}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        key={ch.id}
        {...dragProps}
        className={`relative space-y-0.5 ${dropIndicatorClass} ${isDragging ? 'opacity-40' : ''}`}
      >
        <div
          onContextMenu={(e) => {
            e.preventDefault();
            setContextMenu({ channel: ch, x: e.clientX, y: e.clientY });
          }}
          className={`group w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs transition-all duration-300 ${
            isActive
              ? 'active-channel-pill bg-gradient-to-r from-cyan-950/70 via-indigo-950/60 to-transparent text-white font-semibold border border-cyan-400/45 shadow-[0_0_12px_rgba(34,211,238,0.15)]'
              : `${
                  isChannelMuted ? 'opacity-55 ' : ''
                }text-[#9ab0c7] hover:bg-cyan-950/25 hover:text-white border border-transparent`
          }`}
        >
          <button
            type="button"
            onClick={() => handleChannelClick(ch)}
            className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
          >
            {channelGlyph(ch.type, isActive)}
            <span className="truncate">{ch.name}</span>
            {ch.isPrivate && (
              <span className="text-[10px] rounded bg-[#142030] px-1 py-0.5 text-cyan-300/70">🔒</span>
            )}
            {notifBadge}
          </button>
          <span className="flex items-center gap-1.5 shrink-0">
            {mentions > 0 ? (
              <span className="rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shadow-xs">
                @{mentions}
              </span>
            ) : isUnread ? (
              <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.8)] shrink-0" />
            ) : null}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setContextMenu({ channel: ch, x: rect.left, y: rect.bottom + 4 });
              }}
              title="Channel notifications"
              aria-label={`Notification options for #${ch.name}`}
              className="md:hidden h-5 w-5 rounded text-[#8ba1bd] hover:text-white flex items-center justify-center text-xs cursor-pointer"
            >
              ⋯
            </button>
          </span>
        </div>
      </div>
    );
  }

  return (
    <>
      {mobileOpen && (
        <div
          onClick={onCloseMobile}
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs md:hidden"
        />
      )}
      <aside
        className={`sidebar-panel theme-divider w-64 shrink-0 h-full border-r border-cyan-500/20 bg-[#080e17]/95 md:bg-[#080e17]/90 backdrop-blur-xl flex flex-col select-none fixed inset-y-0 left-0 z-40 transition-transform duration-200 ease-out md:static md:translate-x-0 md:z-30 ${
          mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full md:translate-x-0'
        }`}
      >
      {/* Top-Left Guild Hero Banner & Crest Header */}
      <div className="relative z-30 border-b border-cyan-500/20 theme-divider overflow-visible">
        <div className="relative w-full h-32 overflow-visible px-3 pt-2.5 pb-2.5 flex flex-col justify-between text-left group transition-all">
          {/* Guild Banner Image (Custom or Default Placeholder) */}
          <div className="absolute inset-0 z-0 overflow-hidden">
            <img
              src={guild?.iconUrl || '/default-guild-banner.svg'}
              alt={`${guild?.name ?? 'Guildly'} banner`}
              className="w-full h-full object-cover opacity-90 group-hover:opacity-100 transition-opacity duration-300"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/20 to-black/70" />
          </div>

          {/* Top Bar: Guild Name on Left, Invite & Mobile Close on Right */}
          <div className="relative z-20 w-full flex items-center justify-between">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-base font-bold tracking-tight text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)] truncate">
                {guild?.name ?? 'Guildly'}
              </span>
              {guildMuted && (
                <span
                  title="Guild notifications muted"
                  className="rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 px-1 py-0.5 text-[9px] font-semibold tracking-wider shrink-0"
                >
                  MUTED
                </span>
              )}
            </div>
            {(canInvite || onCloseMobile) && (
              <div className="flex items-center gap-1 shrink-0 ml-1.5">
                {canInvite && (
                  <button
                    type="button"
                    onClick={() => {
                      onCloseMobile?.();
                      onOpenInvite();
                    }}
                    title="Invite People"
                    aria-label="Invite People"
                    className="h-6 w-6 rounded-lg border border-cyan-500/30 bg-[#0c1624]/80 hover:border-cyan-400 text-cyan-300/80 hover:text-white flex items-center justify-center text-xs transition-colors cursor-pointer shadow-sm"
                  >
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                      <circle cx="9" cy="7" r="4" />
                      <line x1="19" x2="19" y1="8" y2="14" />
                      <line x1="22" x2="16" y1="11" y2="11" />
                    </svg>
                  </button>
                )}
                {onCloseMobile && (
                  <button
                    type="button"
                    onClick={() => {
                      onCloseMobile();
                    }}
                    title="Close navigation"
                    aria-label="Close navigation"
                    className="md:hidden h-6 w-6 rounded-lg border border-cyan-500/30 bg-[#0c1624]/80 text-cyan-300/80 hover:text-white flex items-center justify-center text-xs transition-colors cursor-pointer shadow-sm"
                  >
                    ✕
                  </button>
                )}
              </div>
            )}
          </div>

          {guild?.description && (
            <div className="relative z-10 text-[10px] text-white/85 line-clamp-1 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)] mt-auto pt-2">
              {guild.description}
            </div>
          )}
        </div>
      </div>

      {/* Cmd+K Search Launcher + Personal Channel View Toggle */}
      <div className="p-2.5 border-b border-cyan-500/20 theme-divider flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            onCloseMobile?.();
            onOpenCommandPalette();
          }}
          className="flex-1 min-w-0 flex items-center justify-between rounded-xl border border-cyan-400/45 bg-[#071019]/90 hover:border-cyan-300 glow-cyan px-3 py-1.5 text-xs text-slate-300 transition-all cursor-pointer"
        >
          <span className="truncate">Search or run command…</span>
          <kbd className="hidden md:inline-block rounded-md border border-cyan-500/35 bg-[#0e1b2a] px-1.5 py-0.5 font-mono text-[10px] text-cyan-200 shrink-0 ml-1.5">
            Ctrl K
          </kbd>
        </button>
        <button
          type="button"
          onClick={() => {
            setCustomizeView((v) => !v);
            setCustomizeCollapsed({});
          }}
          title={
            customizeView
              ? 'Finish customizing your channel view'
              : 'Customize your channel view (hide & reorder)'
          }
          aria-label="Customize your channel view"
          aria-pressed={customizeView}
          className={`relative h-[30px] w-[30px] shrink-0 rounded-xl border flex items-center justify-center transition-all cursor-pointer ${
            customizeView
              ? 'border-cyan-400 bg-cyan-500/25 text-cyan-100 glow-cyan'
              : hasCustomChannelView
                ? 'border-cyan-400/50 bg-[#0b1826] text-cyan-300 hover:border-cyan-300 hover:text-white'
                : 'border-cyan-500/30 bg-[#071019]/90 text-[#8ba1bd] hover:border-cyan-400/60 hover:text-white'
          }`}
        >
          <svg
            className="w-3.5 h-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="4" x2="20" y1="6" y2="6" />
            <circle cx="9" cy="6" r="2" />
            <line x1="4" x2="20" y1="12" y2="12" />
            <circle cx="15" cy="12" r="2" />
            <line x1="4" x2="20" y1="18" y2="18" />
            <circle cx="10" cy="18" r="2" />
          </svg>
          {hasCustomChannelView && !customizeView && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-cyan-400 ring-1 ring-[#080e17]"
            />
          )}
        </button>
      </div>

      {/* Channel & DM directory */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden px-2.5 py-3 space-y-4">
        {customizeView && (
          <div className="rounded-xl border border-cyan-400/40 bg-cyan-950/35 px-2.5 py-2 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-cyan-200">Your Channel View</div>
                <div className="text-[10px] text-[#8ba1bd] leading-snug mt-0.5">
                  Hide or reorder categories &amp; channels for your own sidebar.
                  {canManageChannels ? ' Admins can also add, rename, or delete categories here.' : ''}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-1.5">
              {hasCustomChannelView && (
                <button
                  type="button"
                  onClick={() => void resetChannelPreferences()}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 px-2 py-1 text-[10px] font-medium text-amber-200 transition-colors cursor-pointer"
                >
                  Reset Default
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setCustomizeView(false);
                  setCustomizeCollapsed({});
                  setEditingCatId(null);
                  setIsAddingCat(false);
                  setNewCatName('');
                }}
                className="rounded-lg bg-cyan-500/25 hover:bg-cyan-500/35 border border-cyan-400/50 px-2.5 py-1 text-[10px] font-semibold text-cyan-100 transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {orderedCategories.map((cat, catIndex) => {
          const isCatHidden = Boolean(userCategoryPreferences[cat.id]?.hidden);
          if (!customizeView && isCatHidden) {
            return null;
          }

          const allCatChannels = getSortedCategoryChannels(cat.id);
          const catChannels = customizeView
            ? allCatChannels
            : allCatChannels.filter((c) => !userChannelPreferences[c.id]?.hidden);
          const isClosed = customizeView
            ? customizeCollapsed[cat.id] === true
            : collapsed[cat.id] === true;
          const isEditing = editingCatId === cat.id;
          const isDraggingCat = draggedCategoryId === cat.id;
          const isCatDropBefore =
            categoryDropTarget?.categoryId === cat.id && categoryDropTarget.position === 'before';
          const isCatDropAfter =
            categoryDropTarget?.categoryId === cat.id && categoryDropTarget.position === 'after';
          const catDropIndicatorClass = isCatDropBefore
            ? 'before:content-[""] before:absolute before:left-1 before:right-1 before:-top-1 before:h-0.5 before:rounded-full before:bg-purple-400 before:shadow-[0_0_8px_rgba(192,132,252,0.9)]'
            : isCatDropAfter
              ? 'after:content-[""] after:absolute after:left-1 after:right-1 after:-bottom-1 after:h-0.5 after:rounded-full after:bg-purple-400 after:shadow-[0_0_8px_rgba(192,132,252,0.9)]'
              : '';

          return (
            <div
              key={cat.id}
              onDragOver={(e: DragEvent<HTMLDivElement>) => {
                if (!draggedCategoryId || draggedCategoryId === cat.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const rect = e.currentTarget.getBoundingClientRect();
                const pos: 'before' | 'after' =
                  e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                if (
                  categoryDropTarget?.categoryId !== cat.id ||
                  categoryDropTarget.position !== pos
                ) {
                  setCategoryDropTarget({ categoryId: cat.id, position: pos });
                }
              }}
              onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setCategoryDropTarget((cur) => (cur?.categoryId === cat.id ? null : cur));
                }
              }}
              onDrop={(e: DragEvent<HTMLDivElement>) => {
                if (!draggedCategoryId) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const pos: 'before' | 'after' =
                  e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                handleDropPersonalCategory(cat.id, pos);
              }}
              className={`group/cat relative space-y-1 transition-opacity ${catDropIndicatorClass} ${
                isDraggingCat ? 'opacity-40' : ''
              }`}
            >
              <div
                draggable={!isEditing}
                onDragStart={(e: DragEvent<HTMLDivElement>) => {
                  if (isEditing) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('application/x-guildly-category', cat.id);
                  e.dataTransfer.setData('text/plain', cat.id);
                  setDraggedChannel(null);
                  setDropTarget(null);
                  setDraggedCategoryId(cat.id);
                }}
                onDragEnd={() => {
                  setDraggedCategoryId(null);
                  setCategoryDropTarget(null);
                }}
                onContextMenu={(e) => {
                  if (isEditing) return;
                  e.preventDefault();
                  setCategoryContextMenu({
                    category: cat,
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
                className={`flex items-center justify-between gap-1 px-1.5 min-h-[26px] rounded-lg ${
                  customizeView
                    ? isCatHidden
                      ? 'border border-dashed border-slate-600/50 bg-[#08101b]/60 py-1 cursor-grab active:cursor-grabbing'
                      : 'border border-purple-500/25 bg-[#0c1423]/80 py-1 cursor-grab active:cursor-grabbing'
                    : 'cursor-grab active:cursor-grabbing'
                }`}
              >
                {isEditing ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveRename(cat.id);
                    }}
                    className="flex items-center gap-1 w-full"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={editingCatName}
                      onChange={(e) => setEditingCatName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setEditingCatId(null);
                      }}
                      className="flex-1 rounded border border-cyan-400/50 bg-[#071019] px-1.5 py-0.5 text-xs text-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={savingCat}
                      className="text-cyan-300 hover:text-white px-1 text-xs cursor-pointer font-bold"
                      title="Save name"
                    >
                      ✓
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCatId(null)}
                      className="text-slate-400 hover:text-white px-1 text-xs cursor-pointer"
                      title="Cancel"
                    >
                      ✕
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        if (customizeView) {
                          setCustomizeCollapsed((s) => ({ ...s, [cat.id]: !isClosed }));
                        } else {
                          setCollapsed((s) => ({ ...s, [cat.id]: !isClosed }));
                        }
                      }}
                      className={`flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest transition-colors cursor-pointer truncate mr-1 min-w-0 flex-1 text-left ${
                        customizeView && isCatHidden
                          ? 'text-slate-500 line-through hover:text-slate-300'
                          : 'text-[#7f95b0] hover:text-cyan-300'
                      }`}
                      title={cat.name}
                    >
                      {customizeView && (
                        <span className="text-slate-500 text-[11px] leading-none shrink-0" aria-hidden="true">
                          ⋮⋮
                        </span>
                      )}
                      <span className="text-[9px] shrink-0">{isClosed ? '▸' : '▾'}</span>
                      <span className="truncate">{cat.name}</span>
                    </button>
                    {customizeView && (
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={catIndex === 0}
                          onClick={() => handleMovePersonalCategory(cat.id, 'up', true)}
                          title="Move category up in your view"
                          aria-label={`Move ${cat.name} category up`}
                          className="h-5 w-5 rounded flex items-center justify-center text-[#8ba1bd] hover:text-cyan-200 hover:bg-cyan-950/50 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 15l7-7 7 7" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          disabled={catIndex === orderedCategories.length - 1}
                          onClick={() => handleMovePersonalCategory(cat.id, 'down', true)}
                          title="Move category down in your view"
                          aria-label={`Move ${cat.name} category down`}
                          className="h-5 w-5 rounded flex items-center justify-center text-[#8ba1bd] hover:text-cyan-200 hover:bg-cyan-950/50 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
                          </svg>
                        </button>
                        {canManageChannels && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                onCloseMobile?.();
                                onOpenNewChannel(cat.id);
                              }}
                              title={`Create channel in ${cat.name}`}
                              aria-label={`Create channel in ${cat.name}`}
                              className="h-5 w-5 rounded flex items-center justify-center text-xs text-[#8ba1bd] hover:text-cyan-300 hover:bg-cyan-950/50 cursor-pointer font-bold"
                            >
                              +
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStartRename(cat)}
                              title={`Rename ${cat.name} category`}
                              aria-label={`Rename ${cat.name} category`}
                              className="h-5 w-5 rounded flex items-center justify-center text-[#8ba1bd] hover:text-cyan-300 hover:bg-cyan-950/50 cursor-pointer"
                            >
                              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                                />
                              </svg>
                            </button>
                            {categories.length > 1 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteCategoryError(null);
                                  setConfirmDeleteCategory(cat);
                                }}
                                title={`Delete ${cat.name} category`}
                                aria-label={`Delete ${cat.name} category`}
                                className="h-5 w-5 rounded flex items-center justify-center text-[#8ba1bd] hover:text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                              >
                                <svg
                                  className="w-3 h-3"
                                  fill="none"
                                  viewBox="0 0 24 24"
                                  stroke="currentColor"
                                  strokeWidth={2}
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                >
                                  <polyline points="3 6 5 6 21 6" />
                                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                  <path d="M10 11v6" />
                                  <path d="M14 11v6" />
                                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                                </svg>
                              </button>
                            )}
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => void setCategoryHidden(cat.id, !isCatHidden)}
                          title={
                            isCatHidden
                              ? `Show ${cat.name} category in your view`
                              : `Hide entire ${cat.name} category from your view`
                          }
                          aria-label={isCatHidden ? `Show ${cat.name} category` : `Hide ${cat.name} category`}
                          className={`h-5 px-1.5 rounded text-[10px] font-medium transition-colors cursor-pointer shrink-0 ${
                            isCatHidden
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35 hover:bg-amber-500/30'
                              : 'bg-cyan-950/50 text-cyan-300 border border-cyan-500/25 hover:bg-cyan-500/20'
                          }`}
                        >
                          {isCatHidden ? 'Hidden' : 'Shown'}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
              {!isClosed && (
                <div className={`space-y-0.5 ${customizeView && isCatHidden ? 'opacity-50' : ''}`}>
                  {catChannels.map((ch, idx) =>
                    renderChannel(ch, {
                      catId: cat.id,
                      index: idx,
                      total: catChannels.length,
                    }),
                  )}
                </div>
              )}
            </div>
          );
        })}

        {customizeView && canManageChannels && (
          <div className="pt-1 px-1">
            {isAddingCat ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCreateCategory();
                }}
                className="flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-[#071019] p-1.5"
              >
                <input
                  type="text"
                  autoFocus
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setIsAddingCat(false);
                      setNewCatName('');
                    }
                  }}
                  placeholder="New category…"
                  className="flex-1 bg-transparent text-xs text-white placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={creatingCat || !newCatName.trim()}
                  className="rounded bg-cyan-600/80 hover:bg-cyan-500 px-2 py-0.5 text-[10px] font-semibold text-white disabled:opacity-50 cursor-pointer"
                >
                  Add
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingCat(false);
                    setNewCatName('');
                  }}
                  className="text-slate-400 hover:text-white px-1 text-xs cursor-pointer"
                >
                  ✕
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setIsAddingCat(true)}
                className="w-full flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-cyan-500/35 bg-[#071019]/70 hover:border-cyan-400/60 hover:bg-cyan-950/30 text-[11px] text-cyan-200 hover:text-white font-semibold transition-colors cursor-pointer py-1.5"
              >
                <span className="text-xs font-bold">+</span>
                <span>Add Category</span>
              </button>
            )}
          </div>
        )}

        {!customizeView && hiddenCategories.length > 0 && (
          <div className="space-y-1 pt-1">
            <button
              type="button"
              onClick={() => setShowHiddenCategories((v) => !v)}
              className="w-full flex items-center justify-between px-1.5 py-1 text-[10px] font-bold uppercase tracking-widest text-[#7f95b0] hover:text-cyan-300 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <span className="text-[9px]">{showHiddenCategories ? '▾' : '▸'}</span>
                <span>Hidden Categories ({hiddenCategories.length})</span>
              </span>
              <span className="text-[10px] font-normal normal-case tracking-normal text-cyan-300/70">
                {showHiddenCategories ? 'Hide' : 'View'}
              </span>
            </button>
            {showHiddenCategories && (
              <div className="space-y-0.5">
                {hiddenCategories.map((cat) => {
                  const catChs = getSortedCategoryChannels(cat.id);
                  const catMentions = catChs.reduce(
                    (acc, ch) => acc + (ch.id === activeChannelId ? 0 : (unreadMentions[ch.id] ?? 0)),
                    0,
                  );
                  const catUnread = catChs.some((ch) => ch.id !== activeChannelId && unread[ch.id]);
                  return (
                    <div
                      key={cat.id}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setCategoryContextMenu({
                          category: cat,
                          x: e.clientX,
                          y: e.clientY,
                        });
                      }}
                      className="group flex items-center justify-between gap-1.5 rounded-xl px-2.5 py-1.5 text-xs text-slate-500 hover:bg-cyan-950/20 hover:text-slate-300 border border-transparent transition-all"
                    >
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <span className="truncate font-semibold uppercase tracking-wider text-[10px]">
                          {cat.name}
                        </span>
                        <span className="text-[10px] text-slate-600 shrink-0">
                          ({catChs.length})
                        </span>
                        {catMentions > 0 ? (
                          <span className="rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shrink-0">
                            @{catMentions}
                          </span>
                        ) : catUnread ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-cyan-400/80 shrink-0" />
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => void setCategoryHidden(cat.id, false)}
                        title={`Restore ${cat.name} category to your view`}
                        className="rounded-md border border-cyan-500/30 bg-[#0d1928] hover:bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300 hover:text-white transition-colors cursor-pointer shrink-0"
                      >
                        Show
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {!customizeView && hiddenGuildChannels.length > 0 && (
          <div className="space-y-1 pt-1">
            <button
              type="button"
              onClick={() => setShowHiddenChannels((v) => !v)}
              className="w-full flex items-center justify-between px-1.5 py-1 text-[10px] font-bold uppercase tracking-widest text-[#7f95b0] hover:text-cyan-300 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <span className="text-[9px]">{showHiddenChannels ? '▾' : '▸'}</span>
                <span>Hidden Channels ({hiddenGuildChannels.length})</span>
              </span>
              <span className="text-[10px] font-normal normal-case tracking-normal text-cyan-300/70">
                {showHiddenChannels ? 'Hide' : 'View'}
              </span>
            </button>
            {showHiddenChannels && (
              <div className="space-y-0.5">
                {hiddenGuildChannels.map((ch) => {
                  const isActive = ch.id === activeChannelId;
                  const isUnread = unread[ch.id] && !isActive;
                  const mentions = !isActive ? (unreadMentions[ch.id] ?? 0) : 0;
                  return (
                    <div
                      key={ch.id}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ channel: ch, x: e.clientX, y: e.clientY });
                      }}
                      className={`group flex items-center justify-between gap-1.5 rounded-xl px-2.5 py-1.5 text-xs transition-all ${
                        isActive
                          ? 'bg-cyan-950/60 text-white border border-cyan-400/40'
                          : 'text-slate-500 hover:bg-cyan-950/20 hover:text-slate-300 border border-transparent'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleChannelClick(ch)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer opacity-75 group-hover:opacity-100"
                      >
                        {channelGlyph(ch.type, isActive)}
                        <span className="truncate">{ch.name}</span>
                        {mentions > 0 ? (
                          <span className="rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shrink-0">
                            @{mentions}
                          </span>
                        ) : isUnread ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-cyan-400/80 shrink-0" />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        onClick={() => void setChannelHidden(ch.id, false)}
                        title="Restore channel to your view"
                        className="rounded-md border border-cyan-500/30 bg-[#0d1928] hover:bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300 hover:text-white transition-colors cursor-pointer shrink-0"
                      >
                        Show
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Direct Messages Section */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-1.5">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-[#7f95b0]">
              <span className="text-[9px]">▾</span>
              <span>Direct Messages</span>
            </span>
            <button
              type="button"
              onClick={() => {
                onCloseMobile?.();
                onOpenDm();
              }}
              title="New Direct Message"
              className="text-xs text-[#7f95b0] hover:text-cyan-300 px-1 cursor-pointer"
            >
              +
            </button>
          </div>
          <div className="space-y-0.5">
            {dmChannels.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile?.();
                  onOpenDm();
                }}
                className="w-full rounded-xl px-2.5 py-1.5 text-left text-xs text-[#7f95b0] hover:bg-cyan-950/25 hover:text-cyan-200 transition-colors cursor-pointer"
              >
                + Start a conversation…
              </button>
            ) : (
              dmChannels.map((dm) => {
                const isActive = dm.id === activeChannelId;
                const isUnread = unread[dm.id] && !isActive;
                const mentions = !isActive ? (unreadMentions[dm.id] ?? 0) : 0;
                const peerStatus = dmPeerStatus(dm);
                const dmNotifSetting = channelNotifications[dm.id];
                const isDmMuted = isChannelMuteActive(dmNotifSetting);
                return (
                  <div
                    key={dm.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ channel: dm, x: e.clientX, y: e.clientY });
                    }}
                    className={`group flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs transition-all ${
                      isActive
                        ? 'bg-gradient-to-r from-cyan-950/70 via-indigo-950/60 to-transparent text-white font-semibold border border-cyan-400/45 glow-cyan'
                        : `${
                            isDmMuted ? 'opacity-55 ' : ''
                          }text-[#9ab0c7] hover:bg-cyan-950/25 hover:text-white border border-transparent`
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveChannel(dm.id);
                        requestComposerFocus();
                        onCloseMobile?.();
                      }}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {peerStatus ? (
                        <span className={`h-2 w-2 rounded-full shrink-0 ${STATUS_DOT[peerStatus]}`} />
                      ) : (
                        channelGlyph(dm.type, isActive)
                      )}
                      <span className="truncate">{dmDisplayName(dm)}</span>
                      {isDmMuted && (
                        <span
                          title={`Muted (${formatMuteRemaining(dmNotifSetting?.mutedUntil ?? null)})`}
                          className="text-amber-400/75 shrink-0 inline-flex items-center"
                        >
                          <svg
                            className="w-3 h-3"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
                            <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
                            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                            <line x1="2" x2="22" y1="2" y2="22" />
                          </svg>
                        </span>
                      )}
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      {mentions > 0 ? (
                        <span className="rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shadow-xs">
                          {mentions}
                        </span>
                      ) : isUnread ? (
                        <span className="h-2 w-2 rounded-full bg-cyan-400 shrink-0" />
                      ) : null}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setContextMenu({ channel: dm, x: rect.left, y: rect.bottom + 4 });
                        }}
                        title="DM notifications & options"
                        aria-label={`Options for ${dmDisplayName(dm)}`}
                        className="md:hidden h-5 w-5 rounded text-[#8ba1bd] hover:text-white flex items-center justify-center text-xs cursor-pointer"
                      >
                        ⋯
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteDm(dm);
                        }}
                        title="Delete DM conversation"
                        className="opacity-100 md:opacity-0 md:group-hover:opacity-100 rounded px-1 text-[11px] text-[#6e778c] hover:text-rose-400 transition-opacity cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Connected Voice Room Mini Bar */}
      {connectedVoiceChannelId && (
        <div className="border-t border-cyan-500/25 theme-divider bg-[#07131e]/95 px-2.5 py-2 flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => {
              setActiveChannel(connectedVoiceChannelId);
              onCloseMobile?.();
            }}
            className="w-full flex items-center justify-between gap-2 rounded-lg px-1 py-0.5 hover:bg-cyan-950/30 transition-colors text-left cursor-pointer"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-400 min-w-0">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <span className="truncate">
                Voice Connected · #{channels.find((c) => c.id === connectedVoiceChannelId)?.name ?? 'stage'}
              </span>
            </div>
            <span className="text-[10px] text-cyan-200/60 shrink-0 whitespace-nowrap">
              Open Stage →
            </span>
          </button>

          <div className="grid grid-cols-6 gap-1.5">
            <button
              type="button"
              disabled={!canSpeakVoice || voiceServerMuted}
              onClick={() => void voiceController.toggleMute()}
              title={
                voiceServerMuted
                  ? 'Server-muted by Stage Host'
                  : voiceMuted
                    ? 'Unmute Mic'
                    : 'Mute Mic'
              }
              aria-label={voiceMuted || voiceServerMuted ? 'Unmute Mic' : 'Mute Mic'}
              className={`h-8 w-full rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-all ${
                voiceMuted || voiceServerMuted
                  ? 'border-rose-500/40 bg-rose-500/20 text-rose-300'
                  : 'border-cyan-500/30 bg-[#0e1b2a] text-white hover:bg-cyan-950/50'
              }`}
            >
              {voiceMuted || voiceServerMuted ? (
                <svg
                  className="w-4 h-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="2" x2="22" y1="2" y2="22" />
                  <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
                  <path d="M5 10v2a7 7 0 0 0 12 5" />
                  <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
                  <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
                  <line x1="12" x2="12" y1="19" y2="22" />
                </svg>
              ) : (
                <svg
                  className="w-4 h-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" x2="12" y1="19" y2="22" />
                </svg>
              )}
            </button>
            <button
              type="button"
              onClick={() => void voiceController.toggleDeafen()}
              title={voiceDeafened ? 'Undeafen' : 'Deafen'}
              aria-label={voiceDeafened ? 'Undeafen' : 'Deafen'}
              className={`h-8 w-full rounded-xl border flex items-center justify-center cursor-pointer transition-all ${
                voiceDeafened
                  ? 'border-rose-500/40 bg-rose-500/20 text-rose-300'
                  : 'border-cyan-500/30 bg-[#0e1b2a] text-white hover:bg-cyan-950/50'
              }`}
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />
                {voiceDeafened && <line x1="2" x2="22" y1="2" y2="22" />}
              </svg>
            </button>
            <button
              type="button"
              disabled={!canStreamVideo}
              onClick={() => void voiceController.toggleCamera()}
              title={voiceVideoEnabled ? 'Stop Camera' : 'Turn On Camera'}
              aria-label={voiceVideoEnabled ? 'Stop Camera' : 'Turn On Camera'}
              className={`h-8 w-full rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-all ${
                voiceVideoEnabled
                  ? 'border-indigo-500/50 bg-indigo-500/20 text-indigo-200'
                  : 'border-cyan-500/30 bg-[#0e1b2a] text-white hover:bg-cyan-950/50'
              }`}
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" />
                <rect x="2" y="6" width="14" height="12" rx="2" />
              </svg>
            </button>
            <button
              type="button"
              disabled={!canStreamVideo}
              onClick={() => void voiceController.toggleScreenShare()}
              title={voiceScreenSharing ? 'Stop Screen Share' : 'Share Screen'}
              aria-label={voiceScreenSharing ? 'Stop Screen Share' : 'Share Screen'}
              className={`h-8 w-full rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-all ${
                voiceScreenSharing
                  ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                  : 'border-cyan-500/30 bg-[#0e1b2a] text-white hover:bg-cyan-950/50'
              }`}
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="2" y="3" width="20" height="14" rx="2" />
                <line x1="8" x2="16" y1="21" y2="21" />
                <line x1="12" x2="12" y1="17" y2="21" />
                <path d="m9 10 3-3 3 3" />
                <path d="M12 7v6" />
              </svg>
            </button>
            <button
              type="button"
              data-soundboard-trigger="true"
              onClick={() => {
                if (typeof window !== 'undefined' && window.innerWidth < 768 && !soundboardOpen) {
                  onCloseMobile?.();
                }
                setSoundboardOpen(!soundboardOpen);
              }}
              title={soundboardOpen ? 'Close Soundboard' : 'Open Soundboard'}
              aria-label={soundboardOpen ? 'Close Soundboard' : 'Open Soundboard'}
              className={`h-8 w-full rounded-xl border flex items-center justify-center cursor-pointer transition-all ${
                soundboardOpen
                  ? 'border-indigo-500/60 bg-indigo-600/30 text-indigo-200'
                  : 'border-cyan-500/30 bg-[#0e1b2a] text-white hover:bg-cyan-950/50'
              }`}
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => voiceController.leaveRoom()}
              title="Disconnect from Voice"
              aria-label="Disconnect from Voice"
              className="h-8 w-full rounded-xl border border-rose-500/50 bg-rose-600/85 hover:bg-rose-500 flex items-center justify-center text-white shadow-xs cursor-pointer transition-all"
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91" />
                <line x1="22" x2="2" y1="2" y2="22" />
              </svg>
            </button>
          </div>
          {currentVoiceMusic?.currentTrack && (
            <div className="w-full flex items-center justify-between gap-1.5 rounded-lg bg-cyan-950/40 border border-cyan-500/25 px-2 py-1 text-[11px] text-cyan-200">
              <span className="truncate flex items-center gap-1 min-w-0">
                <span>🎵</span>
                <span className="truncate font-medium">{currentVoiceMusic.currentTrack.title}</span>
              </span>
              <span className="text-[10px] text-cyan-300 font-mono shrink-0">
                {currentVoiceMusic.status === 'playing' ? '▶' : '⏸'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* User Banner & Profile Footer */}
      {self && (
        <div className="relative border-t border-cyan-500/20 theme-divider bg-[#060b12]/95">
          {/* Status Popup Menu (Pops up directly above the banner) */}
          {statusMenu && (
            <div
              ref={statusMenuRef}
              className="absolute bottom-full mb-2 left-2.5 right-2.5 rounded-2xl border border-cyan-500/35 bg-[#0b1420]/95 backdrop-blur-xl p-1.5 shadow-2xl glow-cyan space-y-1 z-40"
            >
              {(['online', 'idle', 'dnd'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    onChangeStatus(st);
                    setStatusMenu(false);
                  }}
                  className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-white hover:bg-cyan-950/40 cursor-pointer"
                >
                  <span className={`h-2 w-2 rounded-full ${STATUS_DOT[st]}`} />
                  <span className="capitalize">{st === 'dnd' ? 'Do Not Disturb' : st}</span>
                </button>
              ))}
              <div className="border-t border-cyan-500/20 my-1" />
              <button
                type="button"
                onClick={() => {
                  setStatusMenu(false);
                  onCloseMobile?.();
                  onOpenHelp();
                }}
                className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-white hover:bg-cyan-950/40 cursor-pointer"
              >
                <span>Help &amp; Reference</span>
                <span className="text-[10px] font-bold text-cyan-300">?</span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-rose-400 hover:bg-rose-500/15 cursor-pointer"
              >
                <span>Sign Out</span>
              </button>
            </div>
          )}

          {/* Unified Full-Bleed Banner Container */}
          <div className="relative h-28 w-full bg-gradient-to-r from-[#071320] via-[#0b1929] to-[#08121f] overflow-hidden">
            {/* Full-bleed Banner Background */}
            <img
              src={self.bannerUrl || '/default-banner.svg'}
              alt={`${self.displayName}'s banner`}
              className="absolute inset-0 h-full w-full object-cover"
            />

            {/* Subtle Gradient Vignette so the bottom-left text & avatar pop against any artwork */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/10 pointer-events-none" />

            {/* Bottom Left Quadrant: Profile Picture & Name Overlay (Transparent Background, Clickable) */}
            <button
              ref={statusTriggerRef}
              type="button"
              onClick={() => setStatusMenu((v) => !v)}
              title="Click to change status"
              className="absolute bottom-2 left-2 max-w-[calc(100%-52px)] flex items-center gap-2.5 rounded-xl p-1 bg-transparent hover:bg-black/30 backdrop-blur-none hover:backdrop-blur-xs transition-colors text-left cursor-pointer group z-10"
            >
              <div className="relative shrink-0">
                <div className="h-9 w-9 rounded-full overflow-hidden bg-transparent ring-2 ring-pink-500/80 glow-magenta flex items-center justify-center text-xs font-bold text-pink-200">
                  {self.avatarUrl ? (
                    <img src={self.avatarUrl} alt={self.displayName} className="h-full w-full object-cover" />
                  ) : (
                    self.displayName.slice(0, 2).toUpperCase()
                  )}
                </div>
                <span
                  className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#060b12] ${STATUS_DOT[myStatus]}`}
                />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)] truncate">
                    {self.displayName}
                  </span>
                  {self.isInstanceAdmin && (
                    <span className="rounded bg-rose-500/35 border border-rose-500/50 px-1.5 py-0.2 text-[9px] font-bold tracking-wider text-rose-200 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]">
                      OWNER
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[#c2d3e8] drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] truncate">
                  @{self.username}
                </div>
              </div>
            </button>

            {/* Bottom Right: Settings Button */}
            <button
              type="button"
              onClick={() => {
                setStatusMenu(false);
                onCloseMobile?.();
                onOpenSettings('profile');
              }}
              title="Settings"
              aria-label="Settings"
              className="absolute bottom-2.5 right-2.5 z-10 h-7 w-7 rounded-lg border border-cyan-500/30 bg-[#0c1624]/80 hover:border-cyan-400 text-cyan-300/80 hover:text-white flex items-center justify-center text-xs transition-colors cursor-pointer shadow-sm"
            >
              ⚙️
            </button>
          </div>
        </div>
      )}

      {/* Delete Category Confirmation Modal */}
      {confirmDeleteCategory && (() => {
        const channelsInCat = guildChannels.filter((c) => c.categoryId === confirmDeleteCategory.id);
        const fallbackCat = categories.find((c) => c.id !== confirmDeleteCategory.id);
        return (
          <ModalBackdrop
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClose={() => !deletingCategory && setConfirmDeleteCategory(null)}
          >
            <div
              className="w-full max-w-md rounded-2xl border border-cyan-500/35 bg-[#0b1320] p-5 shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div>
                <h3 className="text-sm font-semibold text-white">Delete Category?</h3>
                <p className="mt-1.5 text-xs text-[#8b95a7] leading-relaxed">
                  {channelsInCat.length > 0 ? (
                    <>
                      Are you sure you want to delete the{' '}
                      <strong className="text-white">{confirmDeleteCategory.name}</strong> category?
                      Its{' '}
                      <strong className="text-white">
                        {channelsInCat.length} {channelsInCat.length === 1 ? 'channel' : 'channels'}
                      </strong>{' '}
                      will be moved to{' '}
                      <strong className="text-cyan-200">{fallbackCat?.name ?? 'another category'}</strong>.
                      No channels or messages will be deleted.
                    </>
                  ) : (
                    <>
                      Are you sure you want to permanently remove the empty category{' '}
                      <strong className="text-white">{confirmDeleteCategory.name}</strong>?
                    </>
                  )}
                </p>
                {deleteCategoryError && (
                  <div className="mt-2.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                    {deleteCategoryError}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={deletingCategory}
                  onClick={() => setConfirmDeleteCategory(null)}
                  className="rounded-lg border border-cyan-500/30 bg-[#121e2e] hover:bg-[#1a2b42] px-3 py-1.5 text-xs text-[#e6e9f0] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingCategory}
                  onClick={() => void handleConfirmDeleteCategory()}
                  className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  {deletingCategory ? 'Deleting…' : 'Delete Category'}
                </button>
              </div>
            </div>
          </ModalBackdrop>
        );
      })()}

      {/* Category Context Menu */}
      {categoryContextMenu && (() => {
        const { category, x, y } = categoryContextMenu;
        const isCatHidden = Boolean(userCategoryPreferences[category.id]?.hidden);
        const visibleCats = orderedCategories.filter(
          (c) => !userCategoryPreferences[c.id]?.hidden,
        );
        const visibleCatIdx = visibleCats.findIndex((c) => c.id === category.id);
        const canMoveCatUp = !isCatHidden && visibleCatIdx > 0;
        const canMoveCatDown =
          !isCatHidden && visibleCatIdx >= 0 && visibleCatIdx < visibleCats.length - 1;
        const clampedX =
          typeof window !== 'undefined' ? Math.min(Math.max(12, x), window.innerWidth - 236) : x;
        const clampedY =
          typeof window !== 'undefined' ? Math.min(Math.max(12, y), window.innerHeight - 280) : y;
        return (
          <div
            ref={categoryMenuRef}
            role="menu"
            aria-label={`Category options for ${category.name}`}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ position: 'fixed', left: clampedX, top: clampedY }}
            className="z-[70] w-56 rounded-2xl border border-cyan-500/35 bg-[#0b1420]/96 backdrop-blur-xl p-2 shadow-2xl glow-cyan text-left select-none"
          >
            <div className="px-2.5 py-1.5 border-b border-cyan-500/20 mb-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300/80">
                Category
              </div>
              <div className="text-xs font-semibold text-white truncate mt-0.5">{category.name}</div>
            </div>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void setCategoryHidden(category.id, !isCatHidden);
                setCategoryContextMenu(null);
              }}
              className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 hover:text-white transition-colors cursor-pointer"
            >
              <span>{isCatHidden ? 'Show Category in My View' : 'Hide Category from My View'}</span>
              <span aria-hidden="true" className="text-[11px]">
                {isCatHidden ? '👁' : '🙈'}
              </span>
            </button>

            {!isCatHidden && orderedCategories.length > 1 && (
              <div className="flex items-center gap-1 px-1 pt-1">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canMoveCatUp}
                  onClick={() => {
                    setCategoryContextMenu(null);
                    handleMovePersonalCategory(category.id, 'up', false);
                  }}
                  className="flex-1 flex items-center justify-center gap-1 rounded-lg border border-cyan-500/25 bg-[#0e1b2a] hover:bg-cyan-950/50 disabled:opacity-35 disabled:cursor-not-allowed py-1 text-[10px] font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
                >
                  <span>↑</span>
                  <span>Move Up</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canMoveCatDown}
                  onClick={() => {
                    setCategoryContextMenu(null);
                    handleMovePersonalCategory(category.id, 'down', false);
                  }}
                  className="flex-1 flex items-center justify-center gap-1 rounded-lg border border-cyan-500/25 bg-[#0e1b2a] hover:bg-cyan-950/50 disabled:opacity-35 disabled:cursor-not-allowed py-1 text-[10px] font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
                >
                  <span>↓</span>
                  <span>Move Down</span>
                </button>
              </div>
            )}

            {canManageChannels && (
              <>
                <div className="my-1.5 border-t border-cyan-500/20" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCategoryContextMenu(null);
                    onCloseMobile?.();
                    onOpenNewChannel(category.id);
                  }}
                  className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-slate-200 hover:bg-cyan-500/20 hover:text-white transition-colors cursor-pointer"
                >
                  <span>Create Channel</span>
                  <span className="text-xs font-bold text-cyan-300">+</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCategoryContextMenu(null);
                    handleStartRename(category);
                  }}
                  className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-slate-200 hover:bg-cyan-500/20 hover:text-white transition-colors cursor-pointer"
                >
                  <span>Rename Category</span>
                  <span aria-hidden="true" className="text-[11px]">✏️</span>
                </button>
                {categories.length > 1 && (
                  <>
                    <div className="my-1.5 border-t border-cyan-500/20" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCategoryContextMenu(null);
                        setDeleteCategoryError(null);
                        setConfirmDeleteCategory(category);
                      }}
                      className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 hover:text-rose-200 transition-colors cursor-pointer"
                    >
                      <span>Delete Category</span>
                      <span aria-hidden="true" className="text-[11px]">🗑️</span>
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        );
      })()}

      {/* Voice Participant Context Menu */}
      {voiceParticipantMenu && (() => {
        const sourceChannel = channels.find((c) => c.id === voiceParticipantMenu.channelId);
        const vp = voiceStates.find(
          (v) => v.userId === voiceParticipantMenu.userId && v.channelId === voiceParticipantMenu.channelId,
        );
        if (!sourceChannel || !vp) return null;

        const targetMember = members[vp.userId];
        const displayName = targetMember?.nickname ?? targetMember?.user.displayName ?? 'Member';
        const movableTargets = getMovableVoiceTargets(sourceChannel, vp.userId);
        const canModerateRow =
          isChannelManager(sourceChannel, self?.id, permissions) && vp.userId !== self?.id;
        if (movableTargets.length === 0 && !canModerateRow) return null;

        const menuWidth = 224;
        const estimatedHeight = 80 + movableTargets.length * 30 + (canModerateRow ? 72 : 0);
        const left =
          typeof window !== 'undefined'
            ? Math.max(8, Math.min(voiceParticipantMenu.x, window.innerWidth - menuWidth - 8))
            : voiceParticipantMenu.x;
        const top =
          typeof window !== 'undefined'
            ? Math.max(8, Math.min(voiceParticipantMenu.y, window.innerHeight - estimatedHeight - 8))
            : voiceParticipantMenu.y;

        return (
          <div
            ref={voiceParticipantMenuRef}
            role="menu"
            style={{ left, top, width: menuWidth }}
            className="fixed z-50 rounded-2xl border border-cyan-500/35 bg-[#0b1320]/98 p-1.5 shadow-2xl backdrop-blur-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-cyan-300/75 truncate">
              {displayName}
            </div>
            {movableTargets.length > 0 && (
              <>
                <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-medium text-[#7e96b3]">
                  Move to Voice Channel
                </div>
                <div className="max-h-48 overflow-y-auto space-y-0.5">
                  {movableTargets.map((dest) => (
                    <button
                      key={dest.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        voiceController.moveParticipant(sourceChannel.id, vp.userId, dest.id);
                        setVoiceParticipantMenu(null);
                      }}
                      className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 hover:bg-emerald-500/20 hover:text-emerald-200 transition-colors cursor-pointer text-left"
                    >
                      {channelGlyph(dest.type, false)}
                      <span className="truncate flex-1">{dest.name}</span>
                      {dest.isPrivate && (
                        <span className="text-[10px] text-cyan-300/70 shrink-0">🔒</span>
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
            {canModerateRow && (
              <>
                {movableTargets.length > 0 && (
                  <div className="my-1.5 border-t border-cyan-500/20" />
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    voiceController.moderateParticipant(
                      sourceChannel.id,
                      vp.userId,
                      vp.serverMuted ? 'server_unmute' : 'server_mute',
                    );
                    setVoiceParticipantMenu(null);
                  }}
                  className={`w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs transition-colors cursor-pointer text-left ${
                    vp.serverMuted
                      ? 'text-emerald-300 hover:bg-emerald-500/15'
                      : 'text-amber-300 hover:bg-amber-500/15'
                  }`}
                >
                  <span>{vp.serverMuted ? '🔊' : '🔇'}</span>
                  <span>{vp.serverMuted ? 'Server Unmute' : 'Server Mute'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    voiceController.moderateParticipant(sourceChannel.id, vp.userId, 'disconnect');
                    setVoiceParticipantMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20 transition-colors cursor-pointer text-left"
                >
                  <span>☎️</span>
                  <span>Disconnect</span>
                </button>
              </>
            )}
          </div>
        );
      })()}

      {/* Delete DM Confirmation Modal */}
      {confirmDeleteDm && (
        <ModalBackdrop
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
          onClose={() => !deletingDm && !leavingDm && setConfirmDeleteDm(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-cyan-500/35 bg-[#0b1320] p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-sm font-semibold text-white">
                {confirmDeleteDm.type === 'GROUP_DM'
                  ? 'Delete Group DM?'
                  : 'Delete DM Conversation?'}
              </h3>
              <p className="mt-1.5 text-xs text-[#8b95a7] leading-relaxed">
                {confirmDeleteDm.type === 'GROUP_DM' ? (
                  <>
                    Choose how to remove{' '}
                    <strong className="text-white">{dmDisplayName(confirmDeleteDm)}</strong>:
                    {' '}<strong>Delete DM</strong> clears your history and hides the chat (new messages will reopen it), while{' '}
                    <strong>Delete &amp; Leave Group</strong> also removes you from the group chat.
                  </>
                ) : (
                  <>
                    Are you sure you want to remove the direct message conversation with{' '}
                    <strong className="text-white">{dmDisplayName(confirmDeleteDm)}</strong> from your
                    list and clear its message history for you? Other participants will keep their copy.
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingDm || leavingDm}
                onClick={() => setConfirmDeleteDm(null)}
                className="rounded-lg border border-cyan-500/30 bg-[#121e2e] hover:bg-[#1a2b42] px-3 py-1.5 text-xs text-[#e6e9f0] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingDm || leavingDm}
                onClick={async () => {
                  setDeletingDm(true);
                  try {
                    await api.del(`/api/dms/${confirmDeleteDm.id}`);
                    setConfirmDeleteDm(null);
                  } finally {
                    setDeletingDm(false);
                  }
                }}
                className={
                  confirmDeleteDm.type === 'GROUP_DM'
                    ? 'rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/30 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-rose-200 cursor-pointer'
                    : 'rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer'
                }
              >
                {deletingDm ? 'Deleting…' : 'Delete DM'}
              </button>
              {confirmDeleteDm.type === 'GROUP_DM' && (
                <button
                  type="button"
                  disabled={deletingDm || leavingDm}
                  onClick={async () => {
                    setLeavingDm(true);
                    try {
                      await api.del(`/api/dms/${confirmDeleteDm.id}?leave=true`);
                      setConfirmDeleteDm(null);
                    } finally {
                      setLeavingDm(false);
                    }
                  }}
                  className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  {leavingDm ? 'Leaving…' : 'Delete & Leave Group'}
                </button>
              )}
            </div>
          </div>
        </ModalBackdrop>
      )}

      {contextMenu && (() => {
        const ch = contextMenu.channel;
        const isGuildChannel = ch.type !== 'DM' && ch.type !== 'GROUP_DM';
        const catInfo = isGuildChannel ? findChannelCategory(ch) : null;
        const visibleInCat = catInfo
          ? getSortedCategoryChannels(catInfo.catId).filter(
              (c) => !userChannelPreferences[c.id]?.hidden,
            )
          : [];
        const visibleIdx = visibleInCat.findIndex((c) => c.id === ch.id);
        return (
          <ChannelNotificationMenu
            channel={ch}
            open
            position={{ x: contextMenu.x, y: contextMenu.y }}
            onClose={() => setContextMenu(null)}
            onRenameGroupDm={(c) => setRenamingGroupDm(c)}
            onDeleteDm={(c) => setConfirmDeleteDm(c)}
            onMoveChannelUp={
              catInfo
                ? (c) => handleMovePersonalChannel(catInfo.catId, c.id, 'up', false)
                : undefined
            }
            onMoveChannelDown={
              catInfo
                ? (c) => handleMovePersonalChannel(catInfo.catId, c.id, 'down', false)
                : undefined
            }
            canMoveUp={visibleIdx > 0}
            canMoveDown={visibleIdx >= 0 && visibleIdx < visibleInCat.length - 1}
          />
        );
      })()}

      <RenameGroupDmModal
        channel={renamingGroupDm}
        onClose={() => setRenamingGroupDm(null)}
      />
      </aside>
    </>
  );
}
