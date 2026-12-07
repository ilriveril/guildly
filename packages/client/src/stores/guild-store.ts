'use client';

import { create } from 'zustand';
import {
  canViewChannel,
  computePermissions,
  isChannelMuteActive,
  parsePermissions,
  resolveGuildLimits,
  shouldNotifyForMessage,
  TYPING_TIMEOUT_MS,
  type BotSummaryDTO,
  type CategoryDTO,
  type CanvasStateDTO,
  type ChannelDTO,
  type ChannelNotificationSetting,
  type CustomEmojiDTO,
  type GuildDTO,
  type GuildSnapshot,
  type MemberDTO,
  type MessageDTO,
  type NotificationLevel,
  type RoleDTO,
  type SelfUser,
  type ServerFrame,
  type UserCategoryPreferenceDTO,
  type UserChannelPreferenceDTO,
  type VoiceParticipantState,
  type VoiceMusicStateDTO,
  type VoiceWhiteboardStateDTO,
} from '@guildly/shared';
import { api } from '@/lib/api';
import type { ConnectionState } from '@/lib/gateway';
import { soundFx, useSoundSettingsStore } from '@/lib/sound-fx';
import {
  checkMessageMention,
  loadStoredNotifications,
  persistNotifications,
  type PersonalNotification,
} from '@/lib/notifications';
import { updateAppBadge } from '@/lib/pwa';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useSoundboardStore } from '@/stores/soundboard-store';
import { useEntrySoundStore } from '@/stores/entry-sound-store';

function syncNotificationsAndBadge(notifs: PersonalNotification[]): void {
  persistNotifications(notifs);
  const unreadCount = notifs.filter((n) => !n.read).length;
  updateAppBadge(unreadCount);
}

const initialNotifications = loadStoredNotifications();
if (typeof window !== 'undefined') {
  updateAppBadge(initialNotifications.filter((n) => !n.read).length);
}

export type ChatMessage = MessageDTO & { nonce?: string; pending?: boolean; failed?: boolean; error?: string };

export interface ChannelMessages {
  items: ChatMessage[];
  loaded: boolean;
  loading: boolean;
  hasMore: boolean;
}

function deriveSelfPermissions(
  selfId: string | undefined,
  members: Record<string, MemberDTO>,
  roles: RoleDTO[],
  fallback: bigint,
): bigint {
  if (!selfId) return fallback;
  const me = members[selfId];
  if (!me) return fallback;
  const roleMap = new Map(roles.map((r) => [r.id, parsePermissions(r.permissions)]));
  return computePermissions(me.roleIds.map((id) => roleMap.get(id) ?? 0n));
}

function normalizeGuild(guild: GuildDTO): GuildDTO {
  return {
    ...guild,
    limits: resolveGuildLimits(guild.limits),
  };
}

function toUserChannelPrefMap(
  prefs: readonly UserChannelPreferenceDTO[] | undefined,
): Record<string, UserChannelPreferenceDTO> {
  const map: Record<string, UserChannelPreferenceDTO> = {};
  for (const p of prefs ?? []) {
    map[p.channelId] = p;
  }
  return map;
}

function toUserCategoryPrefMap(
  prefs: readonly UserCategoryPreferenceDTO[] | undefined,
): Record<string, UserCategoryPreferenceDTO> {
  const map: Record<string, UserCategoryPreferenceDTO> = {};
  for (const p of prefs ?? []) {
    if (p.hidden || (p.position !== undefined && p.position !== null)) {
      map[p.categoryId] = {
        categoryId: p.categoryId,
        hidden: Boolean(p.hidden),
        position: p.position ?? null,
      };
    }
  }
  return map;
}

export function sortCategoriesForUser(
  categories: readonly CategoryDTO[],
  preferences: Record<string, UserCategoryPreferenceDTO>,
): CategoryDTO[] {
  return [...categories].sort((a, b) => {
    const posA = preferences[a.id]?.position;
    const posB = preferences[b.id]?.position;
    const hasA = posA !== undefined && posA !== null;
    const hasB = posB !== undefined && posB !== null;
    if (hasA && hasB && posA !== posB) return posA - posB;
    if (hasA !== hasB) return hasA ? -1 : 1;
    return a.position - b.position || a.name.localeCompare(b.name);
  });
}

function isChannelEffectivelyHidden(
  channel: Pick<ChannelDTO, 'id' | 'type' | 'categoryId'>,
  channelPrefs: Record<string, UserChannelPreferenceDTO>,
  categoryPrefs: Record<string, UserCategoryPreferenceDTO>,
  defaultCategoryId?: string | null,
): boolean {
  if (channelPrefs[channel.id]?.hidden) return true;
  if (channel.type === 'DM' || channel.type === 'GROUP_DM') return false;
  const effectiveCatId = channel.categoryId ?? defaultCategoryId ?? null;
  return Boolean(effectiveCatId && categoryPrefs[effectiveCatId]?.hidden);
}

export function sortChannelsForUser(
  channels: readonly ChannelDTO[],
  preferences: Record<string, UserChannelPreferenceDTO>,
): ChannelDTO[] {
  return [...channels].sort((a, b) => {
    const posA = preferences[a.id]?.position;
    const posB = preferences[b.id]?.position;
    const hasA = posA !== undefined && posA !== null;
    const hasB = posB !== undefined && posB !== null;
    if (hasA && hasB && posA !== posB) return posA - posB;
    if (hasA !== hasB) return hasA ? -1 : 1;
    return a.position - b.position || a.name.localeCompare(b.name);
  });
}

interface GuildState {
  connection: ConnectionState;
  connectionDetail?: string;
  ready: boolean;

  guild: GuildDTO | null;
  self: SelfUser | null;
  permissions: bigint;
  categories: CategoryDTO[];
  channels: ChannelDTO[];
  roles: RoleDTO[];
  members: Record<string, MemberDTO>;
  emojis: CustomEmojiDTO[];
  bots: BotSummaryDTO[];

  activeChannelId: string | null;
  messages: Record<string, ChannelMessages>;
  pins: Record<string, MessageDTO[]>;
  canvases: Record<string, CanvasStateDTO>;
  calendarRevisions: Record<string, number>;
  voiceStates: VoiceParticipantState[];
  voiceMusicStates: Record<string, VoiceMusicStateDTO>;
  voiceWhiteboards: Record<string, VoiceWhiteboardStateDTO>;
  replyingTo: Record<string, MessageDTO | null>;
  highlightedMessageId: string | null;
  /** channelId → userId → expiry timestamp */
  typing: Record<string, Record<string, number>>;
  /** messageId → live AI stream info */
  streamingMessages: Record<string, { provider: string; modelName: string }>;
  unread: Record<string, boolean>;
  unreadMentions: Record<string, number>;
  channelNotifications: Record<string, ChannelNotificationSetting>;
  userChannelPreferences: Record<string, UserChannelPreferenceDTO>;
  userCategoryPreferences: Record<string, UserCategoryPreferenceDTO>;
  activeChatHidden: boolean;
  hiddenChatUnread: Record<string, number>;
  hiddenChatMentions: Record<string, number>;
  notifications: PersonalNotification[];
  toastNotification: PersonalNotification | null;
  guildMuted: boolean;
  pendingNavigation: { channelId: string; messageId?: string | null } | null;

