'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  compareRolesByPriority,
  hasPermission,
  Permissions,
  type ChannelDTO,
  type MemberDTO,
  type MessageDTO,
  type PresenceStatus,
} from '@guildly/shared';
import { canMemberAccessChannel } from '@/lib/channel-access';
import { api, ApiError } from '@/lib/api';
import { requestComposerFocus } from '@/lib/composer-focus';
import { useGuildStore } from '@/stores/guild-store';
import { useEntrySoundStore } from '@/stores/entry-sound-store';
import { useVoiceMediaStore } from '@/lib/webrtc-manager';

const DEFAULT_VOLUME = 100;
const MIN_VOLUME = 0;
const MAX_VOLUME = 200;
import { MarkdownContent } from '@/components/chat/markdown';
import { AddDmMembersModal } from '@/components/modals/dm-modal';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';

const STATUS_DOT: Record<PresenceStatus, string> = {
  online: 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]',
  idle: 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]',
  dnd: 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.9)]',
  offline: 'bg-slate-600',
};

const STATUS_LABEL: Record<PresenceStatus, string> = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do Not Disturb',
  offline: 'Offline',
};

function formatRelativeTime(iso: string) {
  try {
    const diff = Date.now() - new Date(iso).getTime();
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return 'Just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.floor(hr / 24)}d ago`;
  } catch {
    return '';
  }
}

export type ContextPanelTab = 'members' | 'pins' | 'notifications';

