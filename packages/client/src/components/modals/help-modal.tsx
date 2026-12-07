'use client';

import { useEffect, useMemo, useState } from 'react';
import type { BotConfigDTO } from '@guildly/shared';
import { api } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

export interface HelpItem {
  id: string;
  title: string;
  description: string;
  /** Optional shortcut keys or syntax pills rendered alongside the item */
  keys?: string[];
  /** Optional inline code example */
  example?: string;
  /** Optional role/feature tag */
  badge?: string;
}

export interface HelpSection {
  id: string;
  title: string;
  icon: string;
  summary: string;
  accent: 'cyan' | 'indigo' | 'purple' | 'emerald' | 'amber' | 'rose';
  defaultExpanded?: boolean;
  items: HelpItem[];
}

/**
 * Expandable Help Section Registry.
 * Add new sections or items here to automatically surface them in the Help menu,
 * category filter pills, and search results.
 */
export const HELP_SECTIONS: HelpSection[] = [
  {
    id: 'navigation',
    title: 'Command Palette & Navigation',
    icon: '⌘',
    summary: 'Jump to channels, search messages, and trigger actions instantly with Ctrl+K',
    accent: 'cyan',
    defaultExpanded: true,
    items: [
      {
        id: 'nav-ctrl-k',
        title: 'Open Command Palette',
        description:
          'Jump to any text, canvas, voice, or DM channel, run workspace actions, switch themes, change presence, or open settings.',
        keys: ['Ctrl', 'K'],
        badge: 'Core',
      },
      {
        id: 'nav-search',
        title: 'Full-Text Message Search',
        description:
          'Type 2 or more characters inside the Ctrl+K Command Palette to search message history across channels you can access and jump right to a match.',
        keys: ['Ctrl', 'K'],
        example: 'type 2+ chars in palette',
      },
      {
        id: 'nav-help',
        title: 'Open Help & Reference',
        description:
          'Open this expandable reference popup anytime from the sidebar ? button, user status menu, Ctrl+K palette, or keyboard shortcut.',
        keys: ['Ctrl', '/'],
      },
      {
        id: 'nav-right-panel',
        title: 'Members, Pins & Notifications Panel',
        description:
          'Toggle the right context panel from the channel header or jump straight to Members, Pinned Messages, or Notifications via Ctrl+K.',
      },
    ],
  },
  {
    id: 'shortcuts',
    title: 'Keyboard & Composer Shortcuts',
    icon: '⌨️',
    summary: 'Fast keyboard controls for messaging, mentions, and voice stage',
    accent: 'indigo',
    defaultExpanded: true,
    items: [
      {
        id: 'sc-send',
        title: 'Send Message',
        description: 'Submit the current message and any pending attachments in the composer.',
        keys: ['Enter'],
      },
      {
        id: 'sc-newline',
        title: 'Insert New Line',
        description: 'Add a line break without sending the message.',
        keys: ['Shift', 'Enter'],
      },
      {
        id: 'sc-mention-tab',
        title: 'Autocomplete Mention',
        description: 'Accept the highlighted @member, @bot, @everyone, or @here suggestion.',
        keys: ['Tab'],
      },
      {
        id: 'sc-mention-nav',
        title: 'Navigate Mention Suggestions',
        description: 'Move through the @mention autocomplete list while typing.',
        keys: ['↑', '↓'],
      },
      {
        id: 'sc-escape',
        title: 'Dismiss or Cancel',
        description: 'Dismiss @mention autocomplete, cancel an active reply, or close open modals.',
        keys: ['Esc'],
      },
      {
        id: 'sc-voice-fs',
        title: 'Voice Stage Fullscreen',
        description: 'Toggle fullscreen view while focused on a Voice & Video Stage.',
        keys: ['F'],
        badge: 'Voice',
      },
      {
        id: 'sc-custom-hotkeys',
        title: 'Customizable Voice, Push-to-Talk & Music Hotkeys',
        description:
          'Configure Push-to-Talk, Mute/Deafen, and Music Player shortcuts (Play/Pause, Skip, Previous, Stop, Mute, Volume) in User Settings → Hotkeys.',
        keys: ['User Settings', 'Hotkeys'],
        badge: 'Customizable',
      },
    ],
  },
  {
    id: 'messaging',
    title: 'Messaging, Mentions & Rich Media',
    icon: '💬',
    summary: 'Mentions, Markdown formatting, file uploads, and interactive cards',
    accent: 'emerald',
    items: [
      {
        id: 'msg-mentions',
        title: 'Mention Members & Bots',
        description:
          'Type @ followed by a username or display name to notify a member or invoke an AI bot directly in channels with AI Agents enabled.',
        example: '@guildly-ai summarize our recent discussion',
      },
      {
        id: 'msg-broadcast-mentions',
        title: 'Channel Broadcast Mentions',
        description:
          'Use @everyone to notify all channel members or @here to notify currently online members (subject to role permissions).',
        example: '@here',
      },
      {
        id: 'msg-markdown',
        title: 'Markdown & Code Blocks',
        description:
          'Format messages with bold, italics, strikethrough, quotes, inline code, and syntax-highlighted fenced code blocks.',
        example: '**bold** · *italic* · `code` · ```ts ... ```',
      },
      {
        id: 'msg-uploads',
        title: 'Attachments, Paste & Drag-and-Drop',
        description:
          'Upload images, videos, audio, and documents by clicking the attachment button, pasting from clipboard, or dragging files into the chat window.',
      },
      {
        id: 'msg-links',
        title: 'Link Previews & Media Players',
        description:
          'Web links automatically unfurl into OpenGraph preview cards and playable media embeds (YouTube, Spotify, SoundCloud, Vimeo, TikTok, Twitch, Reddit).',
      },
    ],
  },
  {
    id: 'channels',
    title: 'Channels & Collaborative Spaces',
    icon: '◈',
    summary: 'Text rooms, Web Canvases, Voice Stages, and DMs',
    accent: 'purple',
    items: [
      {
        id: 'ch-text',
        title: '# Text & Announcement Channels',
        description:
          'Real-time community channels with threaded replies, reactions, message pinning, role-based access control, and optional per-channel AI bot assignment (with or without requiring @mentions).',
      },
      {
        id: 'ch-canvas',
        title: '◈ Interactive Web Canvas',
        description:
          'Shared collaborative workspace paired with channel chat. Switch between Full Board, Split View, and Chat Only in the channel header.',
      },
      {
        id: 'ch-dm',
        title: '⊕ Direct & Group DMs',
        description:
          'Start private 1-on-1 or multi-member conversations from the sidebar or Ctrl+K, with controls to add members or clear local history.',
      },
    ],
  },
  {
    id: 'voice',
    title: 'Voice Stage, Music & Camera Studio',
    icon: '🎙️',
    summary: 'WebRTC voice/video, screen sharing, whiteboard, music player & soundboard',
    accent: 'amber',
    items: [
      {
        id: 'voice-rtc',
        title: 'Peer-to-Peer Voice, Video & Screen Share',
        description:
          'Join a Voice Stage channel to stream encrypted mic audio, camera feeds, and screen shares with per-user volume sliders.',
      },
      {
        id: 'voice-camera',
        title: 'Camera & Effects Studio',
        description:
          'Apply real-time AI background blur, procedural virtual backdrops, or device-local custom background images before or during calls.',
      },
      {
        id: 'voice-music',
        title: 'Shared Music Player & Playlists',
        description:
          'Queue local audio tracks, YouTube URLs/playlists, and saved custom playlists synchronized across everyone in the voice stage.',
      },
      {
        id: 'voice-soundboard',
        title: 'Soundboard & Collaborative Whiteboard',
        description:
          'Trigger community sound effects from the sidebar dock and draw together on the live voice stage whiteboard.',
      },
    ],
  },
  {
    id: 'moderation',
    title: 'Moderation, Security & Governance',
    icon: '🛡️',
    summary: 'Message purge, channel permissions, roles, 2FA, and backups',
    accent: 'rose',
    items: [
      {
        id: 'mod-purge',
        title: 'Bulk Message Purge',
        description:
          'Moderators and channel managers can bulk-delete recent messages (optionally filtered by user or bot) from the trash icon in the channel header.',
        badge: 'Mod',
      },
      {
        id: 'mod-channel-opts',
        title: 'Channel Options & AI Isolation',
        description:
          'Use the gear icon in the channel header to rename channels, restrict private access, assign stage hosts, or toggle AI Agent access per channel.',
        badge: 'Admin',
      },
      {
        id: 'mod-totp',
        title: 'Two-Factor Authentication (TOTP)',
        description:
          'Secure your account with an authenticator app via User Settings or the Ctrl+K Command Palette.',
      },
      {
        id: 'mod-guild',
        title: 'Roles, Audit Log & Backups',
        description:
          'Manage 64-bit RBAC roles, review the tamper-evident security audit log, configure upload/guild limits, and manage sovereign backups.',
        badge: 'Admin',
      },
    ],
  },
];