  setConnection(state: ConnectionState, detail?: string): void;
  applySnapshot(snapshot: GuildSnapshot): void;
  setActiveChannel(channelId: string, opts?: { revealChat?: boolean }): void;
  setActiveChatHidden(hidden: boolean): void;
  markChannelRead(channelId: string): void;
  setPendingNavigation(channelId: string, messageId?: string | null): void;
  setSelf(self: SelfUser, member?: MemberDTO): void;
  setGuildMuted(muted: boolean): Promise<void>;
  setChannelNotification(channelId: string, level: NotificationLevel, mutedUntil?: string | null): Promise<void>;
  setChannelHidden(channelId: string, hidden: boolean): Promise<void>;
  setCategoryHidden(categoryId: string, hidden: boolean): Promise<void>;
  reorderPersonalChannels(channelIds: string[]): Promise<void>;
  reorderPersonalCategories(categoryIds: string[]): Promise<void>;
  resetChannelPreferences(): Promise<void>;
  pruneExpiredChannelMutes(): void;
  setGuild(guild: GuildDTO): void;
  setReplyingTo(channelId: string, message: MessageDTO | null): void;
  setHighlightedMessage(messageId: string | null): void;
  setPins(channelId: string, pins: MessageDTO[]): void;
  setCanvas(channelId: string, canvas: CanvasStateDTO): void;
  setRoles(roles: RoleDTO[]): void;
  setCategories(categories: CategoryDTO[]): void;
  upsertCategory(category: CategoryDTO): void;
  deleteCategory(categoryId: string, fallbackCategoryId?: string | null): void;
  upsertChannel(channel: ChannelDTO): void;
  beginHistory(channelId: string): void;
  applyHistory(channelId: string, items: MessageDTO[], hasMore: boolean, mode: 'replace' | 'prepend'): void;
  addOptimistic(message: ChatMessage): void;
  failOptimistic(nonce: string, error: string): void;
  removeMessage(channelId: string, nonceOrId: string): void;
  handleFrame(frame: ServerFrame): void;
  pruneTyping(): void;
  dismissToast(): void;
  markNotificationRead(id: string): void;
  markAllNotificationsRead(): void;
  clearNotifications(): void;
  removeNotification(id: string): void;
  reset(): void;
}

const LAST_CHANNEL_KEY = 'guildly:lastChannel';
const PENDING_NAV_KEY = 'guildly:pendingNavigation';

function loadStoredPendingNavigation(): { channelId: string; messageId?: string | null } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_NAV_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { channelId?: unknown; messageId?: unknown };
    if (typeof parsed?.channelId !== 'string' || !parsed.channelId) return null;
    return {
      channelId: parsed.channelId,
      messageId: typeof parsed.messageId === 'string' && parsed.messageId ? parsed.messageId : null,
    };
  } catch {
    return null;
  }
}

function saveStoredPendingNavigation(nav: { channelId: string; messageId?: string | null } | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (nav) {
      window.sessionStorage.setItem(PENDING_NAV_KEY, JSON.stringify(nav));
    } else {
      window.sessionStorage.removeItem(PENDING_NAV_KEY);
    }
  } catch {}
}

const emptyChannel = (): ChannelMessages => ({ items: [], loaded: false, loading: false, hasMore: true });

const initial = {
  connection: 'idle' as ConnectionState,
  connectionDetail: undefined,
  ready: false,
  guild: null,
  self: null,
  permissions: 0n,
  categories: [],
  channels: [],
  roles: [],
  members: {},
  emojis: [],
  bots: [],
  activeChannelId: null,
  messages: {},
  pins: {},
  canvases: {},
  calendarRevisions: {},
  voiceStates: [],
  voiceMusicStates: {},
  voiceWhiteboards: {},
  replyingTo: {},
  highlightedMessageId: null,
  typing: {},
  streamingMessages: {},
  unread: {},
  unreadMentions: {},
  channelNotifications: {} as Record<string, ChannelNotificationSetting>,
  userChannelPreferences: {} as Record<string, UserChannelPreferenceDTO>,
  userCategoryPreferences: {} as Record<string, UserCategoryPreferenceDTO>,
  activeChatHidden: false,
  hiddenChatUnread: {} as Record<string, number>,
  hiddenChatMentions: {} as Record<string, number>,
  notifications: loadStoredNotifications(),
  toastNotification: null,
  guildMuted: false,
  pendingNavigation: null as { channelId: string; messageId?: string | null } | null,
};

