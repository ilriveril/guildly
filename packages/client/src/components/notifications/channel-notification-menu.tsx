'use client';

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  isChannelMuteActive,
  type ChannelDTO,
  type NotificationLevel,
} from '@guildly/shared';
import { useGuildStore } from '@/stores/guild-store';

const ONE_HOUR_MS = 60 * 60 * 1000;
const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;

function computeMutedUntilIso(durationMs: number | null | undefined): string | null {
  if (!durationMs) return null;
  return new Date(Date.now() + durationMs).toISOString();
}

export function formatMuteRemaining(mutedUntil: string | null): string {
  if (!mutedUntil) return 'Until unmuted';
  const untilMs = Date.parse(mutedUntil);
  if (!Number.isFinite(untilMs)) return 'Until unmuted';
  if (untilMs <= Date.now()) return 'Expired';
  try {
    const formatted = new Date(untilMs).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
    return `Until ${formatted}`;
  } catch {
    return 'Timed mute';
  }
}

function BellIcon({
  variant,
  className = 'w-4 h-4',
}: {
  variant: 'default' | 'all' | 'mentions' | 'muted';
  className?: string;
}) {
  if (variant === 'muted') {
    return (
      <svg
        className={className}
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
    );
  }

  return (
    <svg
      className={className}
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
      {variant === 'all' && (
        <>
          <path d="M4 2C2.8 3.7 2 5.7 2 8" />
          <path d="M22 8c0-2.3-.8-4.3-2-6" />
        </>
      )}
    </svg>
  );
}

