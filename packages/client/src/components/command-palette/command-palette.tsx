'use client';

import { useEffect, useMemo, useState } from 'react';
import { hasPermission, Permissions, type ChannelDTO, type MessageDTO } from '@guildly/shared';
import { api } from '@/lib/api';
import { requestComposerFocus } from '@/lib/composer-focus';
import { useGuildStore } from '@/stores/guild-store';
import { useVoiceMediaStore } from '@/lib/webrtc-manager';
import { useAppearanceStore } from '@/stores/appearance-store';
import { useSoundSettingsStore } from '@/lib/sound-fx';
import type { SettingsModalTab } from '@/lib/desktop-bridge';
import { useCameraEffectsStore } from '@/stores/camera-effects-store';
import type { ContextPanelTab } from '@/components/members/context-panel';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';

interface ActionItem {
  id: string;
  label: string;
  hint: string;
  keywords?: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  onOpenHelp,
  onOpenInvite,
  onOpenNewChannel,
  onOpenDm,
  onOpenTotp,
  onOpenSettings,
  onOpenRightTab,
  onChangeStatus,
}: {
  open: boolean;
  onClose: () => void;
  onOpenHelp: () => void;
  onOpenInvite: () => void;
  onOpenNewChannel: () => void;
  onOpenDm: () => void;
  onOpenTotp: () => void;
  onOpenSettings: (tab?: SettingsModalTab) => void;
  onOpenRightTab: (tab: ContextPanelTab) => void;
  onChangeStatus: (status: 'online' | 'idle' | 'dnd') => void;
}) {
  const categories = useGuildStore((s) => s.categories);
  const channels = useGuildStore((s) => s.channels);
  const userChannelPreferences = useGuildStore((s) => s.userChannelPreferences);
  const userCategoryPreferences = useGuildStore((s) => s.userCategoryPreferences);
  const members = useGuildStore((s) => s.members);
  const permissions = useGuildStore((s) => s.permissions);
  const self = useGuildStore((s) => s.self);
  const guildMuted = useGuildStore((s) => s.guildMuted);
  const setGuildMuted = useGuildStore((s) => s.setGuildMuted);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);
  const setHighlightedMessage = useGuildStore((s) => s.setHighlightedMessage);
  const requestJoinVoice = useVoiceMediaStore((s) => s.requestJoinVoice);
  const setTheme = useAppearanceStore((s) => s.setTheme);
  const themePresets = useAppearanceStore((s) => s.themePresets);
  const soundEnabled = useSoundSettingsStore((s) => s.enabled);
  const setSoundEnabled = useSoundSettingsStore((s) => s.setEnabled);

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [searchResults, setSearchResults] = useState<MessageDTO[]>([]);

  // Live full-text message search when query is >= 2 chars
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .get<{ messages: MessageDTO[] }>(`/api/messages/search?q=${encodeURIComponent(q)}&limit=8`)
        .then((res) => {
          if (!cancelled) setSearchResults(res.messages);
        })
        .catch(() => undefined);
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, open]);

  const actions = useMemo<ActionItem[]>(() => {
    const channelMap = new Map(channels.map((c) => [c.id, c]));

    function getDmPeer(c: ChannelDTO) {
      if (c.type !== 'DM' || !self) return undefined;
      const peerId = c.participantIds.find((id) => id !== self.id);
      return peerId ? members[peerId] : undefined;
    }

    function resolveChannelName(c: ChannelDTO): string {
      const peer = getDmPeer(c);
      if (peer) return peer.nickname ?? peer.user.displayName;
      return c.name;
    }

    const list: ActionItem[] = channels.map((c) => {
      const peer = getDmPeer(c);
      const displayName = resolveChannelName(c);
      const isCatHidden =
        c.type !== 'DM' &&
        c.type !== 'GROUP_DM' &&
        Boolean(userCategoryPreferences[c.categoryId ?? categories[0]?.id ?? '']?.hidden);
      const isHidden = Boolean(userChannelPreferences[c.id]?.hidden) || isCatHidden;
      const baseHint =
        c.topic ||
        (c.type === 'DM'
          ? 'Direct Message'
          : c.type === 'GROUP_DM'
            ? 'Group DM'
            : 'Jump to channel');
      return {
        id: `ch-${c.id}`,
        label:
          c.type === 'DM'
            ? `💬 ${displayName}`
            : c.type === 'GROUP_DM'
              ? `👥 ${displayName}`
              : `#${c.name}`,
        hint: isHidden ? `${baseHint} · Hidden` : baseHint,
        keywords: peer
          ? [peer.nickname, peer.user.displayName, peer.user.username, `@${peer.user.username}`]
              .filter(Boolean)
              .join(' ')
          : undefined,
        run: () => {
          if (c.type === 'VOICE_STAGE') {
            requestJoinVoice(c.id);
          } else {
            setActiveChannel(c.id);
            requestComposerFocus();
          }
        },
      };
    });

    list.push({
      id: 'act-help',
      label: 'Help & Quick Reference',
      hint: 'Guide · Shortcuts, AI bots, channels & workspace features',
      run: onOpenHelp,
    });

    list.push({
      id: 'act-dm',
      label: 'New Direct Message / Group DM',
      hint: 'Messaging · Private conversation',
      run: onOpenDm,
    });

    if (hasPermission(permissions, Permissions.MANAGE_BOTS)) {
      list.push({
        id: 'act-bots',
        label: 'Open AI Bot Studio (Ollama / LAN IP / Cloud LLMs)',
        hint: 'AI · Configure @guildly-ai, endpoints, models & tools',
        run: () => onOpenSettings('bots'),
      });
    }
    if (hasPermission(permissions, Permissions.MANAGE_WEBHOOKS)) {
      list.push({
        id: 'act-webhooks',
        label: 'Manage Incoming Webhooks',
        hint: 'Integrations · External JSON webhook endpoints',
        run: () => onOpenSettings('webhooks'),
      });
    }
    if (hasPermission(permissions, Permissions.MANAGE_ROLES)) {
      list.push({
        id: 'act-roles',
        label: 'Manage Guild Roles & Permissions',
        hint: 'RBAC · Custom roles, colors & 64-bit switches',
        run: () => onOpenSettings('roles'),
      });
    }
    if (hasPermission(permissions, Permissions.CREATE_INVITES)) {
      list.push({
        id: 'act-invite',
        label: 'Generate Signed Invite Token',
        hint: 'Security · HMAC-SHA256 invite link',
        run: onOpenInvite,
      });
    }
    if (hasPermission(permissions, Permissions.MANAGE_CHANNELS)) {
      list.push({
        id: 'act-new-channel',
        label: 'Create New Channel',
        hint: 'Text, Voice Stage, Web Canvas, or Announcement',
        run: onOpenNewChannel,
      });
    }

    const canManageGuild = hasPermission(permissions, Permissions.MANAGE_GUILD);
    const canManageChannels = hasPermission(permissions, Permissions.MANAGE_CHANNELS);
    const canModerateMembers = hasPermission(permissions, Permissions.MODERATE_MEMBERS);
    const canGovernMembers = canModerateMembers || canManageGuild || (self?.isInstanceAdmin ?? false);

    if (canManageGuild || canManageChannels) {
      list.push({
        id: 'act-guild-settings',
        label: 'Open Guild Settings & Channel Management',
        hint: 'Guild · Name, banner, channels & disband',
        run: () => onOpenSettings('guild'),
      });
    }
    if (canManageGuild) {
      list.push(
        {
          id: 'act-limits',
          label: 'Open Media, Uploads & Quality Limits',
          hint: 'Guild · File caps, soundboard & stage ceilings',
          run: () => onOpenSettings('limits'),
        },
        {
          id: 'act-audit',
          label: 'Open Security Audit Log',
          hint: 'Security · Moderation, role & channel events',
          run: () => onOpenSettings('audit'),
        },
      );
    }
    if (canGovernMembers) {
      list.push({
        id: 'act-members-governance',
        label: 'Open Members & Account Governance',
        hint: 'Moderation · Active, kicked & banned accounts',
        run: () => onOpenSettings('members'),
      });
    }
    if (self?.isInstanceAdmin) {
      list.push({
        id: 'act-backups',
        label: 'Open Sovereign Vault & Backups',
        hint: 'Owner · Disaster recovery & encrypted backups',
        run: () => onOpenSettings('backups'),
      });
    }

    list.push(
      {
        id: 'act-profile-settings',
        label: 'Open User Settings (Profile)',
        hint: 'Profile · Avatar, banner, display name & bio',
        run: () => onOpenSettings('profile'),
      },
      {
        id: 'act-appearance',
        label: 'Customize Themes, Fonts & Appearance',
        hint: 'Appearance & Scaling · Fonts, channel list & sidebar scale, chat stream text size, themes',
        run: () => onOpenSettings('appearance'),
      },
      {
        id: 'act-audio-video',
        label: 'Open Audio & Video Settings',
        hint: 'Audio & Video · Microphone, speakers, webcam, sound FX & notifications',
        run: () => onOpenSettings('audio'),
      },
      {
        id: 'act-hotkeys',
        label: 'Configure Hotkeys, Push-to-Talk & Music Controls',
        hint: 'Hotkeys · Voice mute/deafen, PTT hold & music shortcuts',
        run: () => onOpenSettings('hotkeys'),
      },
      {
        id: 'act-toggle-guild-mute',
        label: guildMuted ? 'Unmute Guild Notifications' : 'Mute Guild Notifications',
        hint: guildMuted ? 'Notifications · Currently muted' : 'Notifications · Silence all guild alerts',
        run: () => {
          void setGuildMuted(!guildMuted);
        },
      },
      {
        id: 'act-toggle-sound-fx',
        label: soundEnabled ? 'Mute Sound Effects (FX)' : 'Enable Sound Effects (FX)',
        hint: soundEnabled ? 'Audio · Sound FX currently on' : 'Audio · Sound FX currently muted',
        run: () => setSoundEnabled(!soundEnabled),
      },
      {
        id: 'act-camera-studio',
        label: 'Open Camera & Effects Studio',
        hint: 'Video · Background blur & virtual backdrops',
        run: () => useCameraEffectsStore.getState().setStudioOpen(true),
      },
      {
        id: 'act-view-notifications',
        label: 'View Notifications & Mentions',
        hint: 'Sidebar · Open right panel Notifications tab',
        run: () => onOpenRightTab('notifications'),
      },
      {
        id: 'act-view-pins',
        label: 'View Pinned Messages',
        hint: 'Sidebar · Open right panel Pins tab',
        run: () => onOpenRightTab('pins'),
      },
      {
        id: 'act-view-members',
        label: 'View Channel Members',
        hint: 'Sidebar · Open right panel Members tab',
        run: () => onOpenRightTab('members'),
      },
      ...themePresets.map((preset) => ({
        id: `act-theme-${preset.id}`,
        label: `Switch Theme: ${preset.name}`,
        hint: 'Editable 8-color theme preset',
        run: () => {
          setTheme(preset.id);
          onClose();
        },
      })),
      {
        id: 'act-totp',
        label: 'Configure Two-Factor Authentication (TOTP)',
        hint: 'Security · Authenticator QR & settings',
        run: onOpenTotp,
      },
      {
        id: 'status-online',
        label: 'Set Presence: Online',
        hint: 'Presence',
        run: () => onChangeStatus('online'),
      },
      {
        id: 'status-idle',
        label: 'Set Presence: Idle',
        hint: 'Presence',
        run: () => onChangeStatus('idle'),
      },
      {
        id: 'status-dnd',
        label: 'Set Presence: Do Not Disturb',
        hint: 'Presence',
        run: () => onChangeStatus('dnd'),
      },
    );

    const q = query.trim().toLowerCase();
    const matchedActions = q
      ? list.filter(
          (a) =>
            a.label.toLowerCase().includes(q) ||
            a.hint.toLowerCase().includes(q) ||
            (a.keywords?.toLowerCase().includes(q) ?? false),
        )
      : list;

    const messageItems: ActionItem[] =
      q.length >= 2
        ? searchResults.map((m) => {
            const ch = channelMap.get(m.channelId);
            return {
              id: `msg-${m.id}`,
              label: `💬 ${m.author.displayName}: ${m.content.slice(0, 60)}`,
              hint: ch
                ? ch.type === 'DM' || ch.type === 'GROUP_DM'
                  ? `in ${resolveChannelName(ch)}`
                  : `in #${ch.name}`
                : 'Message match',
              run: () => {
                setActiveChannel(m.channelId);
                setTimeout(() => setHighlightedMessage(m.id), 150);
                requestComposerFocus({ revealChat: true });
              },
            };
          })
        : [];

    return [...matchedActions, ...messageItems];
  }, [
    channels,
    userChannelPreferences,
    userCategoryPreferences,
    categories,
    members,
    permissions,
    self,
    guildMuted,
    setGuildMuted,
    soundEnabled,
    setSoundEnabled,
    query,
    searchResults,
    setActiveChannel,
    setHighlightedMessage,
    requestJoinVoice,
    onOpenHelp,
    onOpenDm,
    onOpenInvite,
    onOpenNewChannel,
    onOpenTotp,
    onOpenSettings,
    onOpenRightTab,
    onChangeStatus,
    onClose,
    setTheme,
    themePresets,
  ]);

  const activeIndex = Math.min(selected, Math.max(0, actions.length - 1));

  if (!open) return null;

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-xs pt-6 sm:pt-24 px-3 sm:px-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[85dvh] flex flex-col rounded-2xl border border-[#232a3b] bg-[#11141c] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-[#232a3b] px-4 py-3 flex items-center gap-3">
          <span className="text-indigo-400 text-xs font-mono">⌘K</span>
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
              if (e.target.value.trim().length < 2) setSearchResults([]);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelected((i) => Math.min(actions.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelected((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && actions[activeIndex]) {
                e.preventDefault();
                actions[activeIndex].run();
                onClose();
              }
            }}
            placeholder="Jump to a channel, search messages, or run an action…"
            className="flex-1 bg-transparent text-sm text-white placeholder-[#5e6778] focus:outline-none"
          />
          <kbd className="rounded border border-[#232a3b] bg-[#0b0d12] px-1.5 py-0.5 text-[10px] text-[#8b95a7]">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
          {actions.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#6e778c]">No matching channels, messages, or commands</div>
          ) : (
            actions.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setSelected(idx)}
                onClick={() => {
                  item.run();
                  onClose();
                }}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-left text-xs cursor-pointer ${
                  idx === activeIndex ? 'bg-indigo-600/20 text-white' : 'text-[#c2c9d6] hover:bg-[#161a24]'
                }`}
              >
                <span className="font-medium truncate">{item.label}</span>
                <span className="text-[11px] text-[#6e778c] ml-3 shrink-0 truncate max-w-44">{item.hint}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </ModalBackdrop>
  );
}