function MemberVolumeControl({
  label,
  icon,
  mutedIcon,
  value,
  onChange,
  onToggleMute,
  onReset,
  accentClass,
}: {
  label: string;
  icon: string;
  mutedIcon: string;
  value: number;
  onChange: (volume: number) => void;
  onToggleMute: () => void;
  onReset: () => void;
  accentClass: string;
}) {
  const isMuted = value === 0;
  const isBoosted = value > DEFAULT_VOLUME;
  const isModified = value !== DEFAULT_VOLUME;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-medium text-[#d6e0ed]">{label}</span>
        <div className="flex items-center gap-1.5">
          {isModified && (
            <button
              type="button"
              onClick={onReset}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-cyan-300/90 hover:text-cyan-200 hover:bg-cyan-500/15 transition-colors cursor-pointer"
            >
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={onReset}
            title="Click to reset to 100%"
            aria-label={`Reset ${label} to 100%`}
            className={`min-w-[2.5rem] text-right font-mono text-[11px] font-semibold cursor-pointer hover:underline ${
              isMuted
                ? 'text-rose-400'
                : isBoosted
                  ? 'text-amber-300'
                  : 'text-[#e6e9f0]'
            }`}
          >
            {value}%
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleMute}
          title={isMuted ? `Unmute ${label}` : `Mute ${label} (0%)`}
          aria-label={isMuted ? `Unmute ${label}` : `Mute ${label}`}
          className={`h-7 w-7 shrink-0 rounded-lg border flex items-center justify-center text-xs transition-colors cursor-pointer ${
            isMuted
              ? 'border-rose-500/45 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
              : 'border-cyan-500/25 bg-[#080e17]/90 text-[#d6e0ed] hover:border-cyan-400/50 hover:text-white'
          }`}
        >
          {isMuted ? mutedIcon : icon}
        </button>

        <div className="relative flex-1 flex items-center">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-2.5 w-[2px] rounded-full bg-cyan-400/40"
          />
          <input
            type="range"
            min={MIN_VOLUME}
            max={MAX_VOLUME}
            step={1}
            value={value}
            aria-label={label}
            onChange={(e) => onChange(Number(e.target.value))}
            onDoubleClick={onReset}
            className={`relative z-10 w-full cursor-pointer ${accentClass}`}
          />
        </div>
      </div>
    </div>
  );
}

export function ContextPanel({
  desktopOpen = true,
  mobileOpen = false,
  onCloseMobile,
  onUnpinMessage,
  activeTab,
  onTabChange,
}: {
  desktopOpen?: boolean;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onUnpinMessage: (messageId: string) => void;
  activeTab?: ContextPanelTab;
  onTabChange?: (tab: ContextPanelTab) => void;
}) {
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const membersMap = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const channels = useGuildStore((s) => s.channels);
  const activeChannelId = useGuildStore((s) => s.activeChannelId);
  const voiceStates = useGuildStore((s) => s.voiceStates);
  const pinsByChannel = useGuildStore((s) => s.pins);
  const setPins = useGuildStore((s) => s.setPins);
  const upsertChannel = useGuildStore((s) => s.upsertChannel);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);
  const setHighlightedMessage = useGuildStore((s) => s.setHighlightedMessage);
  const notifications = useGuildStore((s) => s.notifications);
  const unreadMentions = useGuildStore((s) => s.unreadMentions);
  const markNotificationRead = useGuildStore((s) => s.markNotificationRead);
  const markAllNotificationsRead = useGuildStore((s) => s.markAllNotificationsRead);
  const clearNotifications = useGuildStore((s) => s.clearNotifications);
  const removeNotification = useGuildStore((s) => s.removeNotification);

  const peerVolumes = useVoiceMediaStore((s) => s.peerVolumes);
  const peerScreenVolumes = useVoiceMediaStore((s) => s.peerScreenVolumes);
  const setPeerVolume = useVoiceMediaStore((s) => s.setPeerVolume);
  const setPeerScreenVolume = useVoiceMediaStore((s) => s.setPeerScreenVolume);
  const storeTogglePeerMute = useVoiceMediaStore((s) => s.togglePeerMute);
  const storeTogglePeerScreenMute = useVoiceMediaStore((s) => s.togglePeerScreenMute);
  const storeResetPeerVolume = useVoiceMediaStore((s) => s.resetPeerVolume);
  const storeResetPeerScreenVolume = useVoiceMediaStore((s) => s.resetPeerScreenVolume);

  const togglePeerMute = (userId: string) => {
    if (typeof storeTogglePeerMute === 'function') {
      storeTogglePeerMute(userId);
    } else {
      const cur = peerVolumes[userId] ?? DEFAULT_VOLUME;
      setPeerVolume(userId, cur > 0 ? 0 : DEFAULT_VOLUME);
    }
  };
  const togglePeerScreenMute = (userId: string) => {
    if (typeof storeTogglePeerScreenMute === 'function') {
      storeTogglePeerScreenMute(userId);
    } else {
      const cur = peerScreenVolumes[userId] ?? DEFAULT_VOLUME;
      setPeerScreenVolume(userId, cur > 0 ? 0 : DEFAULT_VOLUME);
    }
  };
  const resetPeerVolume = (userId: string) => {
    if (typeof storeResetPeerVolume === 'function') {
      storeResetPeerVolume(userId);
    } else {
      setPeerVolume(userId, DEFAULT_VOLUME);
    }
  };
  const resetPeerScreenVolume = (userId: string) => {
    if (typeof storeResetPeerScreenVolume === 'function') {
      storeResetPeerScreenVolume(userId);
    } else {
      setPeerScreenVolume(userId, DEFAULT_VOLUME);
    }
  };

  const [internalTab, setInternalTab] = useState<ContextPanelTab>('members');
  const tab = activeTab ?? internalTab;
  const setTab = (next: ContextPanelTab) => {
    if (next !== 'members') setSelectedMember(null);
    if (onTabChange) onTabChange(next);
    else setInternalTab(next);
  };

  const totalUnreadMentions = Object.values(unreadMentions).reduce((sum, n) => sum + n, 0);
  const unreadCount = notifications.filter((n) => !n.read).length;
  const badgeCount = totalUnreadMentions > 0 ? totalUnreadMentions : unreadCount;
  const [confirmKickMember, setConfirmKickMember] = useState<MemberDTO | null>(null);
  const [confirmBanMember, setConfirmBanMember] = useState<MemberDTO | null>(null);
  const [banReason, setBanReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addDmMemberOpen, setAddDmMemberOpen] = useState(false);
  const [aiTrayOpen, setAiTrayOpen] = useState(true);
  const asideRef = useRef<HTMLElement | null>(null);
  const popoutRef = useRef<HTMLDivElement | null>(null);
  const [selectedMember, setSelectedMember] = useState<{
    userId: string;
    anchorTop: number;
    panelLeft: number;
    left: number;
    isMobile: boolean;
  } | null>(null);

  const canModerateMembers = hasPermission(permissions, Permissions.MODERATE_MEMBERS);
  const canClearEntryClips =
    canModerateMembers || hasPermission(permissions, Permissions.MANAGE_SOUNDBOARD);
  const clearMemberEntrySound = useEntrySoundStore((s) => s.clearMemberEntrySound);
  const [clearingEntrySoundUserId, setClearingEntrySoundUserId] = useState<string | null>(null);
  const activeChannel = channels.find((c) => c.id === activeChannelId);
  const isDmChannel = activeChannel?.type === 'DM' || activeChannel?.type === 'GROUP_DM';
  const pins = activeChannelId ? (pinsByChannel[activeChannelId] ?? []) : [];

  // Fetch pinned messages when active channel changes.
  useEffect(() => {
    if (!activeChannelId) return;
    api
      .get<{ messages: MessageDTO[] }>(`/api/channels/${activeChannelId}/pins`)
      .then((res) => setPins(activeChannelId, res.messages))
      .catch(() => undefined);
  }, [activeChannelId, setPins]);

  useEffect(() => {
    if (!selectedMember || tab !== 'members') return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoutRef.current?.contains(target)) return;
      if (target.closest('[data-member-card-id]')) return;
      setSelectedMember(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedMember(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [selectedMember, tab]);

  useLayoutEffect(() => {
    if (!selectedMember || selectedMember.isMobile || tab !== 'members' || !popoutRef.current) return;
    const el = popoutRef.current;

    const positionPopout = () => {
      const margin = 12;
      const gap = 10;
      const desktopHeader = document.querySelector<HTMLElement>('.desktop-drag-region');
      const topInset = desktopHeader ? Math.ceil(desktopHeader.getBoundingClientRect().bottom) : 0;
      const minTop = topInset + margin;

      el.style.maxHeight = `${Math.max(200, window.innerHeight - minTop - margin)}px`;

      const rect = el.getBoundingClientRect();
      const asideRect = asideRef.current?.getBoundingClientRect();
      const currentPanelLeft =
        asideRect && asideRect.width > 0 ? asideRect.left : selectedMember.panelLeft;

      const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
      const nextLeft = Math.min(
        maxLeft,
        Math.max(margin, Math.round(currentPanelLeft - rect.width - gap)),
      );

      const maxTop = Math.max(minTop, window.innerHeight - rect.height - margin);
      const nextTop = Math.min(Math.max(minTop, Math.round(selectedMember.anchorTop)), maxTop);

      el.style.left = `${nextLeft}px`;
      el.style.top = `${nextTop}px`;
    };

    positionPopout();

    window.addEventListener('resize', positionPopout);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(positionPopout) : null;
    if (ro) {
      ro.observe(el);
      if (asideRef.current) {
        ro.observe(asideRef.current);
      }
    }

    return () => {
      window.removeEventListener('resize', positionPopout);
      ro?.disconnect();
    };
  }, [selectedMember, tab, membersMap, voiceStates]);

  const adminRole = roles.find((r) => r.name === 'Admin');
  const aiAgentRole = roles.find((r) => r.name === 'AI Agent');
  const defaultMemberRole = roles.find((r) => r.isDefault) ?? roles.find((r) => r.name === 'Initiate');

  const middleHumanRoles = roles
    .filter(
      (r) =>
        !r.isDefault &&
        r.name !== 'Admin' &&
        r.name !== 'AI Agent' &&
        r.name !== 'Initiate',
    )
    .sort(compareRolesByPriority);

  const isAiMember = (m: MemberDTO) =>
    m.user.isBot ||
    (!(adminRole && m.roleIds.includes(adminRole.id)) &&
      !middleHumanRoles.some((cr) => m.roleIds.includes(cr.id)) &&
      Boolean(aiAgentRole && m.roleIds.includes(aiAgentRole.id)));

  const allMembers = Object.values(membersMap);
  const visibleMembers = activeChannel
    ? allMembers.filter((m) =>
        canMemberAccessChannel(
          { userId: m.userId, roleIds: m.roleIds, isBot: isAiMember(m) },
          activeChannel,
          roles,
        ),
      )
    : allMembers;

  // Role sections hierarchy:
  // 1. Admin
  // 2. Custom roles (e.g. Moderator), sorted by position descending
  // 3. Default / Regular Member
  // (AI Agents are displayed in a dedicated collapsible tray at the bottom.)

  const aiAgents = visibleMembers.filter(isAiMember);
  const humanMembers = visibleMembers.filter((m) => !isAiMember(m));
  const online = humanMembers.filter((m) => m.status !== 'offline');
  const offline = humanMembers.filter((m) => m.status === 'offline');

  interface RoleSection {
    id: string;
    name: string;
    color: string;
    members: MemberDTO[];
  }

  const roleSections: RoleSection[] = [];
  const placedUserIds = new Set<string>();

  // 1. Admin section
  const adminMembers = online.filter(
    (m) => adminRole && m.roleIds.includes(adminRole.id),
  );
  if (adminMembers.length > 0) {
    for (const m of adminMembers) placedUserIds.add(m.userId);
    roleSections.push({
      id: adminRole?.id ?? 'admin',
      name: adminRole?.name ?? 'Admin',
      color: adminRole?.color ?? '#f43f5e',
      members: adminMembers,
    });
  }

  // 2. Non-default human roles (Moderator -> custom roles -> Member) — place each member only in their highest-priority role
  for (const cr of middleHumanRoles) {
    const crMembers = online.filter(
      (m) => !placedUserIds.has(m.userId) && m.roleIds.includes(cr.id),
    );
    if (crMembers.length > 0) {
      for (const m of crMembers) placedUserIds.add(m.userId);
      roleSections.push({
        id: cr.id,
        name: cr.name,
        color: cr.color ?? '#6366f1',
        members: crMembers,
      });
    }
  }

  // 3. Default Initiate / Regular Member section
  const regularMembers = online.filter((m) => !placedUserIds.has(m.userId));
  if (regularMembers.length > 0) {
    roleSections.push({
      id: defaultMemberRole?.id ?? 'initiate',
      name: defaultMemberRole?.name ?? 'Initiate',
      color: defaultMemberRole?.color ?? '#8ba1bd',
      members: regularMembers,
    });
  }

  async function openDirectMessage(targetUserId: string) {
    if (!self || targetUserId === self.id) return;
    try {
      const res = await api.post<{ channel: ChannelDTO }>('/api/dms', {
        recipientIds: [targetUserId],
      });
      upsertChannel(res.channel);
      setActiveChannel(res.channel.id);
      onCloseMobile?.();
      requestComposerFocus();
    } catch {
      // ignore
    }
  }

  async function handleConfirmKick() {
    if (!confirmKickMember) return;
    setActionError(null);
    setBusy(true);
    try {
      await api.del(`/api/members/${confirmKickMember.userId}/kick`);
      setConfirmKickMember(null);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to kick member');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmBan() {
    if (!confirmBanMember) return;
    setActionError(null);
    setBusy(true);
    try {
      await api.post(`/api/members/${confirmBanMember.userId}/ban`, {
        reason: banReason.trim() ? banReason.trim() : undefined,
      });
      setConfirmBanMember(null);
      setBanReason('');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to ban member');
    } finally {
      setBusy(false);
    }
  }

  function handleMemberCardClick(userId: string, cardEl: HTMLElement) {
    if (selectedMember?.userId === userId) {
      setSelectedMember(null);
      return;
    }
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const cardRect = cardEl.getBoundingClientRect();
    const asideRect = asideRef.current?.getBoundingClientRect();
    const rootFontSize =
      typeof window !== 'undefined'
        ? parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16
        : 16;
    const estimatedPopoutWidth = Math.min(rootFontSize * 20, window.innerWidth - 24);
    const panelLeft = asideRect && asideRect.width > 0 ? asideRect.left : cardRect.left;
    const left = Math.max(12, Math.round(panelLeft - estimatedPopoutWidth - 10));
    setSelectedMember({
      userId,
      anchorTop: cardRect.top,
      panelLeft,
      left,
      isMobile,
    });
  }

  function renderMember(m: MemberDTO, roleColor: string | null) {
    const isMe = m.userId === self?.id;
    const isOffline = m.status === 'offline';
    const isSelected = selectedMember?.userId === m.userId;
    const bannerUrl = (isMe && self ? self.bannerUrl : m.user.bannerUrl) || null;

    const isAi = m.user.isBot || Boolean(aiAgentRole && m.roleIds.includes(aiAgentRole.id));
    const memberVolume = !isMe && !isAi ? (peerVolumes[m.userId] ?? DEFAULT_VOLUME) : DEFAULT_VOLUME;
    const ringClass = isAi
      ? 'ring-2 ring-purple-500/75 shadow-[0_0_10px_rgba(168,85,247,0.3)]'
      : isOffline
        ? 'ring-2 ring-cyan-500/40'
        : 'ring-2 ring-emerald-400/75 shadow-[0_0_10px_rgba(52,211,153,0.3)]';

    return (
      <button
        key={m.userId}
        type="button"
        data-member-card-id={m.userId}
        onClick={(e) => handleMemberCardClick(m.userId, e.currentTarget)}
        className={`group relative overflow-hidden w-full flex items-center justify-between gap-2 rounded-xl border p-1 pr-2.5 text-left transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'border-cyan-400/70 bg-[#0f1f30]/95 ring-1 ring-cyan-400/35 shadow-[0_0_16px_rgba(6,182,212,0.18)]'
            : isOffline
              ? 'border-cyan-500/20 bg-[#0b1320]/70 hover:border-cyan-400/40 hover:bg-[#0e192a]/85'
              : 'border-emerald-500/25 bg-[#0b1622]/85 hover:border-emerald-400/50 hover:bg-[#0f1f30]/90 shadow-[0_0_14px_rgba(6,182,212,0.08)]'
        }`}
      >
        {bannerUrl && (
          <>
            <img
              src={bannerUrl}
              alt=""
              aria-hidden="true"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
              className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-all duration-300 group-hover:scale-[1.03] ${
                isOffline ? 'opacity-70 group-hover:opacity-90' : 'opacity-90 group-hover:opacity-100'
              }`}
            />
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 transition-opacity duration-300 ${
                isOffline
                  ? 'bg-gradient-to-r from-[#070d17]/92 via-[#091220]/82 to-[#070d17]/65'
                  : 'bg-gradient-to-r from-[#060c16]/88 via-[#081220]/70 to-[#060c16]/45 group-hover:from-[#060c16]/80 group-hover:via-[#081220]/58 group-hover:to-[#060c16]/35'
              }`}
            />
          </>
        )}

        <div className="relative z-10 flex items-center gap-2.5 min-w-0 flex-1">
          <div className="relative shrink-0">
            <div
              className={`h-11 w-11 rounded-lg overflow-hidden bg-[#121c2d] ${ringClass} flex items-center justify-center text-sm font-bold text-white`}
            >
              {m.user.avatarUrl ? (
                <img
                  src={m.user.avatarUrl}
                  alt={m.nickname ?? m.user.displayName}
                  className="h-full w-full object-cover"
                />
              ) : (
                (m.nickname ?? m.user.displayName).slice(0, 2).toUpperCase()
              )}
            </div>
            <span
              className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#080e17] ${STATUS_DOT[m.status]}`}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div
              className={`text-xs font-semibold truncate ${
                bannerUrl ? 'drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]' : ''
              }`}
              style={{ color: !isOffline && roleColor ? roleColor : '#ffffff' }}
              title={m.nickname ?? m.user.displayName}
            >
              {m.nickname ?? m.user.displayName}
            </div>
            <div
              className={`text-[10px] truncate ${
                bannerUrl
                  ? 'text-[#c2d3e8] drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]'
                  : 'text-[#7f95b0]'
              }`}
            >
              @{m.user.username}
            </div>
          </div>
        </div>
        {!isMe && !isAi && (memberVolume === 0 || memberVolume !== DEFAULT_VOLUME) && (
          <div className="relative z-10 shrink-0">
            {memberVolume === 0 ? (
              <span
                title="Locally muted (0%)"
                className="inline-flex items-center rounded-md border border-rose-500/45 bg-rose-950/75 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300 shadow-xs"
              >
                🔇
              </span>
            ) : (
              <span
                title={`User Volume: ${memberVolume}%`}
                className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-semibold shadow-xs ${
                  memberVolume > DEFAULT_VOLUME
                    ? 'border-amber-500/40 bg-amber-950/70 text-amber-300'
                    : 'border-cyan-500/35 bg-[#081220]/85 text-cyan-200'
                }`}
              >
                {memberVolume}%
              </span>
            )}
          </div>
        )}
      </button>
    );
  }

  const activePopoutMember =
    tab === 'members' && selectedMember
      ? (membersMap[selectedMember.userId] ?? null)
      : null;

  const asideVisibilityClass = mobileOpen
    ? desktopOpen
      ? 'fixed inset-y-0 right-0 z-40 flex shadow-2xl md:static md:z-30 md:shadow-none'
      : 'fixed inset-y-0 right-0 z-40 flex shadow-2xl md:hidden'
    : desktopOpen
      ? 'hidden md:flex md:relative md:z-30'
      : 'hidden';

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
        ref={asideRef}
        className={`sidebar-panel theme-divider w-64 shrink-0 h-full border-l border-cyan-500/20 bg-[#080e17]/95 md:bg-[#080e17]/90 backdrop-blur-xl flex-col select-none ${asideVisibilityClass}`}
      >
      {/* Cyber Header Tabs */}
      <div className="h-14 px-2.5 border-b border-cyan-500/20 theme-divider flex items-center justify-between gap-1.5">
        <button
          type="button"
          onClick={() => setTab('members')}
          className={`flex-1 min-w-0 rounded-xl py-1.5 px-2 text-xs font-semibold transition-all cursor-pointer flex items-center justify-between gap-1 ${
            tab === 'members'
              ? 'bg-gradient-to-r from-indigo-950/80 via-purple-950/70 to-cyan-950/80 text-white border border-purple-400/60 glow-purple'
              : 'text-[#8ba1bd] hover:text-white border border-transparent hover:bg-cyan-950/30'
          }`}
        >
          <span className="truncate">Members ({humanMembers.length})</span>
          <span className="flex flex-col gap-[2px] opacity-70 shrink-0" aria-hidden="true">
            <span className="w-2.5 h-[1.5px] bg-cyan-300" />
            <span className="w-1.5 h-[1.5px] bg-purple-300" />
          </span>
        </button>
        <button
          type="button"
          onClick={() => setTab('pins')}
          className={`rounded-xl py-1.5 px-2 text-xs font-semibold transition-all cursor-pointer flex items-center gap-1 shrink-0 ${
            tab === 'pins'
              ? 'bg-gradient-to-r from-cyan-950/80 to-indigo-950/80 text-white border border-cyan-400/60 glow-cyan'
              : 'text-[#8ba1bd] hover:text-white border border-cyan-500/20 bg-[#0b1420]/70 hover:border-cyan-400/40'
          }`}
          title="Pinned Channel Messages"
        >
          <span>📌</span>
          <span>{pins.length}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('notifications')}
          title="Notifications & Mentions"
          aria-label="Notifications & Mentions"
          className={`relative rounded-xl py-1.5 px-2 text-xs font-semibold transition-all cursor-pointer flex items-center gap-1 shrink-0 ${
            tab === 'notifications'
              ? 'bg-gradient-to-r from-indigo-950/80 to-cyan-950/80 text-white border border-cyan-400/60 glow-cyan'
              : badgeCount > 0
                ? 'border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                : 'text-[#8ba1bd] hover:text-white border border-cyan-500/20 bg-[#0b1420]/70 hover:border-cyan-400/40'
          }`}
        >
          <span>🔔</span>
          {badgeCount > 0 && (
            <span className="rounded-full bg-rose-500 px-1.5 py-0.2 text-[10px] font-bold text-white shadow-xs">
              {badgeCount > 99 ? '99+' : badgeCount}
            </span>
          )}
        </button>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            title="Close panel"
            aria-label="Close panel"
            className="md:hidden h-8 w-8 rounded-xl border border-cyan-500/25 bg-[#0b1420]/70 text-[#8ba1bd] hover:text-white flex items-center justify-center text-xs shrink-0 cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>

      {tab === 'members' ? (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 space-y-5">
            {isDmChannel ? (
              <div className="space-y-2">
                {roleSections.flatMap((section) =>
                  section.members.map((m) => renderMember(m, section.color)),
                )}

                {offline.map((m) => (
                  <div key={m.userId} className="opacity-80">
                    {renderMember(m, null)}
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() => setAddDmMemberOpen(true)}
                  title={
                    activeChannel?.type === 'DM'
                      ? 'Create Group DM with more members'
                      : 'Add member to Group DM'
                  }
                  aria-label={
                    activeChannel?.type === 'DM'
                      ? 'Create Group DM with more members'
                      : 'Add member to Group DM'
                  }
                  className="mt-1 h-9 w-9 rounded-xl border border-cyan-500/30 bg-[#0b1622]/85 hover:border-cyan-400/60 hover:bg-cyan-500/15 text-cyan-300 hover:text-white flex items-center justify-center transition-all cursor-pointer shadow-[0_0_12px_rgba(6,182,212,0.08)]"
                >
                  <svg
                    className="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
              </div>
            ) : (
              <>
                {roleSections.map((section) => (
                  <div key={section.id}>
                    <div
                      className="px-1 mb-2 text-[10px] font-bold uppercase tracking-widest flex items-center gap-1.5"
                      style={{ color: section.color }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: section.color }}
                      />
                      <span className="truncate">{section.name}</span>
                      <span className="opacity-40">—</span>
                      <span className="opacity-80">{section.members.length}</span>
                    </div>
                    <div className="space-y-2">
                      {section.members.map((m) => renderMember(m, section.color))}
                    </div>
                  </div>
                ))}

                {offline.length > 0 && (
                  <div>
                    <div className="px-1 mb-2 text-[10px] font-bold uppercase tracking-widest text-[#8ba1bd] flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-500 shrink-0" />
                      <span>OFFLINE</span>
                      <span className="opacity-40">—</span>
                      <span className="opacity-80">{offline.length}</span>
                    </div>
                    <div className="space-y-2 opacity-80">
                      {offline.map((m) => renderMember(m, null))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {aiAgents.length > 0 && (
            <div className="shrink-0 border-t border-purple-500/25 bg-[#0a1320]/70 backdrop-blur-md">
              <button
                type="button"
                onClick={() => setAiTrayOpen((v) => !v)}
                aria-expanded={aiTrayOpen}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-widest hover:bg-purple-500/10 transition-colors cursor-pointer"
                style={{ color: aiAgentRole?.color ?? '#a855f7' }}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0 shadow-[0_0_6px_rgba(168,85,247,0.8)]"
                    style={{ backgroundColor: aiAgentRole?.color ?? '#a855f7' }}
                  />
                  <span className="truncate">AI Agents</span>
                  <span className="opacity-40">—</span>
                  <span className="opacity-80">{aiAgents.length}</span>
                </span>
                <svg
                  className={`h-3.5 w-3.5 shrink-0 opacity-75 transition-transform duration-200 ${
                    aiTrayOpen ? 'rotate-0' : '-rotate-90'
                  }`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {aiTrayOpen && (
                <div className="px-3 pb-3 pt-0.5 max-h-56 overflow-y-auto space-y-2">
                  {aiAgents.map((agent) => {
                    const displayName = agent.nickname ?? agent.user.displayName;
                    const bannerUrl = agent.user.bannerUrl || null;
                    return (
                      <button
                        key={agent.userId}
                        type="button"
                        onClick={() => {
                          window.dispatchEvent(
                            new CustomEvent('guildly:composer-mention', {
                              detail: { username: agent.user.username },
                            }),
                          );
                        }}
                        title={`Click to mention @${agent.user.username}`}
                        className="group relative overflow-hidden w-full flex items-center gap-2.5 rounded-xl border border-purple-500/25 bg-[#0b1320]/85 hover:border-purple-400/60 hover:bg-purple-950/35 hover:shadow-[0_0_14px_rgba(168,85,247,0.18)] p-1 pr-2.5 text-left transition-all duration-300 cursor-pointer"
                      >
                        {bannerUrl && (
                          <>
                            <img
                              src={bannerUrl}
                              alt=""
                              aria-hidden="true"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-90 group-hover:opacity-100 transition-all duration-300 group-hover:scale-[1.03]"
                            />
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#060c16]/88 via-[#081220]/70 to-[#060c16]/45 group-hover:from-[#060c16]/80 group-hover:via-[#081220]/58 group-hover:to-[#060c16]/35 transition-opacity duration-300"
                            />
                          </>
                        )}
                        <div className="relative z-10 shrink-0">
                          <div className="h-11 w-11 rounded-lg overflow-hidden bg-[#151a2e] ring-2 ring-purple-500/75 shadow-[0_0_10px_rgba(168,85,247,0.3)] flex items-center justify-center text-sm font-bold text-purple-200">
                            {agent.user.avatarUrl ? (
                              <img
                                src={agent.user.avatarUrl}
                                alt={displayName}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              displayName.slice(0, 2).toUpperCase()
                            )}
                          </div>
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#080e17] ${STATUS_DOT[agent.status]}`}
                          />
                        </div>
                        <div className="relative z-10 min-w-0 flex-1">
                          <div
                            className={`text-xs font-semibold truncate group-hover:text-white transition-colors ${
                              bannerUrl ? 'drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]' : ''
                            }`}
                            style={{ color: aiAgentRole?.color ?? '#d8b4fe' }}
                            title={displayName}
                          >
                            {displayName}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ) : tab === 'pins' ? (
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 space-y-2.5 selectable">
          {pins.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#6e778c]">
              No pinned messages in this channel yet.
            </div>
          ) : (
            pins.map((msg) => (
              <div
                key={msg.id}
                className="rounded-xl border border-cyan-500/25 bg-[#0b1320]/90 p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-white truncate">{msg.author.displayName}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setHighlightedMessage(msg.id);
                        onCloseMobile?.();
                      }}
                      className="text-cyan-400 hover:text-cyan-300 cursor-pointer"
                    >
                      Jump
                    </button>
                    <button
                      type="button"
                      onClick={() => onUnpinMessage(msg.id)}
                      title="Unpin message"
                      className="text-[#6e778c] hover:text-rose-400 cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <div className="text-xs text-[#c2c9d6] break-words">
                  <MarkdownContent content={msg.content} />
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Clean Notifications Feed Header */}
          <div className="px-3 py-2.5 border-b border-cyan-500/15 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#8ba1bd]">
                Notifications
              </span>
            </div>
            {notifications.length > 0 && (
              <div className="flex items-center gap-1.5 text-[11px] shrink-0">
                <button
                  type="button"
                  onClick={markAllNotificationsRead}
                  className="text-cyan-400 hover:text-cyan-300 font-medium cursor-pointer"
                >
                  Mark read
                </button>
                <span className="text-[#3b4356]">·</span>
                <button
                  type="button"
                  onClick={clearNotifications}
                  className="text-[#8ba1bd] hover:text-rose-400 cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          {/* Notifications List */}
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 space-y-2 selectable">
            {notifications.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center space-y-1.5">
                <div className="text-2xl">✨</div>
                <div className="text-xs font-medium text-white">All caught up!</div>
                <p className="text-[11px] text-[#6e778c] max-w-48 leading-relaxed">
                  When someone @ mentions you or sends a direct message, it will appear here.
                </p>
              </div>
            ) : (
              notifications.map((n) => {
                const isEveryone = n.type === 'everyone';
                const isDm = n.type === 'dm';
                const isMessage = n.type === 'message';
                return (
                  <div
                    key={n.id}
                    onClick={() => {
                      markNotificationRead(n.id);
                      setActiveChannel(n.channelId);
                      setHighlightedMessage(n.messageId);
                      onCloseMobile?.();
                      requestComposerFocus({ revealChat: true });
                    }}
                    className={`group relative flex items-start gap-2 rounded-xl border p-2.5 transition-colors cursor-pointer ${
                      !n.read
                        ? 'border-cyan-500/35 bg-[#0e192a]/90 hover:border-cyan-400/50 hover:bg-[#132238]'
                        : 'border-cyan-500/15 bg-[#0b1320]/70 hover:border-cyan-500/30 hover:bg-[#0e192a]/85'
                    }`}
                  >
                    <div className="relative shrink-0 mt-0.5">
                      <div className="h-7 w-7 rounded-full bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-[10px] font-semibold text-indigo-200 select-none">
                        {n.author.displayName.slice(0, 2).toUpperCase()}
                      </div>
                      {!n.read && (
                        <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-[#080e17]" />
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1 mb-0.5">
                        <span className="text-xs font-semibold text-white truncate">
                          {n.author.displayName}
                        </span>
                        <span className="text-[10px] text-[#6e778c] shrink-0">
                          {formatRelativeTime(n.createdAt)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 mb-1 truncate">
                        <span
                          className={`rounded px-1 py-0.2 text-[9px] font-medium shrink-0 ${
                            isEveryone
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                              : isDm
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : isMessage
                                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                                  : 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                          }`}
                        >
                          {isEveryone ? '@everyone' : isDm ? 'DM' : isMessage ? 'Message' : '@mention'}
                        </span>
                        <span className="text-[10px] text-[#7f95b0] truncate">
                          in #{n.channelName}
                        </span>
                      </div>

                      <p className="text-xs text-[#c2c9d6] line-clamp-2 break-words leading-relaxed">
                        {n.content}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeNotification(n.id);
                      }}
                      title="Dismiss notification"
                      className="opacity-100 md:opacity-0 md:group-hover:opacity-100 rounded p-0.5 text-[11px] text-[#6e778c] hover:text-rose-400 transition-opacity cursor-pointer shrink-0"
                    >
                      ✕
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Confirm Kick Member Modal */}
      {confirmKickMember && (
        <ModalBackdrop
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
          onClose={() => setConfirmKickMember(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-amber-500/35 bg-[#0b1320] p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-sm font-semibold text-white">Kick Member from Guild?</h3>
              <p className="mt-1 text-xs text-[#8b95a7] leading-relaxed">
                Are you sure you want to kick{' '}
                <strong className="text-white">
                  {confirmKickMember.nickname ?? confirmKickMember.user.displayName}
                </strong>{' '}
                (@{confirmKickMember.user.username})? Their active sessions and gateway connection will be terminated. They can rejoin with a valid invite.
              </p>
            </div>

            {actionError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {actionError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmKickMember(null)}
                className="rounded-lg border border-cyan-500/30 bg-[#121e2e] hover:bg-[#1a2b42] px-3 py-1.5 text-xs text-[#e6e9f0] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmKick()}
                className="rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                {busy ? 'Kicking…' : 'Kick Member'}
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {/* Confirm Ban Member Modal */}
      {confirmBanMember && (
        <ModalBackdrop
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
          onClose={() => setConfirmBanMember(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-rose-500/40 bg-[#0b1320] p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-sm font-semibold text-white">Permanently Ban Member?</h3>
              <p className="mt-1 text-xs text-[#8b95a7] leading-relaxed">
                Are you sure you want to ban{' '}
                <strong className="text-white">
                  {confirmBanMember.nickname ?? confirmBanMember.user.displayName}
                </strong>{' '}
                (@{confirmBanMember.user.username})? All active sessions will be terminated and they will be barred from re-entering the guild.
              </p>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[#8b95a7]">
                Reason for ban (optional):
              </label>
              <input
                type="text"
                autoFocus
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
                placeholder="e.g. Violating community rules, spam"
                className="w-full rounded-lg border border-[#232a3b] bg-[#07090e] px-3 py-1.5 text-xs text-white focus:border-rose-500 focus:outline-none"
              />
            </div>

            {actionError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {actionError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmBanMember(null)}
                className="rounded-lg border border-cyan-500/30 bg-[#121e2e] hover:bg-[#1a2b42] px-3 py-1.5 text-xs text-[#e6e9f0] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmBan()}
                className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                {busy ? 'Banning…' : 'Ban Member'}
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      <AddDmMembersModal
        channel={addDmMemberOpen && isDmChannel && activeChannel ? activeChannel : null}
        onClose={() => setAddDmMemberOpen(false)}
      />

      {activePopoutMember &&
        selectedMember &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const isMe = activePopoutMember.userId === self?.id;
            const isOffline = activePopoutMember.status === 'offline';
            const isAi = isAiMember(activePopoutMember);
            const isMemberAdmin = roles.some(
              (r) => r.name === 'Admin' && activePopoutMember.roleIds.includes(r.id),
            );
            const displayName =
              activePopoutMember.nickname ?? activePopoutMember.user.displayName;
            const avatarUrl =
              (isMe && self ? self.avatarUrl : activePopoutMember.user.avatarUrl) || null;
            const bannerUrl =
              (isMe && self ? self.bannerUrl : activePopoutMember.user.bannerUrl) || null;
            const bio = (isMe && self ? self.bio : activePopoutMember.user.bio) || null;
            const memberRoles = roles
              .filter((r) => activePopoutMember.roleIds.includes(r.id))
              .sort(compareRolesByPriority);
            const topRoleColor = memberRoles.find((r) => r.color)?.color ?? null;
            const ringClass = isAi
              ? 'ring-purple-500/80'
              : isOffline
                ? 'ring-[#0b1320]'
                : 'ring-emerald-400/75';

            const popoutCard = (
              <div
                ref={popoutRef}
                role="dialog"
                aria-label={`${displayName} profile`}
                style={
                  selectedMember.isMobile
                    ? undefined
                    : {
                        top: selectedMember.anchorTop,
                        left: selectedMember.left,
                      }
                }
                onClick={(e) => e.stopPropagation()}
                className={
                  selectedMember.isMobile
                    ? 'w-full max-w-sm max-h-[88dvh] overflow-y-auto rounded-2xl border border-cyan-500/35 bg-[#0b1320]/95 backdrop-blur-xl shadow-[0_24px_60px_rgba(0,0,0,0.85)] text-white select-text'
                    : 'fixed z-50 w-80 max-w-[calc(100vw-24px)] rounded-2xl border border-cyan-500/35 bg-[#0b1320]/95 backdrop-blur-xl shadow-[0_24px_60px_rgba(0,0,0,0.85)] overflow-y-auto overflow-x-hidden text-white select-text'
                }
              >
                {/* Banner */}
                <div className="relative h-24 w-full overflow-hidden bg-gradient-to-r from-[#071320] via-[#0b1929] to-[#08121f]">
                  <img
                    src={bannerUrl || '/default-banner.svg'}
                    alt={`${displayName}'s banner`}
                    onError={(e) => {
                      if (!e.currentTarget.src.endsWith('/default-banner.svg')) {
                        e.currentTarget.src = '/default-banner.svg';
                      }
                    }}
                    className="h-full w-full object-cover"
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0b1320] via-[#0b1320]/25 to-transparent" />
                  <button
                    type="button"
                    onClick={() => setSelectedMember(null)}
                    aria-label="Close member profile"
                    className="absolute top-2 right-2 h-6 w-6 rounded-full bg-black/60 hover:bg-black/85 border border-white/15 text-xs text-white/80 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
                  >
                    ✕
                  </button>
                </div>

                {/* Body */}
                <div className="px-4 pb-4">
                  {/* Enlarged Avatar + Status */}
                  <div className="-mt-10 relative flex items-end justify-between gap-3 mb-2.5">
                    <div className="relative shrink-0">
                      <div
                        className={`h-20 w-20 rounded-2xl overflow-hidden bg-[#121c2d] ring-4 ring-[#0b1320] shadow-xl flex items-center justify-center text-2xl font-extrabold text-white ${
                          !isOffline ? `outline-2 -outline-offset-2 ${ringClass.replace('ring-', 'outline-')}` : ''
                        }`}
                      >
                        {avatarUrl ? (
                          <img
                            src={avatarUrl}
                            alt={displayName}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          displayName.slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <span
                        className={`absolute -bottom-1 -right-1 h-4 w-4 rounded-full ring-[3px] ring-[#0b1320] ${STATUS_DOT[activePopoutMember.status]}`}
                      />
                    </div>

                    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#080e17]/85 px-2.5 py-0.5 text-[10px] font-medium text-[#c2d3e8]">
                      <span
                        className={`h-2 w-2 rounded-full ${STATUS_DOT[activePopoutMember.status]}`}
                      />
                      {STATUS_LABEL[activePopoutMember.status]}
                    </span>
                  </div>

                  {/* Display Name & Handle */}
                  <div>
                    <div className="flex items-center gap-2 min-w-0">
                      <h3
                        className="text-base font-bold truncate leading-tight"
                        style={{
                          color: !isOffline && topRoleColor ? topRoleColor : '#ffffff',
                        }}
                        title={displayName}
                      >
                        {displayName}
                      </h3>
                      {isMe && (
                        <span className="shrink-0 rounded bg-cyan-500/20 border border-cyan-500/35 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-cyan-200">
                          You
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-[#8ba1bd] truncate mt-0.5">
                      @{activePopoutMember.user.username}
                    </div>
                  </div>

                  {/* Bio */}
                  <div className="mt-3 pt-3 border-t border-cyan-500/15">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#7f95b0] mb-1">
                      About Me
                    </div>
                    {bio ? (
                      <p className="text-xs text-[#d6e0ed] leading-relaxed whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                        {bio}
                      </p>
                    ) : (
                      <p className="text-xs italic text-[#5e7089]">No bio set yet.</p>
                    )}
                  </div>

                  {/* Roles */}
                  <div className="mt-3 pt-3 border-t border-cyan-500/15">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#7f95b0] mb-1.5">
                      Roles
                    </div>
                    {memberRoles.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {memberRoles.map((role) => {
                          const color = role.color || '#8ba1bd';
                          return (
                            <span
                              key={role.id}
                              className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] font-medium bg-[#080e17]/80"
                              style={{
                                borderColor: `${color}55`,
                                color: '#e6e9f0',
                              }}
                            >
                              <span
                                className="h-2 w-2 rounded-full shrink-0"
                                style={{ backgroundColor: color }}
                              />
                              {role.name}
                            </span>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="text-xs italic text-[#5e7089]">No roles assigned</span>
                    )}
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-cyan-500/15 text-[10px] text-[#6e778c]">
                    Member since{' '}
                    {new Date(activePopoutMember.joinedAt).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </div>

                  {/* Voice & Audio Settings */}
                  {!isMe && !isAi && (
                    <div className="mt-3 pt-3 border-t border-cyan-500/15 space-y-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#7f95b0]">
                        Voice &amp; Audio
                      </div>
                      <MemberVolumeControl
                        label="User Volume"
                        icon="🔊"
                        mutedIcon="🔇"
                        value={peerVolumes[activePopoutMember.userId] ?? DEFAULT_VOLUME}
                        onChange={(v) => setPeerVolume(activePopoutMember.userId, v)}
                        onToggleMute={() => togglePeerMute(activePopoutMember.userId)}
                        onReset={() => resetPeerVolume(activePopoutMember.userId)}
                        accentClass="accent-indigo-500"
                      />
                      {voiceStates.some(
                        (v) => v.userId === activePopoutMember.userId && v.screenSharing,
                      ) && (
                        <MemberVolumeControl
                          label="Screen Share Volume"
                          icon="🖥️🔊"
                          mutedIcon="🖥️🔇"
                          value={
                            peerScreenVolumes[activePopoutMember.userId] ?? DEFAULT_VOLUME
                          }
                          onChange={(v) => setPeerScreenVolume(activePopoutMember.userId, v)}
                          onToggleMute={() => togglePeerScreenMute(activePopoutMember.userId)}
                          onReset={() => resetPeerScreenVolume(activePopoutMember.userId)}
                          accentClass="accent-emerald-500"
                        />
                      )}
                    </div>
                  )}

                  {/* Action Buttons: DM, Kick, Ban */}
                  {!isMe && !isAi && (
                    <div className="mt-3 pt-3 border-t border-cyan-500/15 space-y-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            void openDirectMessage(activePopoutMember.userId);
                            setSelectedMember(null);
                          }}
                          className="flex-1 rounded-xl border border-cyan-400/40 bg-cyan-500/20 hover:bg-cyan-500/35 px-3 py-1.5 text-xs font-semibold text-cyan-100 transition-colors cursor-pointer"
                        >
                          DM
                        </button>
                        {canModerateMembers && !isMemberAdmin && (
                          <button
                            type="button"
                            onClick={() => {
                              setActionError(null);
                              setConfirmKickMember(activePopoutMember);
                              setSelectedMember(null);
                            }}
                            className="rounded-xl border border-amber-500/35 bg-amber-500/15 hover:bg-amber-500/30 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors cursor-pointer"
                          >
                            Kick
                          </button>
                        )}
                        {canModerateMembers && !isMemberAdmin && (
                          <button
                            type="button"
                            onClick={() => {
                              setActionError(null);
                              setBanReason('');
                              setConfirmBanMember(activePopoutMember);
                              setSelectedMember(null);
                            }}
                            className="rounded-xl border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-200 transition-colors cursor-pointer"
                          >
                            Ban
                          </button>
                        )}
                      </div>
                      {canClearEntryClips && activePopoutMember.hasEntrySound && (
                        <button
                          type="button"
                          disabled={clearingEntrySoundUserId === activePopoutMember.userId}
                          onClick={async () => {
                            setClearingEntrySoundUserId(activePopoutMember.userId);
                            try {
                              await clearMemberEntrySound(activePopoutMember.userId);
                            } catch {
                              // ignore
                            } finally {
                              setClearingEntrySoundUserId(null);
                            }
                          }}
                          className="w-full rounded-xl border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-40 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors cursor-pointer"
                        >
                          {clearingEntrySoundUserId === activePopoutMember.userId
                            ? 'Clearing Entry Clip…'
                            : 'Clear Room Entry Clip'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );

            return selectedMember.isMobile ? (
              <div
                onClick={() => setSelectedMember(null)}
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3"
              >
                {popoutCard}
              </div>
            ) : (
              popoutCard
            );
          })(),
          document.body,
        )}
      </aside>
    </>
  );
}