export function ChannelNotificationMenu({
  channel,
  open,
  onClose,
  position,
  triggerRef,
  onRenameGroupDm,
  onDeleteDm,
  onMoveChannelUp,
  onMoveChannelDown,
  canMoveUp = false,
  canMoveDown = false,
}: {
  channel: ChannelDTO;
  open: boolean;
  onClose: () => void;
  /** Screen coordinates for right-click context menu mode; omit for anchored popover mode. */
  position?: { x: number; y: number } | null;
  triggerRef?: RefObject<HTMLElement | null>;
  onRenameGroupDm?: (channel: ChannelDTO) => void;
  onDeleteDm?: (channel: ChannelDTO) => void;
  onMoveChannelUp?: (channel: ChannelDTO) => void;
  onMoveChannelDown?: (channel: ChannelDTO) => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const setting = useGuildStore((s) => s.channelNotifications[channel.id]);
  const channelPref = useGuildStore((s) => s.userChannelPreferences[channel.id]);
  const guildMuted = useGuildStore((s) => s.guildMuted);
  const setChannelNotification = useGuildStore((s) => s.setChannelNotification);
  const setChannelHidden = useGuildStore((s) => s.setChannelHidden);
  const members = useGuildStore((s) => s.members);
  const self = useGuildStore((s) => s.self);

  const isContextMenu = Boolean(position);
  const isDm = channel.type === 'DM' || channel.type === 'GROUP_DM';
  const isHidden = Boolean(channelPref?.hidden);
  const isDnd = Boolean(self && members[self.id]?.status === 'dnd');
  const isMuted = isChannelMuteActive(setting);
  const selectedLevel: NotificationLevel = isMuted
    ? 'NONE'
    : setting?.level === 'ALL' || setting?.level === 'MENTIONS'
      ? setting.level
      : 'DEFAULT';

  const channelLabel = (() => {
    if (channel.type === 'DM' && self) {
      const peerId = channel.participantIds.find((id) => id !== self.id);
      const peer = peerId ? members[peerId] : undefined;
      if (peer) return peer.nickname ?? peer.user.displayName;
    }
    return isDm ? channel.name : `#${channel.name}`;
  })();

  const defaultSubtitle = guildMuted
    ? 'Currently muted (guild-wide)'
    : isDnd
      ? 'Currently paused (Do Not Disturb)'
      : isDm
        ? 'All messages (DM default)'
        : 'Only @mentions';

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
      }
    }

    function handleWindowBlur() {
      onClose();
    }

    function handleScroll() {
      if (isContextMenu) onClose();
    }

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    if (isContextMenu) {
      window.addEventListener('scroll', handleScroll, true);
    }

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleWindowBlur);
      if (isContextMenu) {
        window.removeEventListener('scroll', handleScroll, true);
      }
    };
  }, [open, onClose, triggerRef, isContextMenu]);

  useLayoutEffect(() => {
    if (!open || !position || !menuRef.current) return;
    const el = menuRef.current;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    el.style.left = `${Math.min(Math.max(pad, position.x), maxLeft)}px`;
    el.style.top = `${Math.min(Math.max(pad, position.y), maxTop)}px`;
  }, [open, position, isMuted, guildMuted, isDnd]);

  if (!open) return null;

  function applyLevel(level: NotificationLevel, durationMs?: number | null) {
    const mutedUntil = level === 'NONE' ? computeMutedUntilIso(durationMs) : null;
    void setChannelNotification(channel.id, level, mutedUntil);
    onClose();
  }

  const levelOptions: ReadonlyArray<{
    level: 'DEFAULT' | 'ALL' | 'MENTIONS';
    title: string;
    subtitle: string;
  }> = [
    {
      level: 'DEFAULT',
      title: 'Use Guild Default',
      subtitle: defaultSubtitle,
    },
    {
      level: 'ALL',
      title: 'All Messages',
      subtitle: 'Notify on every new message',
    },
    {
      level: 'MENTIONS',
      title: 'Only @mentions',
      subtitle: 'Only @you, @everyone, and @here',
    },
  ];

  const menuContent = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Notification settings for ${channelLabel}`}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={
        position
          ? { position: 'fixed', left: position.x, top: position.y }
          : undefined
      }
      className={`${
        position ? 'z-[70]' : 'absolute right-0 top-full mt-1.5 z-50'
      } w-68 max-w-[calc(100vw-24px)] rounded-2xl border border-cyan-500/35 bg-[#0b1420]/96 backdrop-blur-xl p-2 shadow-2xl glow-cyan text-left select-none`}
    >
      <div className="px-2.5 py-1.5 border-b border-cyan-500/20 mb-1.5">
        <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300/80">
          {isContextMenu && channel.type === 'GROUP_DM' ? 'Group DM' : 'Channel Notifications'}
        </div>
        <div className="text-xs font-semibold text-white truncate mt-0.5">{channelLabel}</div>
      </div>

      {isContextMenu && isDm && (channel.type === 'GROUP_DM' && onRenameGroupDm || onDeleteDm) && (
        <>
          <div className="space-y-0.5">
            {channel.type === 'GROUP_DM' && onRenameGroupDm && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onRenameGroupDm(channel);
                }}
                className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 hover:text-white transition-colors cursor-pointer"
              >
                <span>Rename Group</span>
                <span aria-hidden="true">✏️</span>
              </button>
            )}
            {onDeleteDm && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onDeleteDm(channel);
                }}
                className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 hover:text-rose-200 transition-colors cursor-pointer"
              >
                <span>{channel.type === 'GROUP_DM' ? 'Delete / Leave Group DM' : 'Delete DM'}</span>
                <span aria-hidden="true">🗑️</span>
              </button>
            )}
          </div>
          <div className="my-1.5 border-t border-cyan-500/20" />
        </>
      )}

      {isContextMenu && !isDm && (
        <>
          <div className="space-y-1">
            <div className="px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#7f95b0]">
              Your Channel View
            </div>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void setChannelHidden(channel.id, !isHidden);
                onClose();
              }}
              className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 hover:text-white transition-colors cursor-pointer"
            >
              <span>{isHidden ? 'Show in My View' : 'Hide from My View'}</span>
              <span aria-hidden="true" className="text-[11px]">
                {isHidden ? '👁' : '🙈'}
              </span>
            </button>
            {!isHidden && (onMoveChannelUp || onMoveChannelDown) && (
              <div className="flex items-center gap-1 px-1 pt-0.5">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canMoveUp}
                  onClick={() => {
                    onMoveChannelUp?.(channel);
                    onClose();
                  }}
                  className="flex-1 flex items-center justify-center gap-1 rounded-lg border border-cyan-500/25 bg-[#0e1b2a] hover:bg-cyan-950/50 disabled:opacity-35 disabled:cursor-not-allowed py-1 text-[10px] font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
                >
                  <span>↑</span>
                  <span>Move Up</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canMoveDown}
                  onClick={() => {
                    onMoveChannelDown?.(channel);
                    onClose();
                  }}
                  className="flex-1 flex items-center justify-center gap-1 rounded-lg border border-cyan-500/25 bg-[#0e1b2a] hover:bg-cyan-950/50 disabled:opacity-35 disabled:cursor-not-allowed py-1 text-[10px] font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
                >
                  <span>↓</span>
                  <span>Move Down</span>
                </button>
              </div>
            )}
          </div>
          <div className="my-1.5 border-t border-cyan-500/20" />
        </>
      )}

      {(guildMuted || isDnd) && (
        <div className="mx-1 mb-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[10px] leading-snug text-amber-200">
          {guildMuted && isDnd
            ? 'Guild-wide mute & Do Not Disturb are active — channel alerts are paused.'
            : guildMuted
              ? 'Guild-wide mute is active — channel alerts are paused until the guild is unmuted.'
              : 'Do Not Disturb is active — chimes and popups are paused until you change status.'}
        </div>
      )}

      <div className="space-y-0.5">
        {levelOptions.map((opt) => {
          const active = selectedLevel === opt.level;
          return (
            <button
              key={opt.level}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              onClick={() => applyLevel(opt.level)}
              className={`w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                active
                  ? 'bg-cyan-500/20 border border-cyan-400/40 text-white'
                  : 'border border-transparent text-[#c4d1e2] hover:bg-cyan-950/45 hover:text-white'
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium leading-tight">{opt.title}</div>
                <div className="text-[10px] text-[#7f95b0] truncate mt-0.5">{opt.subtitle}</div>
              </div>
              <span
                className={`h-4 w-4 rounded-full border flex items-center justify-center text-[10px] shrink-0 ${
                  active
                    ? 'border-cyan-400 bg-cyan-500/30 text-cyan-200'
                    : 'border-cyan-500/25 text-transparent'
                }`}
                aria-hidden="true"
              >
                ✓
              </span>
            </button>
          );
        })}
      </div>

      <div className="my-1.5 border-t border-cyan-500/20" />

      {isMuted ? (
        <div className="space-y-1.5 px-1 pb-0.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-amber-200">Channel Muted</div>
              <div className="text-[10px] text-amber-300/80 truncate">
                {formatMuteRemaining(setting?.mutedUntil ?? null)}
              </div>
            </div>
            <button
              type="button"
              role="menuitem"
              onClick={() => applyLevel('DEFAULT')}
              className="rounded-lg bg-amber-500 hover:bg-amber-400 px-2.5 py-1 text-[10px] font-bold text-black transition-colors cursor-pointer shrink-0"
            >
              Unmute
            </button>
          </div>
          <div className="flex items-center gap-1 pt-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => applyLevel('NONE', ONE_HOUR_MS)}
              className="flex-1 rounded-lg border border-cyan-500/25 bg-[#0e1b2a] hover:bg-cyan-950/50 py-1 text-[10px] text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              1 hr
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => applyLevel('NONE', EIGHT_HOURS_MS)}
              className="flex-1 rounded-lg border border-cyan-500/25 bg-[#0e1b2a] hover:bg-cyan-950/50 py-1 text-[10px] text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              8 hrs
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => applyLevel('NONE', null)}
              className="flex-1 rounded-lg border border-cyan-500/25 bg-[#0e1b2a] hover:bg-cyan-950/50 py-1 text-[10px] text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              Always
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-0.5">
          <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[#7f95b0]">
            Mute Channel
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => applyLevel('NONE', ONE_HOUR_MS)}
            className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-[#c4d1e2] hover:bg-amber-500/15 hover:text-amber-200 transition-colors cursor-pointer"
          >
            <span>For 1 hour</span>
            <span className="text-[10px] text-[#7f95b0]">1h</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => applyLevel('NONE', EIGHT_HOURS_MS)}
            className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-[#c4d1e2] hover:bg-amber-500/15 hover:text-amber-200 transition-colors cursor-pointer"
          >
            <span>For 8 hours</span>
            <span className="text-[10px] text-[#7f95b0]">8h</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => applyLevel('NONE', null)}
            className="w-full flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-[#c4d1e2] hover:bg-rose-500/15 hover:text-rose-200 transition-colors cursor-pointer"
          >
            <span>Until I turn it back on</span>
            <span className="text-[10px] text-[#7f95b0]">∞</span>
          </button>
        </div>
      )}
    </div>
  );

  if (position && typeof document !== 'undefined') {
    return createPortal(menuContent, document.body);
  }
  return menuContent;
}

export function ChannelNotificationBell({ channel }: { channel: ChannelDTO }) {
  const [open, setOpen] = useState(false);
  const bellRef = useRef<HTMLButtonElement | null>(null);
  const setting = useGuildStore((s) => s.channelNotifications[channel.id]);
  const guildMuted = useGuildStore((s) => s.guildMuted);
  const self = useGuildStore((s) => s.self);
  const members = useGuildStore((s) => s.members);
  const isDnd = Boolean(self && members[self.id]?.status === 'dnd');

  const isMuted = isChannelMuteActive(setting);
  const variant: 'default' | 'all' | 'mentions' | 'muted' = isMuted
    ? 'muted'
    : setting?.level === 'ALL'
      ? 'all'
      : setting?.level === 'MENTIONS'
        ? 'mentions'
        : 'default';

  const statusLabel = isMuted
    ? `Muted (${formatMuteRemaining(setting?.mutedUntil ?? null)})`
    : variant === 'all'
      ? 'All Messages'
      : variant === 'mentions'
        ? 'Only @mentions'
        : 'Guild Default';

  const pauseReasons = [
    ...(guildMuted ? ['Guild Muted'] : []),
    ...(isDnd ? ['Do Not Disturb'] : []),
  ];
  const tooltip =
    pauseReasons.length > 0
      ? `Channel Notifications: ${statusLabel} (Paused — ${pauseReasons.join(' & ')})`
      : `Channel Notifications: ${statusLabel}`;

  const buttonClass = isMuted
    ? 'border-amber-500/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 hover:text-amber-200'
    : variant === 'all'
      ? 'border-cyan-400/50 bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 hover:text-white'
      : variant === 'mentions'
        ? 'border-indigo-400/50 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 hover:text-white'
        : 'border-cyan-500/30 bg-[#0d1726] hover:bg-cyan-950/40 hover:border-cyan-400/50 text-cyan-300/80 hover:text-white';

  return (
    <div className="relative">
      <button
        ref={bellRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={tooltip}
        aria-label="Channel notification settings"
        aria-expanded={open}
        aria-haspopup="menu"
        className={`relative h-8 w-8 rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${buttonClass}`}
      >
        <BellIcon variant={variant} className="w-4 h-4" />
        {variant === 'mentions' && (
          <span
            aria-hidden="true"
            className="absolute -bottom-1 -right-1 rounded-full bg-indigo-500 px-1 text-[8px] font-bold leading-tight text-white ring-1 ring-[#080f1a]"
          >
            @
          </span>
        )}
        {!isMuted && (guildMuted || isDnd) && (
          <span
            aria-hidden="true"
            className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-[#080f1a] ${
              isDnd && !guildMuted ? 'bg-rose-500' : 'bg-amber-400'
            }`}
          />
        )}
      </button>

      <ChannelNotificationMenu
        channel={channel}
        open={open}
        onClose={() => setOpen(false)}
        triggerRef={bellRef}
      />
    </div>
  );
}