export const useGuildStore = create<GuildState>()((set, get) => ({
  ...initial,

  setConnection: (connection, connectionDetail) => set({ connection, connectionDetail }),

  setPendingNavigation: (channelId, messageId = null) => {
    const nav = { channelId, messageId };
    saveStoredPendingNavigation(nav);
    set({ pendingNavigation: nav });
  },

  applySnapshot: (s) => {
    const members: Record<string, MemberDTO> = {};
    for (const m of s.members) members[m.userId] = m;

    const pending = get().pendingNavigation ?? loadStoredPendingNavigation();
    saveStoredPendingNavigation(null);

    const userChannelPreferences = toUserChannelPrefMap(s.userChannelPreferences);
    const userCategoryPreferences = toUserCategoryPrefMap(s.userCategoryPreferences);
    const defaultCategoryId = s.categories[0]?.id ?? null;
    const nonHiddenChannels = s.channels.filter(
      (c) =>
        !isChannelEffectivelyHidden(
          c,
          userChannelPreferences,
          userCategoryPreferences,
          defaultCategoryId,
        ),
    );

    const current = get().activeChannelId;
    const stored = typeof window !== 'undefined' ? window.localStorage.getItem(LAST_CHANNEL_KEY) : null;
    const pendingChannelId =
      pending?.channelId && s.channels.some((c) => c.id === pending.channelId)
        ? pending.channelId
        : null;
    const pick =
      [pendingChannelId, current].find((id) => id && s.channels.some((c) => c.id === id)) ??
      (stored && nonHiddenChannels.some((c) => c.id === stored) ? stored : null) ??
      sortChannelsForUser(
        nonHiddenChannels.filter((c) => c.type === 'TEXT'),
        userChannelPreferences,
      )[0]?.id ??
      nonHiddenChannels[0]?.id ??
      s.channels.find((c) => c.type === 'TEXT')?.id ??
      s.channels[0]?.id ??
      null;

    const nowMs = Date.now();
    const channelNotifications: Record<string, ChannelNotificationSetting> = {};
    for (const setting of s.channelNotificationSettings ?? []) {
      if (setting.level === 'NONE' && setting.mutedUntil) {
        const untilMs = Date.parse(setting.mutedUntil);
        if (Number.isFinite(untilMs) && untilMs <= nowMs) continue;
      }
      if (setting.level !== 'DEFAULT') {
        channelNotifications[setting.channelId] = setting;
      }
    }

    const pickedChannel = s.channels.find((c) => c.id === pick);
    const willHighlight =
      Boolean(pendingChannelId && pick === pendingChannelId && pending?.messageId) ||
      Boolean(get().highlightedMessageId);
    const initialHidden =
      pick !== current && pickedChannel?.type === 'VOICE_STAGE' && !willHighlight
        ? true
        : pick === current
          ? get().activeChatHidden
          : false;

    const statePatch: Partial<GuildState> = {};
    if (pendingChannelId && pick === pendingChannelId) {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(LAST_CHANNEL_KEY, pick);
      }
      if (!initialHidden) {
        const nextNotifs = get().notifications.map((n) =>
          n.channelId === pick ? { ...n, read: true } : n,
        );
        syncNotificationsAndBadge(nextNotifs);
        statePatch.notifications = nextNotifs;
        statePatch.unread = { ...get().unread, [pick]: false };
        statePatch.unreadMentions = { ...get().unreadMentions, [pick]: 0 };
        statePatch.hiddenChatUnread = { ...get().hiddenChatUnread, [pick]: 0 };
        statePatch.hiddenChatMentions = { ...get().hiddenChatMentions, [pick]: 0 };
      }
      if (pending?.messageId) {
        statePatch.highlightedMessageId = pending.messageId;
      }
    }

    set({
      ready: true,
      guild: normalizeGuild(s.guild),
      self: s.self,
      guildMuted: s.self?.notificationsMuted ?? false,
      channelNotifications,
      userChannelPreferences,
      userCategoryPreferences,
      permissions: parsePermissions(s.permissions),
      categories: s.categories,
      channels: s.channels,
      roles: s.roles,
      members,
      emojis: [...(s.emojis ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
      bots: s.bots ?? [],
      voiceStates: s.voiceStates ?? [],
      voiceMusicStates: Object.fromEntries(
        Object.entries(s.voiceMusicStates ?? {}).map(([cid, state]) => [
          cid,
          { ...state, localUpdatedAt: Date.now() },
        ]),
      ),
      voiceWhiteboards: s.voiceWhiteboardStates ?? {},
      activeChannelId: pick,
      activeChatHidden: initialHidden,
      pendingNavigation: null,
      messages: Object.fromEntries(
        Object.entries(get().messages).map(([id, ch]) => [id, { ...ch, loaded: false }]),
      ),
      ...statePatch,
    });

    useSoundSettingsStore
      .getState()
      .hydrateServerSounds(s.notificationSounds ?? [], s.notificationSoundPreferences ?? {});
    useEntrySoundStore.getState().hydrateEntrySound(s.entrySound ?? null);
  },

  setActiveChannel: (channelId, opts) => {
    if (typeof window !== 'undefined') window.localStorage.setItem(LAST_CHANNEL_KEY, channelId);
    set((st) => {
      const target = st.channels.find((c) => c.id === channelId);
      const opensHiddenChat =
        target?.type === 'VOICE_STAGE' && !opts?.revealChat && !st.highlightedMessageId;

      if (opensHiddenChat) {
        const seededMentions = Math.max(
          st.hiddenChatMentions[channelId] ?? 0,
          st.unreadMentions[channelId] ?? 0,
        );
        const seededUnread = Math.max(
          st.hiddenChatUnread[channelId] ?? 0,
          seededMentions,
          st.unread[channelId] ? 1 : 0,
        );
        return {
          activeChannelId: channelId,
          activeChatHidden: true,
          hiddenChatUnread:
            seededUnread > 0
              ? { ...st.hiddenChatUnread, [channelId]: seededUnread }
              : st.hiddenChatUnread,
          hiddenChatMentions:
            seededMentions > 0
              ? { ...st.hiddenChatMentions, [channelId]: seededMentions }
              : st.hiddenChatMentions,
        };
      }

      const nextNotifs = st.notifications.map((n) =>
        n.channelId === channelId ? { ...n, read: true } : n,
      );
      syncNotificationsAndBadge(nextNotifs);
      return {
        activeChannelId: channelId,
        activeChatHidden: false,
        unread: { ...st.unread, [channelId]: false },
        unreadMentions: { ...st.unreadMentions, [channelId]: 0 },
        hiddenChatUnread: { ...st.hiddenChatUnread, [channelId]: 0 },
        hiddenChatMentions: { ...st.hiddenChatMentions, [channelId]: 0 },
        notifications: nextNotifs,
      };
    });
  },

  setActiveChatHidden: (hidden) => {
    if (get().activeChatHidden === hidden) return;
    set({ activeChatHidden: hidden });
  },

  markChannelRead: (channelId) => {
    set((st) => {
      const hasUnreadFlag = Boolean(st.unread[channelId]);
      const hasMentions = (st.unreadMentions[channelId] ?? 0) > 0;
      const hasHiddenUnread = (st.hiddenChatUnread[channelId] ?? 0) > 0;
      const hasHiddenMentions = (st.hiddenChatMentions[channelId] ?? 0) > 0;
      const hasUnreadNotifs = st.notifications.some((n) => n.channelId === channelId && !n.read);

      if (!hasUnreadFlag && !hasMentions && !hasHiddenUnread && !hasHiddenMentions && !hasUnreadNotifs) {
        return {};
      }

      let nextNotifs = st.notifications;
      if (hasUnreadNotifs) {
        nextNotifs = st.notifications.map((n) =>
          n.channelId === channelId ? { ...n, read: true } : n,
        );
        syncNotificationsAndBadge(nextNotifs);
      }

      return {
        unread: hasUnreadFlag ? { ...st.unread, [channelId]: false } : st.unread,
        unreadMentions: hasMentions ? { ...st.unreadMentions, [channelId]: 0 } : st.unreadMentions,
        hiddenChatUnread: hasHiddenUnread
          ? { ...st.hiddenChatUnread, [channelId]: 0 }
          : st.hiddenChatUnread,
        hiddenChatMentions: hasHiddenMentions
          ? { ...st.hiddenChatMentions, [channelId]: 0 }
          : st.hiddenChatMentions,
        notifications: nextNotifs,
      };
    });
  },

  setSelf: (self, member) =>
    set((st) => {
      const myMember = member ?? st.members[self.id];
      const members = myMember
        ? {
            ...st.members,
            [self.id]: {
              ...myMember,
              user: {
                ...myMember.user,
                displayName: self.displayName,
                avatarUrl: self.avatarUrl,
                bannerUrl: self.bannerUrl,
                bio: self.bio ?? null,
              },
            },
          }
        : st.members;
      return { self, members };
    }),

  setGuildMuted: async (muted: boolean) => {
    const prevMuted = get().guildMuted;
    set({ guildMuted: muted });
    try {
      await api.patch('/api/guild/notifications/mute', { muted });
    } catch {
      set({ guildMuted: prevMuted });
    }
  },

  setChannelNotification: async (channelId, level, mutedUntil = null) => {
    const prevSetting = get().channelNotifications[channelId];
    const normalizedMutedUntil = level === 'NONE' ? (mutedUntil ?? null) : null;
    set((st) => {
      const next = { ...st.channelNotifications };
      if (level === 'DEFAULT') {
        delete next[channelId];
      } else {
        next[channelId] = {
          userId: st.self?.id ?? '',
          channelId,
          level,
          mutedUntil: normalizedMutedUntil,
        };
      }
      return { channelNotifications: next };
    });
    try {
      const res = await api.put<{ setting: ChannelNotificationSetting }>(
        `/api/channels/${channelId}/notifications`,
        { level, mutedUntil: normalizedMutedUntil },
      );
      set((st) => {
        const next = { ...st.channelNotifications };
        if (res.setting.level === 'DEFAULT') {
          delete next[channelId];
        } else {
          next[channelId] = res.setting;
        }
        return { channelNotifications: next };
      });
    } catch {
      set((st) => {
        const next = { ...st.channelNotifications };
        if (prevSetting) {
          next[channelId] = prevSetting;
        } else {
          delete next[channelId];
        }
        return { channelNotifications: next };
      });
    }
  },

  setChannelHidden: async (channelId, hidden) => {
    const prevPrefs = get().userChannelPreferences;
    const prevActive = get().activeChannelId;
    const existing = prevPrefs[channelId];
    const nextPrefs = { ...prevPrefs };
    const nextPosition = existing?.position ?? null;
    if (!hidden && nextPosition === null) {
      delete nextPrefs[channelId];
    } else {
      nextPrefs[channelId] = { channelId, hidden, position: nextPosition };
    }

    let nextActive = prevActive;
    if (hidden && prevActive === channelId) {
      const catPrefs = get().userCategoryPreferences;
      const defaultCategoryId = get().categories[0]?.id ?? null;
      const visibleGuild = sortChannelsForUser(
        get().channels.filter(
          (c) =>
            c.id !== channelId &&
            c.type !== 'DM' &&
            c.type !== 'GROUP_DM' &&
            !isChannelEffectivelyHidden(c, nextPrefs, catPrefs, defaultCategoryId),
        ),
        nextPrefs,
      );
      const fallback = visibleGuild[0] ?? get().channels.find((c) => c.id !== channelId);
      if (fallback) {
        nextActive = fallback.id;
        if (typeof window !== 'undefined') window.localStorage.setItem(LAST_CHANNEL_KEY, fallback.id);
      }
    }

    set({ userChannelPreferences: nextPrefs, activeChannelId: nextActive });
    try {
      const res = await api.patch<{ preferences: UserChannelPreferenceDTO[] }>(
        `/api/me/channel-preferences/${channelId}`,
        { hidden },
      );
      set({ userChannelPreferences: toUserChannelPrefMap(res.preferences) });
    } catch {
      set({ userChannelPreferences: prevPrefs, activeChannelId: prevActive });
    }
  },

  setCategoryHidden: async (categoryId, hidden) => {
    const prevCatPrefs = get().userCategoryPreferences;
    const prevActive = get().activeChannelId;
    const nextCatPrefs = { ...prevCatPrefs };
    const existing = nextCatPrefs[categoryId];
    const nextPosition = existing?.position ?? null;
    if (!hidden && nextPosition === null) {
      delete nextCatPrefs[categoryId];
    } else {
      nextCatPrefs[categoryId] = { categoryId, hidden, position: nextPosition };
    }

    let nextActive = prevActive;
    if (hidden && prevActive) {
      const defaultCategoryId = get().categories[0]?.id ?? null;
      const activeCh = get().channels.find((c) => c.id === prevActive);
      const activeCatId =
        activeCh && activeCh.type !== 'DM' && activeCh.type !== 'GROUP_DM'
          ? (activeCh.categoryId ?? defaultCategoryId)
          : null;
      if (activeCatId === categoryId) {
        const chPrefs = get().userChannelPreferences;
        const visibleGuild = sortChannelsForUser(
          get().channels.filter(
            (c) =>
              c.type !== 'DM' &&
              c.type !== 'GROUP_DM' &&
              !isChannelEffectivelyHidden(c, chPrefs, nextCatPrefs, defaultCategoryId),
          ),
          chPrefs,
        );
        const fallback = visibleGuild[0] ?? get().channels.find((c) => c.id !== prevActive);
        if (fallback) {
          nextActive = fallback.id;
          if (typeof window !== 'undefined') window.localStorage.setItem(LAST_CHANNEL_KEY, fallback.id);
        }
      }
    }

    set({ userCategoryPreferences: nextCatPrefs, activeChannelId: nextActive });
    try {
      const res = await api.patch<{ preferences: UserCategoryPreferenceDTO[] }>(
        `/api/me/category-preferences/${categoryId}`,
        { hidden },
      );
      set({ userCategoryPreferences: toUserCategoryPrefMap(res.preferences) });
    } catch {
      set({ userCategoryPreferences: prevCatPrefs, activeChannelId: prevActive });
    }
  },

  reorderPersonalCategories: async (categoryIds) => {
    if (categoryIds.length === 0) return;
    const prevCatPrefs = get().userCategoryPreferences;
    const nextCatPrefs = { ...prevCatPrefs };
    categoryIds.forEach((categoryId, index) => {
      const existing = nextCatPrefs[categoryId];
      nextCatPrefs[categoryId] = {
        categoryId,
        hidden: existing?.hidden ?? false,
        position: index,
      };
    });
    set({ userCategoryPreferences: nextCatPrefs });
    try {
      const res = await api.put<{ preferences: UserCategoryPreferenceDTO[] }>(
        '/api/me/category-preferences/reorder',
        { categoryIds },
      );
      set({ userCategoryPreferences: toUserCategoryPrefMap(res.preferences) });
    } catch {
      set({ userCategoryPreferences: prevCatPrefs });
    }
  },

  reorderPersonalChannels: async (channelIds) => {
    if (channelIds.length === 0) return;
    const prevPrefs = get().userChannelPreferences;
    const nextPrefs = { ...prevPrefs };
    channelIds.forEach((channelId, index) => {
      const existing = nextPrefs[channelId];
      nextPrefs[channelId] = {
        channelId,
        hidden: existing?.hidden ?? false,
        position: index,
      };
    });
    set({ userChannelPreferences: nextPrefs });
    try {
      const res = await api.put<{ preferences: UserChannelPreferenceDTO[] }>(
        '/api/me/channel-preferences/reorder',
        { channelIds },
      );
      set({ userChannelPreferences: toUserChannelPrefMap(res.preferences) });
    } catch {
      set({ userChannelPreferences: prevPrefs });
    }
  },

  resetChannelPreferences: async () => {
    const prevPrefs = get().userChannelPreferences;
    const prevCatPrefs = get().userCategoryPreferences;
    set({ userChannelPreferences: {}, userCategoryPreferences: {} });
    try {
      const res = await api.del<{
        preferences: UserChannelPreferenceDTO[];
        categoryPreferences?: UserCategoryPreferenceDTO[];
      }>('/api/me/channel-preferences');
      set({
        userChannelPreferences: toUserChannelPrefMap(res.preferences),
        userCategoryPreferences: toUserCategoryPrefMap(res.categoryPreferences),
      });
    } catch {
      set({ userChannelPreferences: prevPrefs, userCategoryPreferences: prevCatPrefs });
    }
  },

  pruneExpiredChannelMutes: () => {
    const now = Date.now();
    const current = get().channelNotifications;
    let changed = false;
    const next: Record<string, ChannelNotificationSetting> = {};
    for (const [channelId, setting] of Object.entries(current)) {
      if (setting.level === 'NONE' && setting.mutedUntil) {
        const untilMs = Date.parse(setting.mutedUntil);
        if (Number.isFinite(untilMs) && untilMs <= now) {
          changed = true;
          continue;
        }
      }
      next[channelId] = setting;
    }
    if (changed) set({ channelNotifications: next });
  },

  setGuild: (guild) => set({ guild: normalizeGuild(guild) }),

  setReplyingTo: (channelId, message) =>
    set((st) => ({ replyingTo: { ...st.replyingTo, [channelId]: message } })),

  setHighlightedMessage: (highlightedMessageId) => set({ highlightedMessageId }),

  setPins: (channelId, list) =>
    set((st) => ({ pins: { ...st.pins, [channelId]: list } })),

  setCanvas: (channelId, canvas) =>
    set((st) => ({ canvases: { ...st.canvases, [channelId]: canvas } })),

  setRoles: (roles) =>
    set((st) => {
      const sorted = [...roles].sort((a, b) => b.position - a.position || a.name.localeCompare(b.name));
      const permissions = deriveSelfPermissions(st.self?.id, st.members, sorted, st.permissions);
      return { roles: sorted, permissions };
    }),

  setCategories: (categories) =>
    set({ categories: [...categories].sort((a, b) => a.position - b.position) }),

  upsertCategory: (category) =>
    set((st) => {
      const exists = st.categories.some((c) => c.id === category.id);
      const next = exists
        ? st.categories.map((c) => (c.id === category.id ? category : c))
        : [...st.categories, category];
      return { categories: next.sort((a, b) => a.position - b.position) };
    }),

  deleteCategory: (categoryId, fallbackCategoryId) =>
    set((st) => {
      const remaining = st.categories.filter((c) => c.id !== categoryId);
      const targetCategoryId =
        fallbackCategoryId !== undefined ? fallbackCategoryId : (remaining[0]?.id ?? null);
      const channels = st.channels.map((ch) =>
        ch.categoryId === categoryId ? { ...ch, categoryId: targetCategoryId } : ch,
      );
      const nextCatPrefs = { ...st.userCategoryPreferences };
      delete nextCatPrefs[categoryId];
      return {
        categories: remaining,
        channels,
        userCategoryPreferences: nextCatPrefs,
      };
    }),

  upsertChannel: (channel) =>
    set((st) => {
      const exists = st.channels.some((c) => c.id === channel.id);
      const next = exists
        ? st.channels.map((c) => (c.id === channel.id ? channel : c))
        : [...st.channels, channel].sort((a, b) => a.position - b.position);
      return { channels: next };
    }),

  beginHistory: (channelId) =>
    set((st) => ({
      messages: { ...st.messages, [channelId]: { ...(st.messages[channelId] ?? emptyChannel()), loading: true } },
    })),

  applyHistory: (channelId, items, hasMore, mode) =>
    set((st) => {
      const prev = st.messages[channelId] ?? emptyChannel();
      let next: ChatMessage[];
      if (mode === 'prepend') {
        const known = new Set(prev.items.map((m) => m.id));
        next = [...items.filter((m) => !known.has(m.id)), ...prev.items];
      } else {
        const fetched = new Set(items.map((m) => m.id));
        next = [...items, ...prev.items.filter((m) => m.pending && !fetched.has(m.id))];
      }
      return { messages: { ...st.messages, [channelId]: { items: next, loaded: true, loading: false, hasMore } } };
    }),

  addOptimistic: (message) =>
    set((st) => {
      const ch = st.messages[message.channelId] ?? { ...emptyChannel(), loaded: true };
      return { messages: { ...st.messages, [message.channelId]: { ...ch, items: [...ch.items, message] } } };
    }),

  failOptimistic: (nonce, error) =>
    set((st) => {
      const messages = { ...st.messages };
      for (const [id, ch] of Object.entries(messages)) {
        if (ch.items.some((m) => m.nonce === nonce)) {
          messages[id] = {
            ...ch,
            items: ch.items.map((m) => (m.nonce === nonce ? { ...m, pending: false, failed: true, error } : m)),
          };
        }
      }
      return { messages };
    }),

  removeMessage: (channelId, key) =>
    set((st) => {
      const ch = st.messages[channelId];
      if (!ch) return {};
      return {
        messages: {
          ...st.messages,
          [channelId]: { ...ch, items: ch.items.filter((m) => m.nonce !== key && m.id !== key) },
        },
      };
    }),

  handleFrame: (frame) => {
    switch (frame.op) {
      case 'READY':
        get().applySnapshot(frame.d);
        return;

      case 'MESSAGE_CREATE': {
        const { message, nonce } = frame.d;
        set((st) => {
          const ch = st.messages[message.channelId];
          const isSelf = message.author.id === st.self?.id;
          const isActive = message.channelId === st.activeChannelId;
          const isChatVisible = isActive && !st.activeChatHidden;

          const typingForChannel = { ...(st.typing[message.channelId] ?? {}) };
          delete typingForChannel[message.author.id];

          const setting = st.channelNotifications[message.channelId] ?? null;
          const isChannelMuted = isChannelMuteActive(setting);

          const targetChannel = st.channels.find((c) => c.id === message.channelId);
          const myMember = st.self ? st.members[st.self.id] : undefined;
          const mentionCheck =
            !isSelf && st.self
              ? checkMessageMention(message.content, st.self, myMember?.nickname)
              : { isMentioned: false, isEveryone: false, mentionType: null };

          const patch: Partial<GuildState> = {
            typing: { ...st.typing, [message.channelId]: typingForChannel },
            unread:
              !isChatVisible && !isSelf && !isChannelMuted
                ? { ...st.unread, [message.channelId]: true }
                : st.unread,
          };

          if (!isSelf && isActive && st.activeChatHidden) {
            patch.hiddenChatUnread = {
              ...st.hiddenChatUnread,
              [message.channelId]: (st.hiddenChatUnread[message.channelId] ?? 0) + 1,
            };
            if (mentionCheck.isMentioned) {
              patch.hiddenChatMentions = {
                ...st.hiddenChatMentions,
                [message.channelId]: (st.hiddenChatMentions[message.channelId] ?? 0) + 1,
              };
            }
          }

          if (!isSelf && st.self) {
            const isDnd = myMember?.status === 'dnd';
            const { notify } = shouldNotifyForMessage({
              setting,
              guildMuted: st.guildMuted,
              dnd: isDnd,
              channelType: targetChannel?.type,
              isMentioned: mentionCheck.isMentioned,
            });

            if (notify) {
              const isDm = targetChannel?.type === 'DM' || targetChannel?.type === 'GROUP_DM';
              const isMentionOrDm = mentionCheck.isMentioned || isDm;

              if (!isChatVisible && isMentionOrDm) {
                patch.unreadMentions = {
                  ...st.unreadMentions,
                  [message.channelId]: (st.unreadMentions[message.channelId] ?? 0) + 1,
                };
              }

              const channelName =
                targetChannel?.type === 'DM'
                  ? (myMember?.nickname ?? targetChannel.name)
                  : (targetChannel?.name ?? 'channel');

              const notifType: PersonalNotification['type'] = mentionCheck.isEveryone
                ? 'everyone'
                : isDm
                  ? 'dm'
                  : mentionCheck.isMentioned
                    ? 'mention'
                    : 'message';

              const notif: PersonalNotification = {
                id: `notif-${message.id}`,
                messageId: message.id,
                channelId: message.channelId,
                channelName,
                channelType: targetChannel?.type ?? 'TEXT',
                author: message.author,
                content: message.content,
                type: notifType,
                createdAt: message.createdAt,
                read: isChatVisible,
              };

              const nextNotifs = [
                notif,
                ...st.notifications.filter((n) => n.messageId !== message.id),
              ].slice(0, 50);
              syncNotificationsAndBadge(nextNotifs);
              patch.notifications = nextNotifs;

              if (isDm) {
                soundFx.play('dm');
              } else if (mentionCheck.isMentioned) {
                soundFx.play('mention');
              } else if (!isChatVisible) {
                soundFx.play('incomingMessage');
              }

              if (!isChatVisible) {
                patch.toastNotification = notif;
              }
            }
          }

          if (ch?.loaded) {
            let items = ch.items;
            const pendingIdx = nonce ? items.findIndex((m) => m.nonce === nonce) : -1;
            if (pendingIdx >= 0) {
              items = items.slice();
              items[pendingIdx] = message;
            } else if (!items.some((m) => m.id === message.id)) {
              items = [...items, message];
            }
            patch.messages = { ...st.messages, [message.channelId]: { ...ch, items } };
          }
          return patch;
        });
        return;
      }

      case 'MESSAGE_UPDATE': {
        const { message } = frame.d;
        set((st) => {
          const ch = st.messages[message.channelId];
          const nextMessages = ch
            ? {
                ...st.messages,
                [message.channelId]: {
                  ...ch,
                  items: ch.items.map((m) => (m.id === message.id ? message : m)),
                },
              }
            : st.messages;

          const curPins = st.pins[message.channelId] ?? [];
          const nextPins = message.isPinned
            ? curPins.some((p) => p.id === message.id)
              ? curPins.map((p) => (p.id === message.id ? message : p))
              : [message, ...curPins]
            : curPins.filter((p) => p.id !== message.id);

          return {
            messages: nextMessages,
            pins: { ...st.pins, [message.channelId]: nextPins },
          };
        });
        return;
      }

      case 'MESSAGE_DELETE': {
        const { channelId, messageId } = frame.d;
        set((st) => {
          const ch = st.messages[channelId];
          const curPins = st.pins[channelId] ?? [];
          return {
            messages: ch
              ? {
                  ...st.messages,
                  [channelId]: { ...ch, items: ch.items.filter((m) => m.id !== messageId) },
                }
              : st.messages,
            pins: { ...st.pins, [channelId]: curPins.filter((p) => p.id !== messageId) },
          };
        });
        return;
      }

      case 'MESSAGE_BULK_DELETE': {
        const { channelId, messageIds } = frame.d;
        const idSet = new Set(messageIds);
        set((st) => {
          const ch = st.messages[channelId];
          const curPins = st.pins[channelId] ?? [];
          return {
            messages: ch
              ? {
                  ...st.messages,
                  [channelId]: { ...ch, items: ch.items.filter((m) => !idSet.has(m.id)) },
                }
              : st.messages,
            pins: { ...st.pins, [channelId]: curPins.filter((p) => !idSet.has(p.id)) },
          };
        });
        return;
      }

      case 'TYPING_START': {
        const { channelId, userId } = frame.d;
        if (userId === get().self?.id) return;
        set((st) => ({
          typing: {
            ...st.typing,
            [channelId]: { ...(st.typing[channelId] ?? {}), [userId]: Date.now() + TYPING_TIMEOUT_MS },
          },
        }));
        return;
      }

      case 'PRESENCE_UPDATE': {
        const { userId, status } = frame.d;
        set((st) => {
          const m = st.members[userId];
          if (!m) return {};
          const clearToast = st.self?.id === userId && status === 'dnd';
          return {
            members: { ...st.members, [userId]: { ...m, status } },
            ...(clearToast ? { toastNotification: null } : {}),
          };
        });
        return;
      }

      case 'MEMBER_JOIN':
        set((st) => ({ members: { ...st.members, [frame.d.member.userId]: frame.d.member } }));
        return;

      case 'MEMBER_UPDATE':
        set((st) => {
          const updatedMember = frame.d.member;
          const members = { ...st.members, [updatedMember.userId]: updatedMember };
          const permissions = deriveSelfPermissions(st.self?.id, members, st.roles, st.permissions);
          const isSelf = Boolean(st.self && st.self.id === updatedMember.userId);
          const self =
            isSelf && st.self
              ? {
                  ...st.self,
                  displayName: updatedMember.user.displayName,
                  avatarUrl: updatedMember.user.avatarUrl,
                  bannerUrl: updatedMember.user.bannerUrl,
                  bio: updatedMember.user.bio ?? null,
                  notificationsMuted: updatedMember.notificationsMuted ?? false,
                }
              : st.self;
          const guildMuted = isSelf ? (updatedMember.notificationsMuted ?? false) : st.guildMuted;
          const messages: typeof st.messages = {};
          for (const [chId, chState] of Object.entries(st.messages)) {
            messages[chId] = {
              ...chState,
              items: chState.items.map((m) =>
                m.author.id === updatedMember.userId
                  ? {
                      ...m,
                      author: {
                        ...m.author,
                        displayName: updatedMember.user.displayName,
                        avatarUrl: updatedMember.user.avatarUrl,
                      },
                    }
                  : m,
              ),
            };
          }
          return { members, permissions, self, messages, guildMuted };
        });
        return;

      case 'MEMBER_REMOVE':
        set((st) => {
          const members = { ...st.members };
          delete members[frame.d.userId];
          return { members };
        });
        return;

      case 'ROLE_UPSERT':
        set((st) => {
          const exists = st.roles.some((r) => r.id === frame.d.role.id);
          const roles = (
            exists
              ? st.roles.map((r) => (r.id === frame.d.role.id ? frame.d.role : r))
              : [...st.roles, frame.d.role]
          ).sort((a, b) => b.position - a.position || a.name.localeCompare(b.name));
          const permissions = deriveSelfPermissions(st.self?.id, st.members, roles, st.permissions);
          return { roles, permissions };
        });
        return;

      case 'ROLE_DELETE':
        set((st) => {
          const roles = st.roles.filter((r) => r.id !== frame.d.roleId);
          const members = Object.fromEntries(
            Object.entries(st.members).map(([uid, m]) => [
              uid,
              { ...m, roleIds: m.roleIds.filter((id) => id !== frame.d.roleId) },
            ]),
          );
          const channels = st.channels.map((ch) =>
            ch.permissionOverwrites?.some(
              (o) => o.targetType === 'ROLE' && o.targetId === frame.d.roleId,
            )
              ? {
                  ...ch,
                  permissionOverwrites: ch.permissionOverwrites.filter(
                    (o) => !(o.targetType === 'ROLE' && o.targetId === frame.d.roleId),
                  ),
                }
              : ch,
          );
          const permissions = deriveSelfPermissions(st.self?.id, members, roles, st.permissions);
          return { roles, members, channels, permissions };
        });
        return;

      case 'ROLES_REORDER':
        get().setRoles(frame.d.roles);
        return;

      case 'CATEGORY_UPSERT':
        get().upsertCategory(frame.d.category);
        return;

      case 'CATEGORIES_REORDER':
        get().setCategories(frame.d.categories);
        return;

      case 'CATEGORY_DELETE':
        get().deleteCategory(frame.d.categoryId, frame.d.fallbackCategoryId);
        return;

      case 'CHANNEL_CREATE':
        get().upsertChannel(frame.d.channel);
        return;

      case 'CHANNEL_UPDATE':
        set((st) => {
          const ch = frame.d.channel;
          const myRoleIds = (st.self && st.members[st.self.id]?.roleIds) ?? [];
          const defaultRoleId = st.roles.find((r) => r.isDefault)?.id;
          const visible = canViewChannel(st.permissions, ch, {
            userId: st.self?.id,
            roleIds: myRoleIds,
            defaultRoleId,
          });
          if (!visible) {
            const remaining = st.channels.filter((c) => c.id !== ch.id);
            const activeChannelId =
              st.activeChannelId === ch.id ? (remaining[0]?.id ?? null) : st.activeChannelId;
            return { channels: remaining, activeChannelId };
          }
          const exists = st.channels.some((c) => c.id === ch.id);
          const channels = exists
            ? st.channels.map((c) => (c.id === ch.id ? ch : c))
            : [...st.channels, ch].sort((a, b) => a.position - b.position);
          return { channels };
        });
        return;

      case 'CHANNEL_DELETE': {
        const { channelId } = frame.d;
        set((st) => {
          const remaining = st.channels.filter((c) => c.id !== channelId);
          const activeChannelId =
            st.activeChannelId === channelId
              ? (remaining.find((c) => c.type === 'TEXT')?.id ?? remaining[0]?.id ?? null)
              : st.activeChannelId;
          const nextMessages = { ...st.messages };
          delete nextMessages[channelId];
          const nextPins = { ...st.pins };
          delete nextPins[channelId];
          const nextUnread = { ...st.unread };
          delete nextUnread[channelId];
          const nextUnreadMentions = { ...st.unreadMentions };
          delete nextUnreadMentions[channelId];
          const nextHiddenUnread = { ...st.hiddenChatUnread };
          delete nextHiddenUnread[channelId];
          const nextHiddenMentions = { ...st.hiddenChatMentions };
          delete nextHiddenMentions[channelId];
          const nextChannelNotifications = { ...st.channelNotifications };
          delete nextChannelNotifications[channelId];
          const nextUserChannelPreferences = { ...st.userChannelPreferences };
          delete nextUserChannelPreferences[channelId];
          return {
            channels: remaining,
            activeChannelId,
            messages: nextMessages,
            pins: nextPins,
            unread: nextUnread,
            unreadMentions: nextUnreadMentions,
            hiddenChatUnread: nextHiddenUnread,
            hiddenChatMentions: nextHiddenMentions,
            channelNotifications: nextChannelNotifications,
            userChannelPreferences: nextUserChannelPreferences,
          };
        });
        return;
      }

      case 'CHANNEL_NOTIFICATION_UPDATE': {
        const { setting } = frame.d;
        set((st) => {
          const next = { ...st.channelNotifications };
          if (setting.level === 'DEFAULT') {
            delete next[setting.channelId];
          } else {
            next[setting.channelId] = setting;
          }
          return { channelNotifications: next };
        });
        return;
      }

      case 'USER_CHANNEL_PREFERENCES_UPDATE':
        set({ userChannelPreferences: toUserChannelPrefMap(frame.d.preferences) });
        return;

      case 'USER_CATEGORY_PREFERENCES_UPDATE':
        set({ userCategoryPreferences: toUserCategoryPrefMap(frame.d.preferences) });
        return;

      case 'NOTIFICATION_SOUNDS_UPDATE':
        useSoundSettingsStore
          .getState()
          .hydrateServerSounds(frame.d.sounds, frame.d.preferences);
        return;

      case 'GUILD_UPDATE':
        set({ guild: normalizeGuild(frame.d.guild) });
        return;

      case 'GUILD_RESET':
        get().reset();
        if (typeof window !== 'undefined') {
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.href = '/';
        }
        return;

      case 'MAINTENANCE_LOCK':
        return;

      case 'MAINTENANCE_UNLOCK':
        if (frame.d.reloadRequired && typeof window !== 'undefined') {
          window.location.reload();
        }
        return;

      case 'CANVAS_UPDATE':
        set((st) => ({
          canvases: { ...st.canvases, [frame.d.channelId]: frame.d.canvas },
        }));
        return;

      case 'CALENDAR_UPDATE':
        set((st) => ({
          calendarRevisions: {
            ...st.calendarRevisions,
            [frame.d.channelId]: (st.calendarRevisions[frame.d.channelId] ?? 0) + 1,
          },
        }));
        return;

      case 'CALENDAR_REMINDER': {
        const reminder = frame.d;
        const offsetLabel =
          reminder.minutesBefore >= 1440
            ? `in ${Math.round(reminder.minutesBefore / 1440)} day`
            : reminder.minutesBefore >= 60
              ? `in ${Math.round(reminder.minutesBefore / 60)} hr`
              : `in ${reminder.minutesBefore} min`;
        set((st) => {
          const selfStatus = st.self ? st.members[st.self.id]?.status : undefined;
          if (st.guildMuted || selfStatus === 'dnd') return {};
          const notif: PersonalNotification = {
            id: `cal-rem-${reminder.eventId}-${reminder.occurrenceDate}-${reminder.minutesBefore}-${Date.now()}`,
            messageId: '',
            channelId: reminder.channelId,
            channelName: reminder.channelName,
            channelType: 'CALENDAR',
            author: {
              id: 'calendar-reminder',
              username: 'calendar',
              displayName: `📅 ${reminder.title}`,
              avatarUrl: null,
              isBot: false,
            },
            content: `Starts ${offsetLabel} in #${reminder.channelName}`,
            type: 'mention',
            createdAt: new Date().toISOString(),
            read: false,
          };
          const nextNotifs = [notif, ...st.notifications].slice(0, 50);
          syncNotificationsAndBadge(nextNotifs);
          return {
            notifications: nextNotifs,
            toastNotification: notif,
          };
        });
        soundFx.play('mention');
        return;
      }

      case 'VOICE_STATE_UPDATE':
        set({ voiceStates: frame.d.states });
        return;

      case 'VOICE_FORCE_DISCONNECT': {
        const { channelId } = frame.d;
        const currentChannelId = useVoiceMediaStore.getState().connectedChannelId;
        if (currentChannelId === channelId) {
          voiceController.leaveRoom();
        }
        return;
      }

      case 'VOICE_FORCE_MOVE': {
        voiceController.handleForcedMove(frame.d.fromChannelId, frame.d.toChannelId);
        return;
      }

      case 'VOICE_MUSIC_UPDATE':
        set((st) => ({
          voiceMusicStates: {
            ...st.voiceMusicStates,
            [frame.d.channelId]: {
              ...frame.d.state,
              localUpdatedAt: Date.now(),
            },
          },
        }));
        return;

      case 'VOICE_WHITEBOARD_UPDATE':
        set((st) => ({
          voiceWhiteboards: {
            ...st.voiceWhiteboards,
            [frame.d.channelId]: frame.d.state,
          },
        }));
        return;

      case 'VOICE_SOUNDBOARD_TRIGGER':
        useSoundboardStore.getState().onSoundTriggered(frame.d);
        return;

      case 'SOUNDBOARD_SOUND_CREATE':
        useSoundboardStore.getState().addSound(frame.d.sound);
        return;

      case 'SOUNDBOARD_SOUND_DELETE':
        useSoundboardStore.getState().removeSound(frame.d.soundId);
        return;

      case 'EMOJI_CREATE':
      case 'EMOJI_UPDATE':
        set((st) => {
          const next = st.emojis.filter((e) => e.id !== frame.d.emoji.id);
          next.push(frame.d.emoji);
          next.sort((a, b) => a.name.localeCompare(b.name));
          return { emojis: next };
        });
        return;

      case 'EMOJI_DELETE':
        set((st) => ({
          emojis: st.emojis.filter((e) => e.id !== frame.d.emojiId),
        }));
        return;

      case 'VOICE_ENTRY_SOUND_PLAY':
        useEntrySoundStore.getState().onEntrySoundPlay(frame.d, get().self?.id);
        return;

      case 'USER_ENTRY_SOUND_UPDATE': {
        const { userId, hasEntrySound, entrySound } = frame.d;
        set((st) => {
          const existing = st.members[userId];
          if (!existing) return {};
          return {
            members: {
              ...st.members,
              [userId]: { ...existing, hasEntrySound },
            },
          };
        });
        if (get().self?.id === userId) {
          useEntrySoundStore.getState().hydrateEntrySound(entrySound ?? null);
        }
        return;
      }

      case 'AI_STREAM_START': {
        const { messageId, provider, modelName } = frame.d;
        set((st) => ({
          streamingMessages: {
            ...st.streamingMessages,
            [messageId]: { provider, modelName },
          },
        }));
        return;
      }

      case 'AI_STREAM_CHUNK': {
        const { messageId, channelId, content } = frame.d;
        set((st) => {
          const ch = st.messages[channelId];
          if (!ch) return {};
          return {
            messages: {
              ...st.messages,
              [channelId]: {
                ...ch,
                items: ch.items.map((m) =>
                  m.id === messageId ? { ...m, content: `${content} ▍` } : m,
                ),
              },
            },
          };
        });
        return;
      }

      case 'AI_STREAM_END': {
        const { messageId, channelId, message } = frame.d;
        set((st) => {
          const nextStreaming = { ...st.streamingMessages };
          delete nextStreaming[messageId];
          const ch = st.messages[channelId];
          return {
            streamingMessages: nextStreaming,
            messages: ch
              ? {
                  ...st.messages,
                  [channelId]: {
                    ...ch,
                    items: ch.items.map((m) => (m.id === messageId ? message : m)),
                  },
                }
              : st.messages,
          };
        });
        return;
      }

      case 'BOTS_UPDATE':
        set({ bots: frame.d.bots });
        return;

      case 'ERROR':
        if (frame.d.nonce) get().failOptimistic(frame.d.nonce, frame.d.message);
        if (frame.d.op === 'VOICE_JOIN') {
          voiceController.handleJoinRejected(frame.d.channelId);
        }
        return;
    }
  },

  pruneTyping: () => {
    const now = Date.now();
    const { typing } = get();
    let changed = false;
    const next: GuildState['typing'] = {};
    for (const [channelId, users] of Object.entries(typing)) {
      const kept: Record<string, number> = {};
      for (const [userId, exp] of Object.entries(users)) {
        if (exp > now) kept[userId] = exp;
        else changed = true;
      }
      next[channelId] = kept;
    }
    if (changed) set({ typing: next });
  },

  dismissToast: () => set({ toastNotification: null }),

  markNotificationRead: (id) =>
    set((st) => {
      const next = st.notifications.map((n) => (n.id === id ? { ...n, read: true } : n));
      syncNotificationsAndBadge(next);
      return { notifications: next };
    }),

  markAllNotificationsRead: () =>
    set((st) => {
      const next = st.notifications.map((n) => ({ ...n, read: true }));
      syncNotificationsAndBadge(next);
      return { notifications: next, unreadMentions: {} };
    }),

  clearNotifications: () => {
    syncNotificationsAndBadge([]);
    set({ notifications: [], unreadMentions: {} });
  },

  removeNotification: (id) =>
    set((st) => {
      const next = st.notifications.filter((n) => n.id !== id);
      syncNotificationsAndBadge(next);
      return { notifications: next };
    }),

  reset: () => {
    saveStoredPendingNavigation(null);
    useSoundSettingsStore.getState().clearUserSounds();
    useEntrySoundStore.getState().clearEntrySound();
    set({ ...initial });
  },
}));