const ACCENT_STYLES: Record<
  HelpSection['accent'],
  { border: string; badge: string; iconBg: string }
> = {
  cyan: {
    border: 'border-cyan-500/30',
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    iconBg: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  },
  indigo: {
    border: 'border-indigo-500/30',
    badge: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    iconBg: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  },
  purple: {
    border: 'border-purple-500/30',
    badge: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    iconBg: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  },
  emerald: {
    border: 'border-emerald-500/30',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    iconBg: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  amber: {
    border: 'border-amber-500/30',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    iconBg: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  rose: {
    border: 'border-rose-500/30',
    badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    iconBg: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
};

export function HelpModal({
  open,
  onClose,
  onOpenCommandPalette,
}: {
  open: boolean;
  onClose: () => void;
  onOpenCommandPalette?: () => void;
}) {
  const members = useGuildStore((s) => s.members);
  const [bots, setBots] = useState<BotConfigDTO[] | null>(null);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('all');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .get<{ bots: BotConfigDTO[] }>('/api/bots')
      .then((res) => {
        if (!cancelled) setBots(res.bots.filter((b) => b.isEnabled));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  const fallbackBots = useMemo(() => {
    return Object.values(members)
      .filter((m) => m.user.isBot)
      .map((m) => ({
        id: m.userId,
        username: m.user.username,
        displayName: m.user.displayName,
        provider: 'ai',
        modelName: 'enabled',
        isDefault: false,
        enabledTools: [] as string[],
      }));
  }, [members]);

  const allActiveBots = useMemo(() => {
    return bots !== null
      ? bots.map((b) => ({
          id: b.id,
          username: b.username,
          displayName: b.displayName,
          provider: b.provider,
          modelName: b.modelName,
          isDefault: b.isDefault,
          enabledTools: b.enabledTools,
        }))
      : fallbackBots;
  }, [bots, fallbackBots]);

  const activeBots = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allActiveBots;
    return allActiveBots.filter(
      (b) =>
        b.username.toLowerCase().includes(q) ||
        b.displayName.toLowerCase().includes(q) ||
        b.provider.toLowerCase().includes(q) ||
        b.modelName.toLowerCase().includes(q) ||
        b.enabledTools.some((t) => t.toLowerCase().includes(q)) ||
        'ai bot agent mention'.includes(q),
    );
  }, [allActiveBots, search]);

  const isSearching = search.trim().length > 0;

  const filteredSections = useMemo(() => {
    const q = search.trim().toLowerCase();
    return HELP_SECTIONS.filter(
      (sec) => isSearching || activeCategory === 'all' || activeCategory === sec.id,
    )
      .map((sec) => {
        if (!q) return sec;
        const sectionMatches =
          sec.title.toLowerCase().includes(q) || sec.summary.toLowerCase().includes(q);
        const matchingItems = sec.items.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.description.toLowerCase().includes(q) ||
            (item.example?.toLowerCase().includes(q) ?? false) ||
            (item.badge?.toLowerCase().includes(q) ?? false) ||
            (item.keys?.some((k) => k.toLowerCase().includes(q)) ?? false),
        );
        if (sectionMatches && matchingItems.length === 0) return sec;
        return { ...sec, items: matchingItems };
      })
      .filter((sec) => sec.items.length > 0);
  }, [activeCategory, isSearching, search]);

  if (!open) return null;

  const showBotsSection = isSearching
    ? activeBots.length > 0
    : activeCategory === 'all' || activeCategory === 'bots';

  const selectedSection = HELP_SECTIONS.find((s) => s.id === activeCategory) ?? null;

  const headerTitle = isSearching
    ? `Search Results for "${search.trim()}"`
    : activeCategory === 'all'
      ? 'All Help & Reference Topics'
      : activeCategory === 'bots'
        ? 'Active AI Agents'
        : selectedSection?.title ?? 'Help & Reference';

  const headerSubtitle = isSearching
    ? 'Searching across all reference groups and active AI agents'
    : activeCategory === 'all'
      ? 'Browse shortcuts, AI bot mentions, channels, voice stage, and moderation tools.'
      : activeCategory === 'bots'
        ? 'Mention any active bot directly in chat with @username, or turn off Require @mention in any channel.'
        : selectedSection?.summary ?? '';

  function selectCategory(id: string) {
    setActiveCategory(id);
    if (search) setSearch('');
  }

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2.5 sm:p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-5xl h-[700px] max-h-[90dvh] rounded-2xl border border-cyan-500/35 bg-[#0b111c] shadow-2xl flex flex-col md:flex-row overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Sidebar — Parent Groups */}
        <div className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-[#1c2638] bg-[#080d16] flex flex-col">
          <div className="h-14 px-4 border-b border-[#1c2638] flex items-center justify-between gap-2.5 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-8 w-8 rounded-lg border border-cyan-400/40 bg-cyan-500/15 flex items-center justify-center text-cyan-300 font-bold text-sm shrink-0">
                ?
              </div>
              <div className="min-w-0">
                <h2 className="text-xs font-bold text-white truncate">Help &amp; Reference</h2>
                <p className="text-[10px] text-[#7c92ae] truncate">Quick Guide</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close help menu"
              className="md:hidden rounded-lg p-1.5 text-[#8b95a7] hover:text-white hover:bg-[#1a2438] transition-colors cursor-pointer"
            >
              ✕
            </button>
          </div>

          <nav className="p-2.5 md:p-3 flex flex-row md:flex-col gap-1 overflow-x-auto md:overflow-y-auto flex-1">
            <div className="hidden md:block px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#60738e]">
              Reference Groups
            </div>

            <button
              type="button"
              onClick={() => selectCategory('all')}
              className={`shrink-0 whitespace-nowrap md:whitespace-normal md:w-full flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
                !isSearching && activeCategory === 'all'
                  ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-400/40'
                  : 'text-[#9aa3b5] hover:bg-[#121a2a] hover:text-white border border-transparent'
              }`}
            >
              <span className="shrink-0">📚</span>
              <span className="truncate">All Topics</span>
            </button>

            <button
              type="button"
              onClick={() => selectCategory('bots')}
              className={`shrink-0 whitespace-nowrap md:whitespace-normal md:w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
                !isSearching && activeCategory === 'bots'
                  ? 'bg-purple-500/20 text-purple-200 border border-purple-400/45'
                  : 'text-[#9aa3b5] hover:bg-[#121a2a] hover:text-white border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="text-purple-300 shrink-0">✦</span>
                <span className="truncate">AI Agents</span>
              </span>
              <span className="rounded-full bg-purple-500/15 border border-purple-500/30 px-1.5 py-0.5 text-[10px] font-mono text-purple-200 shrink-0">
                {allActiveBots.length}
              </span>
            </button>

            <div className="hidden md:block my-1.5 border-t border-[#162032]" />

            {HELP_SECTIONS.map((sec) => {
              const isSelected = !isSearching && activeCategory === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => selectCategory(sec.id)}
                  className={`shrink-0 whitespace-nowrap md:whitespace-normal md:w-full flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-400/40'
                      : 'text-[#9aa3b5] hover:bg-[#121a2a] hover:text-white border border-transparent'
                  }`}
                >
                  <span className="shrink-0 w-4 text-center">{sec.icon}</span>
                  <span className="truncate">{sec.title}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Right Content Pane */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Top Bar: Group Heading + Search + Close */}
          <div className="min-h-14 px-5 py-2.5 border-b border-[#1c2638] bg-[#080d16] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-white truncate">{headerTitle}</h3>
              {headerSubtitle && (
                <p className="text-[11px] text-[#8ba1bd] truncate mt-0.5">{headerSubtitle}</p>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="flex items-center gap-2 rounded-lg border border-[#233147] bg-[#070c14] px-2.5 py-1.5 w-52 sm:w-64 focus-within:border-cyan-400/60 transition-colors">
                <span className="text-xs text-cyan-400">🔍</span>
                <input
                  type="text"
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search help…"
                  className="flex-1 min-w-0 bg-transparent text-xs text-white placeholder-[#60738e] focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="text-[10px] text-[#8b95a7] hover:text-white cursor-pointer shrink-0"
                  >
                    ✕
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close help menu"
                className="hidden md:flex items-center justify-center rounded-lg p-1.5 text-[#8b95a7] hover:text-white hover:bg-[#1a2438] transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>
          </div>

          {/* Scrollable Reference Items */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Dynamic Active AI Agents Section */}
            {showBotsSection && (
              <div className="rounded-xl border border-purple-500/30 bg-[#101424] overflow-hidden">
                <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#1e263b]">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="h-8 w-8 rounded-lg border border-purple-500/35 bg-purple-500/15 text-purple-300 flex items-center justify-center text-sm shrink-0">
                      ✦
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-white">
                          Active AI Agents (Mention with @username)
                        </span>
                        <span className="rounded-full border border-purple-500/30 bg-purple-500/15 px-2 py-0.5 text-[10px] font-mono text-purple-200">
                          {activeBots.length} active
                        </span>
                      </div>
                      <p className="text-xs text-[#8ba1bd] truncate">
                        Mention any active bot directly in chat, or turn off Require @mention in any channel
                      </p>
                    </div>
                  </div>
                </div>

                <div className="bg-[#0b0f1b] px-4 py-3.5">
                  {activeBots.length === 0 ? (
                    <p className="text-xs text-[#8b95a7]">
                      No enabled AI bots are currently configured. Admins can add or enable bots in{' '}
                      <strong className="text-purple-200">AI Bot Studio</strong>.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {activeBots.map((bot) => (
                        <div
                          key={bot.id}
                          className="rounded-xl border border-purple-500/25 bg-[#121629] px-3 py-2.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono text-xs font-semibold text-purple-200">
                                @{bot.username}
                              </span>
                              <span className="text-xs text-[#9aa3b5] ml-1.5 truncate">
                                ({bot.displayName})
                              </span>
                            </div>
                            {bot.isDefault && (
                              <span className="rounded border border-purple-400/40 bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-medium text-purple-200 shrink-0">
                                Default
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-[#8ba1bd]">
                            {bot.provider}/{bot.modelName}
                          </div>
                          {bot.enabledTools.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {bot.enabledTools.map((tool) => (
                                <span
                                  key={tool}
                                  className="rounded bg-[#1a2038] border border-[#2a3352] px-1.5 py-0.5 text-[10px] font-mono text-[#b9c4de]"
                                >
                                  {tool}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Reference Sections */}
            {filteredSections.map((section) => {
              const styles = ACCENT_STYLES[section.accent];

              return (
                <div
                  key={section.id}
                  className={`rounded-xl border ${styles.border} bg-[#0f1623] overflow-hidden`}
                >
                  <div className="flex items-center gap-3 px-4 py-3 border-b border-[#1c2638]">
                    <span
                      className={`h-8 w-8 rounded-lg border ${styles.iconBg} flex items-center justify-center text-sm font-semibold shrink-0`}
                    >
                      {section.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-white">{section.title}</span>
                        <span
                          className={`rounded-full border ${styles.badge} px-2 py-0.5 text-[10px] font-mono`}
                        >
                          {section.items.length}
                        </span>
                      </div>
                      <p className="text-xs text-[#8ba1bd] truncate">{section.summary}</p>
                    </div>
                  </div>

                  <div className="bg-[#0a101b] divide-y divide-[#172030]">
                    {section.items.map((item) => (
                      <div
                        key={item.id}
                        className="px-4 py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-white">{item.title}</span>
                            {item.badge && (
                              <span
                                className={`rounded border ${styles.badge} px-1.5 py-0.5 text-[10px] font-medium`}
                              >
                                {item.badge}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#9fb2c9] leading-relaxed">
                            {item.description}
                          </p>
                          {item.example && (
                            <div className="pt-0.5">
                              <code className="inline-block rounded-md border border-[#233147] bg-[#070c14] px-2 py-0.5 font-mono text-[11px] text-cyan-200">
                                {item.example}
                              </code>
                            </div>
                          )}
                        </div>

                        {item.keys && item.keys.length > 0 && (
                          <div className="flex items-center gap-1 shrink-0 sm:pt-0.5">
                            {item.keys.map((k, idx) => (
                              <span key={`${item.id}-k-${idx}`} className="inline-flex items-center gap-1">
                                {idx > 0 && <span className="text-[10px] text-[#60738e]">+</span>}
                                <kbd className="rounded-md border border-[#2b3952] bg-[#131d2e] px-2 py-0.5 font-mono text-[11px] text-cyan-200 shadow-xs">
                                  {k}
                                </kbd>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}

            {!showBotsSection && filteredSections.length === 0 && (
              <div className="rounded-xl border border-[#1c2638] bg-[#0d1421] py-10 text-center text-xs text-[#8ba1bd]">
                No help topics matched &ldquo;{search}&rdquo;. Try clearing the search filter.
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="border-t border-[#1c2638] bg-[#080d16] px-5 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="text-[11px] text-[#8ba1bd]">
              Tip: Press{' '}
              <kbd className="rounded border border-[#2b3952] bg-[#131d2e] px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                Ctrl+K
              </kbd>{' '}
              for channels, search, themes &amp; actions.
            </div>
            <div className="flex items-center gap-2">
              {onOpenCommandPalette && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCommandPalette();
                  }}
                  className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-1.5 text-xs font-medium text-cyan-200 transition-colors cursor-pointer"
                >
                  Open Ctrl+K Palette
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#232a3b] bg-[#111827] hover:bg-[#1a2438] px-3.5 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
}
