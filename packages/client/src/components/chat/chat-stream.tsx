'use client';

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  channelSupportsBotResponses,
  DEFAULT_GUILD_LIMITS,
  extractMessageWidgets,
  formatCustomReactionKey,
  hasPermission,
  isChannelManager,
  parseCustomReactionId,
  Permissions,
  resolveChannelBot,
  resolveShortcodesToTokens,
  tokensToShortcodes,
  type AttachmentWidgetPayload,
  type ChannelDTO,
  type CustomEmojiDTO,
  type KlipyGifDTO,
  type LinkPreviewWidgetPayload,
  type MessageDTO,
  type PublicUser,
  type WebhookCardWidgetPayload,
} from '@guildly/shared';
import { canMemberAccessChannel } from '@/lib/channel-access';
import { api, ApiError } from '@/lib/api';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import {
  COMPOSER_FOCUS_EVENT,
  isDesktopPointerViewport,
  type FocusComposerOptions,
} from '@/lib/composer-focus';
import {
  formatDayDividerLabel,
  formatFullTimestamp,
  formatMessageTime,
  formatMessageTimestamp,
  getLocalDayKey,
  isSameLocalDay,
  msUntilNextLocalMidnight,
} from '@/lib/chat-timestamps';
import { fileToBase64 } from '@/lib/files';
import { useGuildStore, type ChatMessage } from '@/stores/guild-store';
import { MessageWidgetsRenderer } from '@/components/widgets/widget-registry';
import { CanvasWorkspace } from '@/components/canvas/canvas-workspace';
import { CalendarWorkspace } from '@/components/calendar/calendar-workspace';
import { VoiceStage } from '@/components/voice/voice-stage';
import { VoiceMusicPlayerPanel } from '@/components/voice/voice-music-player';
import { MarkdownContent } from './markdown';
import { ChannelBotPill } from './channel-bot-pill';
import { GifPicker } from './gif-picker';
import { EmojiPicker, type EmojiSelection } from './emoji-picker';
import { openUserSettingsTab } from '@/lib/desktop-bridge';
import { searchStandardEmojis } from '@/lib/standard-emojis';
import {
  formatReactionNames,
  ReactionTooltip,
  resolveReactionUserNames,
  type ReactionAnchorRect,
} from './reaction-tooltip';
import type { ChannelOptionsTab } from '@/components/modals/channel-options-modal';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';
import { soundFx } from '@/lib/sound-fx';
import { checkMessageMention } from '@/lib/notifications';
import { ChannelNotificationBell } from '@/components/notifications/channel-notification-menu';
import { useVoiceMediaStore } from '@/lib/webrtc-manager';

const QUICK_EMOJIS = ['👍', '🔥', '🚀', '❤️', '😂', '👀', '✅', '🎉'] as const;

const SPLIT_RATIO_STORAGE_KEY = 'guildly:workspace:split-ratio';
const DEFAULT_SPLIT_RATIO = 62;
const MIN_SPLIT_RATIO = 25;
const MAX_SPLIT_RATIO = 75;
const MIN_SPLIT_PANE_PX = 260;

const COMPOSER_MAX_HEIGHT_PX = 280;
const COMPOSER_MIN_MAX_HEIGHT_PX = 140;
const COMPOSER_MAX_VIEWPORT_RATIO = 0.35;

const EDIT_MAX_HEIGHT_PX = 320;
const EDIT_MIN_MAX_HEIGHT_PX = 160;
const EDIT_MAX_VIEWPORT_RATIO = 0.4;

function resolveTextareaMaxHeight(maxPx: number, minMaxPx: number, viewportRatio: number): number {
  if (typeof window === 'undefined') return maxPx;
  return Math.min(maxPx, Math.max(minMaxPx, Math.floor(window.innerHeight * viewportRatio)));
}

function syncTextareaHeight(el: HTMLTextAreaElement, maxHeightPx: number): void {
  const prevScrollTop = el.scrollTop;
  const wasAtBottom =
    el.scrollHeight > el.clientHeight &&
    prevScrollTop + el.clientHeight >= el.scrollHeight - 24;
  el.style.height = 'auto';
  const scrollHeight = el.scrollHeight;
  const clamped = Math.min(scrollHeight, maxHeightPx);
  el.style.height = `${clamped}px`;
  const shouldScroll = scrollHeight > maxHeightPx;
  el.style.overflowY = shouldScroll ? 'auto' : 'hidden';
  if (shouldScroll) {
    if (
      wasAtBottom &&
      el.selectionStart === el.value.length &&
      el.selectionEnd === el.value.length
    ) {
      el.scrollTop = scrollHeight;
    } else {
      el.scrollTop = prevScrollTop;
    }
  }
}

function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio));
}

function loadStoredSplitRatio(): number {
  if (typeof window === 'undefined') return DEFAULT_SPLIT_RATIO;
  try {
    const raw = window.localStorage.getItem(SPLIT_RATIO_STORAGE_KEY);
    if (!raw) return DEFAULT_SPLIT_RATIO;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampSplitRatio(parsed) : DEFAULT_SPLIT_RATIO;
  } catch {
    return DEFAULT_SPLIT_RATIO;
  }
}

function saveStoredSplitRatio(ratio: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SPLIT_RATIO_STORAGE_KEY,
      String(Math.round(clampSplitRatio(ratio) * 10) / 10),
    );
  } catch {
    // ignore storage errors
  }
}

function stripMarkdownPreview(text: string): string {
  return tokensToShortcodes(text)
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^>\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeNonce() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function nowMs() {
  return Date.now();
}

export function ChatStream({
  rightOpen,
  mobileRightOpen = false,
  onOpenMobileLeft,
  onToggleRight,
  onOpenChannelOptions,
  onSendMessage,
  onEditMessage,
  onDeleteMessage,
  onPinMessage,
  onReactMessage,
  onTyping,
}: {
  rightOpen: boolean;
  mobileRightOpen?: boolean;
  onOpenMobileLeft?: () => void;
  onToggleRight: () => void;
  onOpenChannelOptions: (
    channel: ChannelDTO,
    opts?: { initialTab?: ChannelOptionsTab; initialPurgeUser?: PublicUser | null },
  ) => void;
  onSendMessage: (
    channelId: string,
    content: string,
    nonce: string,
    replyToId?: string | null,
    attachmentIds?: string[],
  ) => void;
  onEditMessage: (messageId: string, content: string) => void;
  onDeleteMessage: (messageId: string) => void;
  onPinMessage: (messageId: string, pinned: boolean) => void;
  onReactMessage: (messageId: string, emoji: string) => void;
  onTyping: (channelId: string) => void;
}) {
  const channels = useGuildStore((s) => s.channels);
  const activeChannelId = useGuildStore((s) => s.activeChannelId);
  const messagesByChannel = useGuildStore((s) => s.messages);
  const typingByChannel = useGuildStore((s) => s.typing);
  const streamingMessages = useGuildStore((s) => s.streamingMessages);
  const replyingToByChannel = useGuildStore((s) => s.replyingTo);
  const highlightedMessageId = useGuildStore((s) => s.highlightedMessageId);
  const members = useGuildStore((s) => s.members);
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const roles = useGuildStore((s) => s.roles);
  const bots = useGuildStore((s) => s.bots);
  const guildLimits = useGuildStore((s) => s.guild?.limits) ?? DEFAULT_GUILD_LIMITS;
  const maxAttachmentMb = guildLimits.maxAttachmentMb;
  const maxAttachmentBytes = maxAttachmentMb * 1024 * 1024;
  const maxAttachmentsPerMessage = guildLimits.maxAttachmentsPerMessage;
  const maxMessageLength = guildLimits.maxMessageLength;
  const beginHistory = useGuildStore((s) => s.beginHistory);
  const applyHistory = useGuildStore((s) => s.applyHistory);
  const addOptimistic = useGuildStore((s) => s.addOptimistic);
  const removeMessage = useGuildStore((s) => s.removeMessage);
  const setReplyingTo = useGuildStore((s) => s.setReplyingTo);
  const setHighlightedMessage = useGuildStore((s) => s.setHighlightedMessage);
  const notifications = useGuildStore((s) => s.notifications);
  const unread = useGuildStore((s) => s.unread);
  const unreadMentions = useGuildStore((s) => s.unreadMentions);
  const hiddenChatUnread = useGuildStore((s) => s.hiddenChatUnread);
  const hiddenChatMentions = useGuildStore((s) => s.hiddenChatMentions);
  const setActiveChatHidden = useGuildStore((s) => s.setActiveChatHidden);
  const markChannelRead = useGuildStore((s) => s.markChannelRead);
  const upsertChannel = useGuildStore((s) => s.upsertChannel);

  const totalUnreadMentions = Object.values(unreadMentions).reduce((sum, n) => sum + n, 0);
  const hasOtherUnreadChannels = Object.entries(unread).some(
    ([cid, isUnr]) => isUnr && cid !== activeChannelId,
  );
  const unreadNotifCount = notifications.filter((n) => !n.read).length;
  const notificationBadgeCount = totalUnreadMentions > 0 ? totalUnreadMentions : unreadNotifCount;

  const connectedVoiceChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const requestJoinVoice = useVoiceMediaStore((s) => s.requestJoinVoice);

  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');
  const [pickerMessageId, setPickerMessageId] = useState<string | null>(null);
  const [activeTouchMsgId, setActiveTouchMsgId] = useState<string | null>(null);
  const [confirmDeleteMsg, setConfirmDeleteMsg] = useState<ChatMessage | null>(null);
  const [renamingGroup, setRenamingGroup] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [savingGroupName, setSavingGroupName] = useState(false);
  const [renameGroupError, setRenameGroupError] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentWidgetPayload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const [composerEmojiPickerOpen, setComposerEmojiPickerOpen] = useState(false);
  const [reactionFullPickerMsgId, setReactionFullPickerMsgId] = useState<string | null>(null);
  const [emojiAutocompleteIdx, setEmojiAutocompleteIdx] = useState(0);
  const [currentDayKey, setCurrentDayKey] = useState(() => getLocalDayKey(new Date()));

  // Refresh "Today" / "Yesterday" labels across midnight or when returning to an idle tab.
  useEffect(() => {
    const syncDayKey = () => {
      const nextKey = getLocalDayKey(new Date());
      setCurrentDayKey((prev) => (prev === nextKey ? prev : nextKey));
    };

    const timer = window.setTimeout(syncDayKey, msUntilNextLocalMidnight());
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') syncDayKey();
    };
    window.addEventListener('focus', syncDayKey);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', syncDayKey);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [currentDayKey]);

  const nowForTimestamps = useMemo(() => {
    void currentDayKey;
    return new Date();
  }, [currentDayKey]);
  const [emojiAutocompleteDismissed, setEmojiAutocompleteDismissed] = useState(false);
  const customEmojis = useGuildStore((s) => s.emojis);
  const customEmojisById = useMemo(
    () => new Map(customEmojis.map((e) => [e.id, e])),
    [customEmojis],
  );
  const customEmojisByName = useMemo(
    () => new Map(customEmojis.map((e) => [e.name.toLowerCase(), e])),
    [customEmojis],
  );
  const canManageEmojis = hasPermission(permissions, Permissions.MANAGE_EMOJIS);
  const [isDragging, setIsDragging] = useState(false);
  const [canvasViewMode, setCanvasViewMode] = useState<'split' | 'board' | 'chat'>('split');
  const [voiceViewMode, setVoiceViewMode] = useState<'split' | 'board' | 'chat'>(() =>
    useGuildStore.getState().highlightedMessageId ? 'split' : 'board',
  );
  const [localVoiceChatRequest, setLocalVoiceChatRequest] = useState<{
    channelId: string;
    seq: number;
  } | null>(null);
  const [splitRatio, setSplitRatio] = useState<number>(loadStoredSplitRatio);
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const [cursorPosition, setCursorPosition] = useState<number | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [autocompleteDismissed, setAutocompleteDismissed] = useState(false);
  const [showGoToCurrent, setShowGoToCurrent] = useState(false);
  const [hoveredReaction, setHoveredReaction] = useState<{
    messageId: string;
    emoji: string;
    anchorRect: ReactionAnchorRect;
  } | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const splitRatioRef = useRef<number>(splitRatio);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollContentRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef<boolean>(true);
  const scrollingToBottomRef = useRef<boolean>(false);
  const initialScrolledChannelRef = useRef<string | null>(null);
  const prevLastMessageIdRef = useRef<string | undefined>(undefined);
  const prevItemsLengthRef = useRef<number>(0);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastTypingEmit = useRef<number>(0);
  const mentionRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const draftRef = useRef(draft);
  const cursorPosRef = useRef<number | null>(cursorPosition);
  const pendingFocusCursorRef = useRef<number | null>(null);
  const pendingComposerFocusRef = useRef<{ allowTouch: boolean } | null>(null);
  const composerMetaRef = useRef({
    canSend: false,
    isBoardOnly: false,
    isVoice: false,
    maxMessageLength: DEFAULT_GUILD_LIMITS.maxMessageLength,
  });

  const channel = channels.find((c) => c.id === activeChannelId) ?? null;
  const channelState = activeChannelId ? messagesByChannel[activeChannelId] : undefined;
  const rawItems = channelState?.items;
  const items = rawItems ?? [];
  const authorByUserId = useMemo(() => {
    const map = new Map<string, PublicUser>();
    for (const m of rawItems ?? []) {
      map.set(m.author.id, m.author);
      if (m.replyTo?.author) {
        map.set(m.replyTo.author.id, m.replyTo.author);
      }
    }
    return map;
  }, [rawItems]);
  const replyingTo = activeChannelId ? (replyingToByChannel[activeChannelId] ?? null) : null;
  const isCanvas = channel?.type === 'CANVAS_WIDGET';
  const isCalendar = channel?.type === 'CALENDAR';
  const isVoice = channel?.type === 'VOICE_STAGE';
  const isConnectedToVoice = Boolean(isVoice && channel && connectedVoiceChannelId === channel.id);
  const hasWorkspacePane = isCanvas || isVoice;
  const channelPermissions = channel
    ? resolveChannelPermissions(permissions, channel, buildSelfViewer(self, members, roles))
    : 0n;
  const canConnectVoice = hasPermission(channelPermissions, Permissions.CONNECT_VOICE);
  const canReadVoiceChat = !isVoice || canConnectVoice;
  const canSend = channel ? hasPermission(channelPermissions, Permissions.SEND_MESSAGES) : false;

  const activeViewMode = isVoice ? (canReadVoiceChat ? voiceViewMode : 'board') : canvasViewMode;
  const setActiveViewMode = (mode: 'split' | 'board' | 'chat') => {
    if (isVoice) {
      setVoiceViewMode(canReadVoiceChat ? mode : 'board');
    } else {
      setCanvasViewMode(mode);
    }
  };
  const isBoardOnly = hasWorkspacePane && activeViewMode === 'board';

  const [prevActiveChannelId, setPrevActiveChannelId] = useState(activeChannelId);
  const [prevVoiceChatSeq, setPrevVoiceChatSeq] = useState(0);
  const hasNewVoiceChatRequest =
    localVoiceChatRequest !== null &&
    localVoiceChatRequest.channelId === activeChannelId &&
    localVoiceChatRequest.seq !== prevVoiceChatSeq;

  if (prevActiveChannelId !== activeChannelId || hasNewVoiceChatRequest) {
    if (prevActiveChannelId !== activeChannelId) {
      setPrevActiveChannelId(activeChannelId);
      setRenamingGroup(false);
      setRenameGroupError(null);
      setHoveredReaction(null);
    }
    if (hasNewVoiceChatRequest) {
      setPrevVoiceChatSeq(localVoiceChatRequest.seq);
    }
    if (channel?.type === 'VOICE_STAGE') {
      if (hasNewVoiceChatRequest) {
        setVoiceViewMode(isConnectedToVoice ? 'split' : 'chat');
      } else if (highlightedMessageId) {
        setVoiceViewMode('split');
      } else {
        setVoiceViewMode('board');
      }
    }
  }

  const [prevHighlightedId, setPrevHighlightedId] = useState(highlightedMessageId);
  if (prevHighlightedId !== highlightedMessageId) {
    setPrevHighlightedId(highlightedMessageId);
    if (highlightedMessageId && hasWorkspacePane && activeViewMode === 'board') {
      if (isVoice) {
        setVoiceViewMode('split');
      } else {
        setCanvasViewMode('split');
      }
    }
  }

  const scrollSessionKey = `${activeChannelId ?? ''}:${Boolean(channelState?.loaded)}:${isBoardOnly}`;

  const [prevScrollSessionKey, setPrevScrollSessionKey] = useState(scrollSessionKey);
  if (prevScrollSessionKey !== scrollSessionKey) {
    setPrevScrollSessionKey(scrollSessionKey);
    setShowGoToCurrent(false);
  }

  // Load initial channel message history when switching channels or after reconnect.
  useEffect(() => {
    if (!activeChannelId || !canReadVoiceChat || isCalendar) return;
    const state = useGuildStore.getState().messages[activeChannelId];
    if (state?.loaded || state?.loading) return;

    beginHistory(activeChannelId);
    api
      .get<{ messages: MessageDTO[]; hasMore: boolean }>(
        `/api/channels/${activeChannelId}/messages?limit=50`,
      )
      .then((res) => applyHistory(activeChannelId, res.messages, res.hasMore, 'replace'))
      .catch(() => applyHistory(activeChannelId, [], false, 'replace'));
  }, [activeChannelId, canReadVoiceChat, channelState?.loaded, channelState?.loading, beginHistory, applyHistory]);

  const lastMessage = items[items.length - 1];
  const lastMessageContent = lastMessage?.content;
  const lastMessageId = lastMessage?.id;

  useEffect(() => {
    setActiveChatHidden(isBoardOnly);
    if (activeChannelId && !isBoardOnly) {
      markChannelRead(activeChannelId);
    }
  }, [activeChannelId, isBoardOnly, setActiveChatHidden, markChannelRead]);

  useEffect(() => {
    return () => setActiveChatHidden(false);
  }, [setActiveChatHidden]);

  const stageUnreadCount = activeChannelId ? (hiddenChatUnread[activeChannelId] ?? 0) : 0;
  const stageUnreadMentions = activeChannelId ? (hiddenChatMentions[activeChannelId] ?? 0) : 0;

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isAtBottomRef.current = true;
    setShowGoToCurrent(false);
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (behavior === 'smooth' && maxScrollTop - el.scrollTop > 1) {
      scrollingToBottomRef.current = true;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      scrollingToBottomRef.current = false;
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  function handleScroll() {
    setHoveredReaction((prev) => (prev ? null : prev));
    const el = scrollContainerRef.current;
    if (!el || !channelState?.loaded) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom <= 64;
    if (scrollingToBottomRef.current) {
      if (atBottom) {
        scrollingToBottomRef.current = false;
      }
      return;
    }
    isAtBottomRef.current = atBottom;
    setShowGoToCurrent(!atBottom);
  }

  // Position channel synchronously at the latest messages before paint on channel switch, initial load, or exiting Full Board mode.
  useLayoutEffect(() => {
    if (!activeChannelId || isBoardOnly) {
      initialScrolledChannelRef.current = null;
      return;
    }
    const el = scrollContainerRef.current;
    if (!el) return;

    if (!channelState?.loaded) {
      initialScrolledChannelRef.current = null;
      isAtBottomRef.current = true;
      scrollingToBottomRef.current = false;
      el.scrollTop = el.scrollHeight;
      return;
    }

    if (initialScrolledChannelRef.current !== activeChannelId) {
      initialScrolledChannelRef.current = activeChannelId;
      prevLastMessageIdRef.current = lastMessageId;
      prevItemsLengthRef.current = items.length;
      scrollingToBottomRef.current = false;
      if (!useGuildStore.getState().highlightedMessageId) {
        isAtBottomRef.current = true;
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [activeChannelId, channelState?.loaded, isBoardOnly, items.length, lastMessageId]);

  // Follow new messages or streaming chunks only when already at bottom (or when sending your own message).
  useEffect(() => {
    if (!activeChannelId || !channelState?.loaded) return;
    if (initialScrolledChannelRef.current !== activeChannelId) return;
    if (useGuildStore.getState().highlightedMessageId) return;

    const isNewMessage =
      lastMessageId !== prevLastMessageIdRef.current ||
      items.length > prevItemsLengthRef.current;
    prevLastMessageIdRef.current = lastMessageId;
    prevItemsLengthRef.current = items.length;

    if (isNewMessage) {
      const isOwnOptimistic = Boolean(
        lastMessage && lastMessage.author.id === self?.id && lastMessage.pending,
      );
      if (isOwnOptimistic || isAtBottomRef.current) {
        scrollToBottom('smooth');
      }
    } else if (isAtBottomRef.current && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
    }
  }, [
    activeChannelId,
    channelState?.loaded,
    items.length,
    lastMessage,
    lastMessageContent,
    lastMessageId,
    scrollToBottom,
    self?.id,
  ]);

  // Keep pinned to bottom when async media/embeds expand or container resizes while at bottom.
  useEffect(() => {
    const container = scrollContainerRef.current;
    const content = scrollContentRef.current;
    if (!container || !content || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      if (
        isAtBottomRef.current &&
        !scrollingToBottomRef.current &&
        !useGuildStore.getState().highlightedMessageId
      ) {
        container.scrollTop = container.scrollHeight;
      }
    });

    observer.observe(content);
    observer.observe(container);
    return () => observer.disconnect();
  }, [activeChannelId, channelState?.loaded, isBoardOnly]);

  // Auto-focus composer whenever a reply target is selected.
  useEffect(() => {
    if (replyingTo) {
      composerRef.current?.focus();
    }
  }, [replyingTo]);

  const syncComposerHeight = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    syncTextareaHeight(
      el,
      resolveTextareaMaxHeight(
        COMPOSER_MAX_HEIGHT_PX,
        COMPOSER_MIN_MAX_HEIGHT_PX,
        COMPOSER_MAX_VIEWPORT_RATIO,
      ),
    );
  }, []);

  // Auto-expand chat composer as lines are typed or pasted, capped to a bounded scrollable height.
  useLayoutEffect(() => {
    syncComposerHeight();
  }, [draft, activeChannelId, isBoardOnly, canSend, syncComposerHeight]);

  // Re-measure composer when its width or viewport height changes (split pane drag, window resize).
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    let lastWidth = Math.round(el.clientWidth);
    const handleWindowResize = () => syncComposerHeight();
    window.addEventListener('resize', handleWindowResize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        const nextWidth = Math.round(entry?.contentRect.width ?? el.clientWidth);
        if (nextWidth !== lastWidth) {
          lastWidth = nextWidth;
          syncComposerHeight();
        }
      });
      observer.observe(el);
    }

    return () => {
      window.removeEventListener('resize', handleWindowResize);
      observer?.disconnect();
    };
  }, [activeChannelId, isBoardOnly, syncComposerHeight]);

  // Auto-expand inline message edit box when editing multi-line messages.
  useLayoutEffect(() => {
    const el = editTextareaRef.current;
    if (!el) return;
    syncTextareaHeight(
      el,
      resolveTextareaMaxHeight(
        EDIT_MAX_HEIGHT_PX,
        EDIT_MIN_MAX_HEIGHT_PX,
        EDIT_MAX_VIEWPORT_RATIO,
      ),
    );
  }, [editingId, editingContent]);

  useEffect(() => {
    splitRatioRef.current = splitRatio;
  }, [splitRatio]);

  useEffect(() => {
    if (!isResizingSplit) return;

    const updateRatioFromClientX = (clientX: number) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;

      const minPx = Math.min(MIN_SPLIT_PANE_PX, rect.width * 0.28);
      const minPct = Math.max(MIN_SPLIT_RATIO, (minPx / rect.width) * 100);
      const maxPct = Math.min(MAX_SPLIT_RATIO, 100 - (minPx / rect.width) * 100);
      const rawPct = ((clientX - rect.left) / rect.width) * 100;
      const clampedPct =
        minPct > maxPct ? 50 : Math.max(minPct, Math.min(maxPct, rawPct));

      splitRatioRef.current = clampedPct;
      setSplitRatio(clampedPct);
    };

    const finishResize = () => {
      setIsResizingSplit(false);
      saveStoredSplitRatio(splitRatioRef.current);
    };

    const onPointerMove = (e: PointerEvent) => {
      updateRatioFromClientX(e.clientX);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishResize);
    window.addEventListener('pointercancel', finishResize);
    window.addEventListener('blur', finishResize);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishResize);
      window.removeEventListener('pointercancel', finishResize);
      window.removeEventListener('blur', finishResize);
    };
  }, [isResizingSplit]);

  const handleSplitReset = useCallback(() => {
    splitRatioRef.current = DEFAULT_SPLIT_RATIO;
    setSplitRatio(DEFAULT_SPLIT_RATIO);
    saveStoredSplitRatio(DEFAULT_SPLIT_RATIO);
  }, []);

  const handleSplitKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const containerWidth = splitContainerRef.current?.getBoundingClientRect().width ?? 0;
      const minPx = containerWidth > 0 ? Math.min(MIN_SPLIT_PANE_PX, containerWidth * 0.28) : 0;
      const minPct =
        containerWidth > 0
          ? Math.max(MIN_SPLIT_RATIO, (minPx / containerWidth) * 100)
          : MIN_SPLIT_RATIO;
      const maxPct =
        containerWidth > 0
          ? Math.min(MAX_SPLIT_RATIO, 100 - (minPx / containerWidth) * 100)
          : MAX_SPLIT_RATIO;
      const clampCurrentBounds = (val: number) =>
        minPct > maxPct ? 50 : Math.max(minPct, Math.min(maxPct, val));

      let next: number | null = null;
      if (e.key === 'ArrowLeft') {
        next = clampCurrentBounds(splitRatioRef.current - 3);
      } else if (e.key === 'ArrowRight') {
        next = clampCurrentBounds(splitRatioRef.current + 3);
      } else if (e.key === 'Home') {
        next = clampCurrentBounds(minPct);
      } else if (e.key === 'End') {
        next = clampCurrentBounds(maxPct);
      } else if (e.key === 'Enter' || e.key === '0') {
        e.preventDefault();
        handleSplitReset();
        return;
      }

      if (next !== null) {
        e.preventDefault();
        splitRatioRef.current = next;
        setSplitRatio(next);
        saveStoredSplitRatio(next);
      }
    },
    [handleSplitReset],
  );

  useEffect(() => {
    draftRef.current = draft;
    cursorPosRef.current = cursorPosition;
    composerMetaRef.current = { canSend, isBoardOnly, isVoice, maxMessageLength };
  }, [draft, cursorPosition, canSend, isBoardOnly, isVoice, maxMessageLength]);

  useEffect(() => {
    function handleOpenVoiceChat(event: Event) {
      const channelId = (event as CustomEvent<{ channelId?: string }>).detail?.channelId;
      if (!channelId) return;
      setLocalVoiceChatRequest((prev) => ({ channelId, seq: (prev?.seq ?? 0) + 1 }));
    }

    window.addEventListener('guildly:open-voice-chat', handleOpenVoiceChat);
    return () => window.removeEventListener('guildly:open-voice-chat', handleOpenVoiceChat);
  }, []);

  // Listen for AI agent tray mention requests via CustomEvent so click-to-mention works reliably across HMR.
  useEffect(() => {
    function handleComposerMention(event: Event) {
      const username = (event as CustomEvent<{ username?: string }>).detail?.username;
      if (!username) return;

      const {
        canSend: allowed,
        isBoardOnly: boardOnly,
        isVoice: voiceChannel,
        maxMessageLength: maxLen,
      } = composerMetaRef.current;
      if (!allowed) return;
      if (boardOnly) {
        if (voiceChannel) {
          setVoiceViewMode('split');
        } else {
          setCanvasViewMode('split');
        }
      }

      const currentDraft = draftRef.current;
      const mentionText = `@${username}`;
      const rawCursor =
        composerRef.current?.selectionStart ?? cursorPosRef.current ?? currentDraft.length;
      const insertPos = Math.max(0, Math.min(rawCursor, currentDraft.length));

      let nextContent: string;
      let nextCursor: number;

      if (currentDraft.trim().length === 0) {
        nextContent = `${mentionText} `;
        nextCursor = nextContent.length;
      } else {
        const before = currentDraft.slice(0, insertPos);
        const after = currentDraft.slice(insertPos);
        const prefix = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
        const suffix = after.length > 0 && /^\s/.test(after) ? '' : ' ';
        const inserted = `${prefix}${mentionText}${suffix}`;
        nextContent = `${before}${inserted}${after}`;
        nextCursor = before.length + inserted.length;
      }

      if (nextContent.length <= maxLen) {
        setDraft(nextContent);
        setCursorPosition(nextCursor);
        pendingFocusCursorRef.current = nextCursor;
      }

      requestAnimationFrame(() => {
        const el = composerRef.current;
        if (el) {
          const cursor = pendingFocusCursorRef.current;
          pendingFocusCursorRef.current = null;
          el.focus();
          if (cursor !== null) {
            el.setSelectionRange(cursor, cursor);
          }
        }
      });
    }

    window.addEventListener('guildly:composer-mention', handleComposerMention);
    return () => window.removeEventListener('guildly:composer-mention', handleComposerMention);
  }, []);

  // Finish focusing the composer if board-only mode was switched to split to reveal it.
  useEffect(() => {
    if (!isBoardOnly && pendingFocusCursorRef.current !== null && composerRef.current) {
      const cursor = pendingFocusCursorRef.current;
      pendingFocusCursorRef.current = null;
      composerRef.current.focus();
      composerRef.current.setSelectionRange(cursor, cursor);
    }
  }, [isBoardOnly]);

  const focusComposer = useCallback((allowTouch = false) => {
    if (!allowTouch && !isDesktopPointerViewport()) return;
    if (!composerMetaRef.current.canSend) return;
    const el = composerRef.current;
    if (el) {
      pendingComposerFocusRef.current = null;
      el.focus();
      return;
    }
    pendingComposerFocusRef.current = { allowTouch };
    requestAnimationFrame(() => {
      const target = composerRef.current;
      if (target && composerMetaRef.current.canSend) {
        pendingComposerFocusRef.current = null;
        target.focus();
      }
    });
  }, []);

  // Centralized composer focus requests from DMs, modals, notifications, sidebar, and command palette.
  useEffect(() => {
    function handleFocusComposer(event: Event) {
      const detail = (event as CustomEvent<FocusComposerOptions | undefined>).detail ?? {};
      const allowTouch = Boolean(detail.allowTouch);
      if (!allowTouch && !isDesktopPointerViewport()) return;

      const { isBoardOnly: boardOnly, isVoice: voiceChannel } = composerMetaRef.current;
      if (detail.revealChat && boardOnly) {
        pendingComposerFocusRef.current = { allowTouch };
        if (voiceChannel) {
          setVoiceViewMode('split');
        } else {
          setCanvasViewMode('split');
        }
        return;
      }

      pendingComposerFocusRef.current = { allowTouch };
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const el = composerRef.current;
          if (el && composerMetaRef.current.canSend) {
            pendingComposerFocusRef.current = null;
            el.focus();
          }
        });
      });
    }

    window.addEventListener(COMPOSER_FOCUS_EVENT, handleFocusComposer);
    return () => window.removeEventListener(COMPOSER_FOCUS_EVENT, handleFocusComposer);
  }, []);

  // Fulfill pending focus requests and auto-focus composer on desktop when switching channels or revealing chat.
  useEffect(() => {
    if (!activeChannelId || isBoardOnly || !canSend) return;
    const pending = pendingComposerFocusRef.current;
    if (!pending && !isDesktopPointerViewport()) return;

    const raf = requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      if (pending) {
        pendingComposerFocusRef.current = null;
        el.focus();
        return;
      }
      // Avoid stealing focus if a modal dialog or another text input is currently open/active.
      if (document.querySelector('[role="dialog"]')) return;
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }
      el.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [activeChannelId, isBoardOnly, canSend]);

  // Scroll to highlighted message (from reply banner click, search result, or push notification).
  useEffect(() => {
    if (!highlightedMessageId || !channelState?.loaded) return;
    const el = messageRefs.current[highlightedMessageId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    const timer = setTimeout(() => setHighlightedMessage(null), 2200);
    return () => clearTimeout(timer);
  }, [highlightedMessageId, channelState?.loaded, setHighlightedMessage]);

  const cursorPos = cursorPosition ?? draft.length;
  const textBeforeCursor = draft.slice(0, cursorPos);
  const lastAtIndex = textBeforeCursor.lastIndexOf('@');

  const mentionQuery = (() => {
    if (lastAtIndex < 0) return null;
    if (lastAtIndex > 0 && !/\s/.test(textBeforeCursor[lastAtIndex - 1])) return null;
    const q = textBeforeCursor.slice(lastAtIndex + 1);
    if (/\s/.test(q) || q.length > 24) return null;
    return q.toLowerCase();
  })();

  interface MentionSuggestion {
    id: string;
    name: string;
    sub: string;
    isSpecial?: boolean;
    isRole?: boolean;
    roleColor?: string | null;
    insertText: string;
    score: number;
  }

  const matchingMentions = (() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery;
    const suggestions: MentionSuggestion[] = [];

    if ('everyone'.startsWith(q)) {
      suggestions.push({
        id: 'everyone',
        name: '@everyone',
        sub: 'Notify all members in channel',
        isSpecial: true,
        insertText: '@everyone ',
        score: q === 'everyone' ? 0 : 1,
      });
    }
    if ('here'.startsWith(q)) {
      suggestions.push({
        id: 'here',
        name: '@here',
        sub: 'Notify online members in channel',
        isSpecial: true,
        insertText: '@here ',
        score: q === 'here' ? 0 : 1,
      });
    }

    const allMembers = Object.values(members);
    for (const m of allMembers) {
      if (m.userId === self?.id) continue;
      if (
        channel &&
        !canMemberAccessChannel(
          { userId: m.userId, roleIds: m.roleIds, isBot: m.user.isBot },
          channel,
          roles,
        )
      ) {
        continue;
      }
      const uname = m.user.username;
      const dname = m.nickname ?? m.user.displayName;
      const unameLower = uname.toLowerCase();
      const dnameLower = dname.toLowerCase();

      let score = -1;
      if (unameLower === q || dnameLower === q) {
        score = 0;
      } else if (unameLower.startsWith(q)) {
        score = 1;
      } else if (dnameLower.startsWith(q)) {
        score = 2;
      } else if (unameLower.includes(q)) {
        score = 3;
      } else if (dnameLower.includes(q)) {
        score = 4;
      }

      if (score >= 0) {
        suggestions.push({
          id: m.userId,
          name: `@${dname}`,
          sub: `@${uname}${m.user.isBot ? ' · AI BOT' : ''}`,
          insertText: `@${uname} `,
          score,
        });
      }
    }

    suggestions.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      if (a.isSpecial && !b.isSpecial) return -1;
      if (!a.isSpecial && b.isSpecial) return 1;
      return a.name.localeCompare(b.name);
    });

    return suggestions.slice(0, 8);
  })();

  const showMentionPopover = !autocompleteDismissed && matchingMentions.length > 0;

  const activeMentionMatch = showMentionPopover
    ? matchingMentions[Math.min(selectedIndex, matchingMentions.length - 1)] ?? matchingMentions[0]
    : null;

  const activeQuery = mentionQuery !== null ? `@${mentionQuery}` : null;

  // :shortcode: emoji autocomplete (only active when @mention popover is not shown)
  const emojiQueryMatch = useMemo(() => {
    if (showMentionPopover) return null;
    const pos = cursorPosition ?? draft.length;
    const before = draft.slice(0, pos);
    const m = /(?:^|\s):([a-z0-9_]{2,32})$/i.exec(before);
    if (!m) return null;
    const colonIdx = before.lastIndexOf(':');
    return { query: m[1]!.toLowerCase(), colonIdx, endIdx: pos };
  }, [draft, cursorPosition, showMentionPopover]);

  type EmojiAutocompleteItem =
    | { kind: 'custom'; id: string; name: string; url: string; isAnimated: boolean }
    | { kind: 'standard'; id: string; name: string; emoji: string };

  const matchingEmojis = useMemo<EmojiAutocompleteItem[]>(() => {
    if (!emojiQueryMatch) return [];
    const q = emojiQueryMatch.query;
    const customPrefix: EmojiAutocompleteItem[] = [];
    const customSub: EmojiAutocompleteItem[] = [];
    for (const em of customEmojis) {
      const lower = em.name.toLowerCase();
      if (lower.startsWith(q)) {
        customPrefix.push({
          kind: 'custom',
          id: `c:${em.id}`,
          name: em.name,
          url: em.url,
          isAnimated: em.isAnimated,
        });
      } else if (lower.includes(q)) {
        customSub.push({
          kind: 'custom',
          id: `c:${em.id}`,
          name: em.name,
          url: em.url,
          isAnimated: em.isAnimated,
        });
      }
    }
    const standard = searchStandardEmojis(q, 10).map<EmojiAutocompleteItem>((entry) => ({
      kind: 'standard',
      id: `s:${entry.emoji}`,
      name: entry.name,
      emoji: entry.emoji,
    }));
    return [...customPrefix, ...customSub, ...standard].slice(0, 10);
  }, [emojiQueryMatch, customEmojis]);

  const showEmojiAutocomplete =
    !showMentionPopover && !emojiAutocompleteDismissed && matchingEmojis.length > 0;

  useEffect(() => {
    setEmojiAutocompleteDismissed(false);
    setEmojiAutocompleteIdx(0);
  }, [emojiQueryMatch?.query]);

  function applyEmojiAutocomplete(item: EmojiAutocompleteItem) {
    if (!emojiQueryMatch) return;
    const insert = item.kind === 'custom' ? `:${item.name}: ` : `${item.emoji} `;
    const nextDraft =
      draft.slice(0, emojiQueryMatch.colonIdx) + insert + draft.slice(emojiQueryMatch.endIdx);
    const nextCursor = emojiQueryMatch.colonIdx + insert.length;
    setDraft(nextDraft);
    setCursorPosition(nextCursor);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  function insertComposerEmoji(selection: EmojiSelection) {
    const pos = composerRef.current?.selectionStart ?? cursorPosition ?? draft.length;
    const insert = selection.kind === 'custom' ? `:${selection.emoji.name}: ` : `${selection.emoji} `;
    const prefix = draft.slice(0, pos);
    const needsLeadingSpace = prefix.length > 0 && !/\s$/.test(prefix);
    const textToInsert = `${needsLeadingSpace ? ' ' : ''}${insert}`;
    const nextDraft = prefix + textToInsert + draft.slice(pos);
    const nextCursor = pos + textToInsert.length;
    setDraft(nextDraft);
    setCursorPosition(nextCursor);
    setComposerEmojiPickerOpen(false);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  const [prevActiveQuery, setPrevActiveQuery] = useState(activeQuery);
  if (prevActiveQuery !== activeQuery) {
    setPrevActiveQuery(activeQuery);
    setSelectedIndex(0);
    setAutocompleteDismissed(false);
  }

  useEffect(() => {
    if (showMentionPopover) {
      mentionRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, showMentionPopover]);

  function applyMention(suggestion: { id: string; name: string; insertText: string }) {
    const activeCursor = composerRef.current?.selectionStart ?? cursorPosition ?? draft.length;
    const textBeforeActiveCursor = draft.slice(0, activeCursor);
    const atIndex = textBeforeActiveCursor.lastIndexOf('@');
    if (atIndex < 0) return;

    const textBefore = draft.slice(0, atIndex);
    const textAfter = draft.slice(activeCursor);

    let insertText = suggestion.insertText;
    if (textAfter.startsWith(' ') && insertText.endsWith(' ')) {
      insertText = insertText.slice(0, -1);
    }

    const nextContent = `${textBefore}${insertText}${textAfter}`;
    const nextCursor = textBefore.length + insertText.length;

    setDraft(nextContent);
    setCursorPosition(nextCursor);
    requestAnimationFrame(() => {
      if (composerRef.current) {
        composerRef.current.focus();
        composerRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  if (!channel) {
    return (
      <section className="relative flex-1 flex flex-col items-center justify-center bg-[#0b0d12] text-xs text-[#6e778c] p-4">
        {onOpenMobileLeft && (
          <button
            type="button"
            onClick={onOpenMobileLeft}
            aria-label="Open channels sidebar"
            className="md:hidden absolute top-3 left-3 h-9 w-9 rounded-xl border border-cyan-500/30 bg-[#0d1726] text-cyan-200 flex items-center justify-center cursor-pointer"
          >
            ☰
          </button>
        )}
        <span>Select a channel to start streaming.</span>
      </section>
    );
  }

  const isDm = channel.type === 'DM' || channel.type === 'GROUP_DM';
  const canAttach = canSend && hasPermission(channelPermissions, Permissions.ATTACH_FILES);
  const canManageMessages = hasPermission(channelPermissions, Permissions.MANAGE_MESSAGES);
  const canManageChannels = hasPermission(permissions, Permissions.MANAGE_CHANNELS);
  const isChannelMgr = channel ? isChannelManager(channel, self?.id, permissions) : false;
  const canManageMessagesOrMgr = canManageMessages || isChannelMgr;

  const channelTitle = (() => {
    if (channel.type === 'DM' && self) {
      const peerId = channel.participantIds.find((id) => id !== self.id);
      const peer = peerId ? members[peerId] : undefined;
      if (peer) return `@${peer.nickname ?? peer.user.displayName}`;
    }
    return channel.name;
  })();

  function startRenamingGroup() {
    if (!channel || channel.type !== 'GROUP_DM') return;
    setGroupNameDraft(channel.name);
    setRenameGroupError(null);
    setRenamingGroup(true);
  }

  async function handleSaveGroupName(e: FormEvent) {
    e.preventDefault();
    if (!channel || channel.type !== 'GROUP_DM' || savingGroupName) return;
    const trimmed = groupNameDraft.trim();
    if (!trimmed) {
      setRenameGroupError('Group name is required');
      return;
    }
    if (trimmed === channel.name) {
      setRenamingGroup(false);
      setRenameGroupError(null);
      return;
    }
    setSavingGroupName(true);
    setRenameGroupError(null);
    try {
      const res = await api.patch<{ channel: ChannelDTO }>(`/api/dms/${channel.id}`, {
        name: trimmed,
      });
      upsertChannel(res.channel);
      setRenamingGroup(false);
    } catch (err) {
      setRenameGroupError(err instanceof ApiError ? err.message : 'Could not rename group');
    } finally {
      setSavingGroupName(false);
    }
  }

  const typingUserIds = Object.keys(typingByChannel[channel.id] ?? {});
  const typingNames = typingUserIds
    .map((id) => members[id]?.nickname ?? members[id]?.user.displayName ?? 'Someone')
    .slice(0, 3);

  function handleSelectReply(msg: ChatMessage) {
    if (!channel) return;
    setReplyingTo(channel.id, msg);
    requestAnimationFrame(() => {
      composerRef.current?.focus();
    });
  }

  function resolveUploadMimeType(file: File): string {
    const rawMime = file.type?.split(';')[0]?.trim().toLowerCase();
    if (rawMime && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(rawMime)) {
      return rawMime;
    }
    const ext = file.name.split('.').pop()?.toLowerCase();
    const byExt: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
      svg: 'image/svg+xml',
      ico: 'image/x-icon',
      bmp: 'image/bmp',
      avif: 'image/avif',
      mp4: 'video/mp4',
      webm: 'video/webm',
      mov: 'video/quicktime',
      m4v: 'video/x-m4v',
      mkv: 'video/x-matroska',
      avi: 'video/x-msvideo',
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      flac: 'audio/flac',
      m4a: 'audio/x-m4a',
      aac: 'audio/aac',
      opus: 'audio/opus',
      pdf: 'application/pdf',
      txt: 'text/plain',
      log: 'text/plain',
      md: 'text/markdown',
      csv: 'text/csv',
      json: 'application/json',
      xml: 'application/xml',
      yaml: 'application/yaml',
      yml: 'application/yaml',
      zip: 'application/zip',
      '7z': 'application/x-7z-compressed',
      tar: 'application/x-tar',
      gz: 'application/gzip',
      rar: 'application/vnd.rar',
      exe: 'application/vnd.microsoft.portable-executable',
      msi: 'application/x-msi',
      dmg: 'application/x-apple-diskimage',
      deb: 'application/vnd.debian.binary-package',
      rpm: 'application/x-rpm',
      apk: 'application/vnd.android.package-archive',
    };
    return (ext && byExt[ext]) || 'application/octet-stream';
  }

  async function uploadFiles(fileList: FileList | File[]) {
    if (!channel || !canAttach) return;
    const remainingSlots = Math.max(0, maxAttachmentsPerMessage - pendingAttachments.length);
    const files = Array.from(fileList).slice(0, remainingSlots);
    if (files.length === 0) {
      if (pendingAttachments.length >= maxAttachmentsPerMessage) {
        setUploadError(`Maximum ${maxAttachmentsPerMessage} attachments per message.`);
      }
      return;
    }

    setUploading(true);
    setUploadError(null);
    try {
      const uploaded: AttachmentWidgetPayload[] = [];
      for (const file of files) {
        if (file.size > maxAttachmentBytes) {
          throw new Error(`"${file.name}" exceeds the ${maxAttachmentMb} MB limit`);
        }
        const mimeType = resolveUploadMimeType(file);
        const dataBase64 = await fileToBase64(file);
        const res = await api.post<{ attachment: AttachmentWidgetPayload }>(
          `/api/channels/${channel.id}/attachments`,
          {
            filename: file.name || `upload-${Date.now()}`,
            mimeType,
            dataBase64,
          },
        );
        uploaded.push(res.attachment);
      }
      setPendingAttachments((prev) => [...prev, ...uploaded].slice(0, maxAttachmentsPerMessage));
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (err) {
      setUploadError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Failed to upload file',
      );
    } finally {
      setUploading(false);
    }
  }

  function removePendingAttachment(attId: string) {
    setPendingAttachments((prev) => prev.filter((p) => p.attachmentId !== attId));
    if (channel) {
      api.del(`/api/channels/${channel.id}/attachments/${attId}`).catch(() => undefined);
    }
    focusComposer();
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (!canAttach) return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      void uploadFiles(files);
    }
  }

  function handleDragOver(e: DragEvent<HTMLElement>) {
    if (!canAttach) return;
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      setIsDragging(true);
    }
  }

  function handleDragLeave(e: DragEvent<HTMLElement>) {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragging(false);
  }

  function handleDrop(e: DragEvent<HTMLElement>) {
    setIsDragging(false);
    if (!canAttach) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      void uploadFiles(e.dataTransfer.files);
    }
  }

  function submit() {
    if (!channel || !self || !canSend) return;
    const trimmed = draft.trim();
    if (!trimmed && pendingAttachments.length === 0) return;

    const finalContent =
      trimmed || pendingAttachments.map((a) => `📎 ${a.filename}`).join(', ');
    const attachmentIds =
      pendingAttachments.length > 0
        ? pendingAttachments.map((a) => a.attachmentId)
        : undefined;

    const nonce = makeNonce();
    const now = new Date().toISOString();
    const optimistic: ChatMessage = {
      id: `optimistic-${nonce}`,
      nonce,
      pending: true,
      channelId: channel.id,
      author: {
        id: self.id,
        username: self.username,
        displayName: self.displayName,
        avatarUrl: self.avatarUrl,
        isBot: false,
      },
      content: resolveShortcodesToTokens(finalContent, customEmojisByName),
      replyToId: replyingTo?.id ?? null,
      replyTo: replyingTo
        ? {
            id: replyingTo.id,
            author: replyingTo.author,
            content: replyingTo.content,
          }
        : null,
      reactions: [],
      isPinned: false,
      isEdited: false,
      metadata:
        pendingAttachments.length > 0 ? { widgets: pendingAttachments } : null,
      createdAt: now,
      updatedAt: now,
    };

    addOptimistic(optimistic);
    setDraft('');
    setCursorPosition(0);
    setPendingAttachments([]);
    setUploadError(null);
    setReplyingTo(channel.id, null);
    onSendMessage(channel.id, finalContent, nonce, replyingTo?.id ?? null, attachmentIds);
    soundFx.play('message');
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function handleSelectGif(gif: KlipyGifDTO) {
    if (!channel || !self || !canSend) return;

    const gifLink = gif.slug ? gif.pageUrl : gif.gifUrl;

    // If the user is already typing a message or has pending attachments, append the GIF URL to the draft
    if (draft.trim().length > 0 || pendingAttachments.length > 0) {
      const separator = draft.endsWith(' ') || draft.endsWith('\n') || !draft ? '' : ' ';
      const nextDraft = `${draft}${separator}${gifLink}`;
      setDraft(nextDraft);
      setCursorPosition(nextDraft.length);
      requestAnimationFrame(() => composerRef.current?.focus());
      return;
    }

    // Otherwise send the GIF immediately with an optimistic GIF widget so it renders without flicker
    const nonce = makeNonce();
    const now = new Date().toISOString();
    const optimisticWidget: LinkPreviewWidgetPayload = {
      id: `optimistic-gif-${nonce}`,
      type: 'link-preview',
      url: gifLink,
      domain: 'klipy.com',
      siteName: 'KLIPY',
      title: gif.title,
      image: {
        url: gif.gifUrl,
        width: gif.width,
        height: gif.height,
      },
      media: {
        type: 'gif',
        streamUrl: gif.gifUrl,
        mp4Url: gif.mp4Url,
        posterUrl: gif.posterUrl,
        thumbnail: gif.previewUrl,
        width: gif.width,
        height: gif.height,
      },
      authorId: self.id,
    };

    const optimistic: ChatMessage = {
      id: `optimistic-${nonce}`,
      nonce,
      pending: true,
      channelId: channel.id,
      author: {
        id: self.id,
        username: self.username,
        displayName: self.displayName,
        avatarUrl: self.avatarUrl,
        isBot: false,
      },
      content: gifLink,
      replyToId: replyingTo?.id ?? null,
      replyTo: replyingTo
        ? {
            id: replyingTo.id,
            author: replyingTo.author,
            content: replyingTo.content,
          }
        : null,
      reactions: [],
      isPinned: false,
      isEdited: false,
      metadata: { widgets: [optimisticWidget] },
      createdAt: now,
      updatedAt: now,
    };

    addOptimistic(optimistic);
    setReplyingTo(channel.id, null);
    onSendMessage(channel.id, gifLink, nonce, replyingTo?.id ?? null);
    soundFx.play('message');
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Tab') {
      if (activeMentionMatch) {
        e.preventDefault();
        applyMention(activeMentionMatch);
        return;
      }
      if (showEmojiAutocomplete) {
        e.preventDefault();
        const item =
          matchingEmojis[Math.min(emojiAutocompleteIdx, matchingEmojis.length - 1)] ??
          matchingEmojis[0];
        if (item) applyEmojiAutocomplete(item);
        return;
      }
    } else if (e.key === 'ArrowDown') {
      if (showMentionPopover && matchingMentions.length > 0) {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % matchingMentions.length);
        return;
      }
      if (showEmojiAutocomplete && matchingEmojis.length > 0) {
        e.preventDefault();
        setEmojiAutocompleteIdx((prev) => (prev + 1) % matchingEmojis.length);
        return;
      }
    } else if (e.key === 'ArrowUp') {
      if (showMentionPopover && matchingMentions.length > 0) {
        e.preventDefault();
        setSelectedIndex(
          (prev) => (prev - 1 + matchingMentions.length) % matchingMentions.length,
        );
        return;
      }
      if (showEmojiAutocomplete && matchingEmojis.length > 0) {
        e.preventDefault();
        setEmojiAutocompleteIdx(
          (prev) => (prev - 1 + matchingEmojis.length) % matchingEmojis.length,
        );
        return;
      }
    } else if (e.key === 'Escape') {
      if (showMentionPopover) {
        e.preventDefault();
        setAutocompleteDismissed(true);
        return;
      }
      if (showEmojiAutocomplete) {
        e.preventDefault();
        setEmojiAutocompleteDismissed(true);
        return;
      }
      if (replyingTo && channel) {
        setReplyingTo(channel.id, null);
        return;
      }
    } else if (e.key === 'Enter' && !e.shiftKey) {
      if (showEmojiAutocomplete) {
        e.preventDefault();
        const item =
          matchingEmojis[Math.min(emojiAutocompleteIdx, matchingEmojis.length - 1)] ??
          matchingEmojis[0];
        if (item) applyEmojiAutocomplete(item);
        return;
      }
      e.preventDefault();
      submit();
    }
  }

  function handleChange(value: string, selectionStart?: number | null) {
    setDraft(value);
    if (selectionStart !== undefined && selectionStart !== null) {
      setCursorPosition(selectionStart);
    }
    if (!channel) return;
    const now = nowMs();
    if (value.trim().length > 0 && now - lastTypingEmit.current > 2500) {
      lastTypingEmit.current = now;
      onTyping(channel.id);
    }
  }

  function startEdit(msg: ChatMessage) {
    setEditingId(msg.id);
    setEditingContent(tokensToShortcodes(msg.content, customEmojisById));
  }

  function saveEdit(messageId: string) {
    const trimmed = editingContent.trim();
    if (!trimmed) return;
    onEditMessage(messageId, trimmed);
    setEditingId(null);
    setEditingContent('');
    focusComposer();
  }

  return (
    <section
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex-1 min-w-0 h-full flex flex-col bg-transparent overflow-x-clip"
    >
      {/* Drag & drop overlay */}
      {isDragging && (
        <div className="pointer-events-none absolute inset-3 z-40 rounded-2xl border-2 border-dashed border-cyan-400 bg-cyan-500/15 backdrop-blur-xs flex flex-col items-center justify-center gap-2 glow-cyan">
          <div className="text-2xl">📎</div>
          <div className="text-sm font-semibold text-white">
            Drop files or images to upload to #{channel.name}
          </div>
          <div className="text-xs text-cyan-200">
            Stored locally in Sovereign Media Vault (SHA-256 verified · max {maxAttachmentMb} MB)
          </div>
        </div>
      )}

      {/* Channel header */}
      <header className="workspace-panel theme-divider relative z-20 min-h-14 py-2 px-2.5 sm:pl-4 sm:pr-3 border-b border-cyan-500/20 bg-[#080f1a]/85 backdrop-blur-xl flex items-center justify-between gap-2 sm:gap-2.5 shrink-0">
        {onOpenMobileLeft && (
          <button
            type="button"
            onClick={onOpenMobileLeft}
            title="Open channels & DMs"
            aria-label="Open channels & DMs"
            className="md:hidden relative h-8 w-8 rounded-xl border border-cyan-500/30 bg-[#0d1726] hover:bg-cyan-950/40 text-cyan-200 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
            {totalUnreadMentions > 0 ? (
              <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-[9px] font-bold text-white flex items-center justify-center ring-2 ring-[#080f1a]">
                {totalUnreadMentions > 99 ? '99+' : totalUnreadMentions}
              </span>
            ) : hasOtherUnreadChannels ? (
              <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-cyan-400 ring-2 ring-[#080f1a]" />
            ) : null}
          </button>
        )}
        <div className="flex-1 min-w-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-cyan-400 drop-shadow-[0_0_6px_rgba(34,211,238,0.6)] font-mono text-base flex items-center">
              {channel.type === 'GROUP_DM' ? (
                <svg
                  className="w-4 h-4 text-indigo-300 drop-shadow-[0_0_6px_rgba(129,140,248,0.75)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                  <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                </svg>
              ) : isDm ? (
                <svg
                  className="w-4 h-4 text-cyan-300"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                </svg>
              ) : isCanvas ? (
                '◈'
              ) : isCalendar ? (
                <svg
                  className="w-4 h-4 text-emerald-400"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
              ) : isVoice ? (
                <svg
                  className="w-4 h-4 text-cyan-300"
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
              ) : (
                '#'
              )}
            </span>
            {channel.type === 'GROUP_DM' && renamingGroup ? (
              <form
                onSubmit={(e) => void handleSaveGroupName(e)}
                className="flex items-center gap-1.5 min-w-0"
              >
                <input
                  type="text"
                  autoFocus
                  maxLength={64}
                  disabled={savingGroupName}
                  value={groupNameDraft}
                  onChange={(e) => {
                    setGroupNameDraft(e.target.value);
                    if (renameGroupError) setRenameGroupError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setRenamingGroup(false);
                      setRenameGroupError(null);
                    }
                  }}
                  aria-label="Group DM name"
                  className="w-48 sm:w-64 rounded-lg border border-cyan-400/50 bg-[#0b1320] px-2.5 py-1 text-xs font-semibold text-white focus:border-cyan-300 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingGroupName || !groupNameDraft.trim()}
                  className="rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer shrink-0"
                >
                  {savingGroupName ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  disabled={savingGroupName}
                  onClick={() => {
                    setRenamingGroup(false);
                    setRenameGroupError(null);
                  }}
                  className="rounded-lg border border-cyan-500/30 bg-[#0d1726] hover:bg-cyan-950/40 px-2 py-1 text-[11px] text-[#9ab0c7] hover:text-white cursor-pointer shrink-0"
                >
                  Cancel
                </button>
                {renameGroupError && (
                  <span className="text-[11px] text-rose-300 truncate">{renameGroupError}</span>
                )}
              </form>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0">
                <h2
                  onDoubleClick={channel.type === 'GROUP_DM' ? startRenamingGroup : undefined}
                  title={channel.type === 'GROUP_DM' ? 'Double-click to rename Group DM' : undefined}
                  className={`text-sm font-bold text-white truncate ${
                    channel.type === 'GROUP_DM' ? 'cursor-text' : ''
                  }`}
                >
                  {channelTitle}
                </h2>
                {channel.type === 'GROUP_DM' && (
                  <button
                    type="button"
                    onClick={startRenamingGroup}
                    title="Rename Group DM"
                    aria-label="Rename Group DM"
                    className="h-6 w-6 rounded-lg border border-cyan-500/25 bg-[#0d1726]/80 hover:border-cyan-400/50 hover:bg-cyan-950/50 text-[#8ba1bd] hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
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
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
                    </svg>
                  </button>
                )}
              </div>
            )}
            {channel.isPrivate && !isDm && (
              <span className="rounded bg-cyan-950/60 border border-cyan-500/30 px-1.5 py-0.5 text-[10px] text-cyan-200">
                🔒 Private
              </span>
            )}
            {isVoice && channel.managerUserIds && channel.managerUserIds.length > 0 && (
              <span
                title={`Stage Hosts: ${channel.managerUserIds
                  .map((uid) => members[uid]?.nickname ?? members[uid]?.user.displayName ?? uid)
                  .join(', ')}`}
                className="rounded bg-amber-950/60 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-200 flex items-center gap-1 cursor-default shrink-0"
              >
                <span>👑</span>
                <span>
                  {channel.managerUserIds.length === 1
                    ? members[channel.managerUserIds[0]]?.nickname ??
                      members[channel.managerUserIds[0]]?.user.displayName ??
                      'Stage Host'
                    : `${channel.managerUserIds.length} Hosts`}
                </span>
              </span>
            )}
            {channel.topic && (
              <>
                <span className="hidden sm:inline text-cyan-500/30">|</span>
                <p className="hidden sm:block text-xs text-[#8ba1bd] truncate" title={channel.topic}>
                  {channel.topic}
                </p>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 max-w-full">
            <ChannelBotPill channel={channel} canSend={canSend} />

            {isVoice && !isConnectedToVoice && (
              <button
                type="button"
                disabled={!canConnectVoice}
                onClick={() => requestJoinVoice(channel.id)}
                title={canConnectVoice ? 'Connect to Voice' : 'Missing Connect Voice permission'}
                className="rounded-full bg-emerald-600/85 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed border border-emerald-400/50 glow-emerald px-2.5 sm:px-3.5 py-1 text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer"
              >
                <span>🔊</span>
                <span className="hidden sm:inline">Connect to Voice</span>
                <span className="sm:hidden">Join Voice</span>
              </button>
            )}

            {hasWorkspacePane && canReadVoiceChat && (
              <div className="flex flex-wrap items-center rounded-xl border border-cyan-500/30 bg-[#071019] p-0.5 text-[11px] max-w-full">
                {(isVoice
                  ? ([
                      { id: 'board', label: '🖥️ Stage Only', shortLabel: '🖥️ Stage' },
                      { id: 'split', label: '◫ Split View', shortLabel: '◫ Split' },
                      { id: 'chat', label: '💬 Chat Only', shortLabel: '💬 Chat' },
                    ] as const)
                  : ([
                      { id: 'board', label: '◈ Full Board', shortLabel: '◈ Board' },
                      { id: 'split', label: '◫ Split View', shortLabel: '◫ Split' },
                      { id: 'chat', label: '💬 Chat Only', shortLabel: '💬 Chat' },
                    ] as const)
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setActiveViewMode(m.id);
                      if (m.id !== 'board') {
                        focusComposer();
                      }
                    }}
                    className={`inline-flex items-center gap-1 sm:gap-1.5 rounded-lg px-1.5 sm:px-2 py-0.5 font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      activeViewMode === m.id
                        ? isVoice
                          ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50 shadow-xs'
                          : 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/50 shadow-xs'
                        : 'text-[#8b95a7] hover:text-white border border-transparent'
                    }`}
                  >
                    <span className="hidden sm:inline">{m.label}</span>
                    <span className="sm:hidden">{m.shortLabel}</span>
                    {m.id === 'chat' && isBoardOnly && (
                      stageUnreadMentions > 0 ? (
                        <span
                          title={`${stageUnreadMentions} unread @mention${
                            stageUnreadMentions === 1 ? '' : 's'
                          }${
                            stageUnreadCount > stageUnreadMentions
                              ? ` (${stageUnreadCount} new message${stageUnreadCount === 1 ? '' : 's'})`
                              : ''
                          }`}
                          className="min-w-[16px] h-4 px-1.5 rounded-full bg-rose-600 text-[9px] font-bold text-white flex items-center justify-center shadow-xs"
                        >
                          @{stageUnreadMentions > 99 ? '99+' : stageUnreadMentions}
                        </span>
                      ) : stageUnreadCount > 0 ? (
                        <span
                          title={`${stageUnreadCount} new message${
                            stageUnreadCount === 1 ? '' : 's'
                          } in chat`}
                          className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.9)] shrink-0"
                        />
                      ) : null
                    )}
                  </button>
                ))}
              </div>
            )}

            <ChannelNotificationBell channel={channel} />

            {!isDm && (canManageChannels || isChannelMgr || canManageMessages) && (
              <button
                type="button"
                onClick={() =>
                  onOpenChannelOptions(channel, {
                    initialTab: !canManageChannels && !isChannelMgr ? 'purge' : 'overview',
                  })
                }
                title="Channel Options, Permissions & Purge"
                aria-label="Channel Options, Permissions & Purge"
                className="h-8 w-8 rounded-xl border border-cyan-500/30 bg-[#0d1726] hover:bg-cyan-950/40 hover:border-cyan-400/50 text-cyan-300/80 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <span aria-hidden="true">⚙️</span>
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleRight}
          title={rightOpen ? 'Collapse context window' : 'Expand context window'}
          aria-label={rightOpen ? 'Collapse context window' : 'Expand context window'}
          className="relative h-8 w-8 rounded-xl border border-cyan-500/30 bg-[#0d1726] hover:bg-cyan-950/40 hover:border-cyan-400/50 text-cyan-300/80 hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <span className="hidden md:flex items-center justify-center">
            {rightOpen ? (
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            ) : (
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            )}
          </span>
          <span className="flex md:hidden items-center justify-center">
            {mobileRightOpen ? (
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            ) : (
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            )}
          </span>
          {!rightOpen && notificationBadgeCount > 0 && (
            <span
              title={`${notificationBadgeCount} unread notification${notificationBadgeCount === 1 ? '' : 's'}`}
              className="hidden md:flex absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-[9px] font-bold text-white items-center justify-center shadow-xs ring-2 ring-[#080f1a]"
            >
              {notificationBadgeCount > 99 ? '99+' : notificationBadgeCount}
            </span>
          )}
          {!mobileRightOpen && notificationBadgeCount > 0 && (
            <span
              title={`${notificationBadgeCount} unread notification${notificationBadgeCount === 1 ? '' : 's'}`}
              className="flex md:hidden absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-[9px] font-bold text-white items-center justify-center shadow-xs ring-2 ring-[#080f1a]"
            >
              {notificationBadgeCount > 99 ? '99+' : notificationBadgeCount}
            </span>
          )}
        </button>
      </header>

      {/* Pinned Voice Music Player bar */}
      {isVoice && <VoiceMusicPlayerPanel channelId={channel.id} />}

      {/* Horizontal Split Workspace + Chat Body */}
      <div
        ref={splitContainerRef}
        className="relative flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden"
      >
        {isResizingSplit && (
          <div className="fixed inset-0 z-50 cursor-col-resize select-none" aria-hidden="true" />
        )}

        {/* Shared Calendar Workspace (Full Pane) */}
        {isCalendar && <CalendarWorkspace channelId={channel.id} />}

        {/* Interactive Web Canvas or Voice Stage Workspace (Left / Full Pane) */}
        {!isCalendar && hasWorkspacePane && activeViewMode !== 'chat' && (
          <div
            style={
              activeViewMode === 'split'
                ? ({ '--split-pane-width': `calc(${splitRatio}% - 4px)` } as CSSProperties)
                : undefined
            }
            className={
              activeViewMode === 'board'
                ? 'workspace-panel flex-1 min-w-0 min-h-0 h-full overflow-hidden flex flex-col'
                : 'workspace-panel theme-divider shrink-0 min-w-0 w-full h-[45%] md:h-full md:w-[var(--split-pane-width)] border-b border-cyan-500/20 md:border-b-0 overflow-hidden flex flex-col'
            }
          >
            {isVoice ? (
              <VoiceStage channelId={channel.id} />
            ) : (
              <CanvasWorkspace channelId={channel.id} />
            )}
          </div>
        )}

        {/* Draggable Horizontal Split Resize Handle */}
        {hasWorkspacePane && activeViewMode === 'split' && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize stage and chat panes"
            aria-valuemin={MIN_SPLIT_RATIO}
            aria-valuemax={MAX_SPLIT_RATIO}
            aria-valuenow={Math.round(splitRatio)}
            tabIndex={0}
            title="Drag to resize · Double-click to reset"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              setIsResizingSplit(true);
            }}
            onDoubleClick={handleSplitReset}
            onKeyDown={handleSplitKeyDown}
            className="hidden md:flex group relative w-2 shrink-0 h-full cursor-col-resize select-none touch-none items-center justify-center focus:outline-none z-20"
          >
            <div
              className={`h-full w-[2px] transition-colors ${
                isResizingSplit
                  ? 'bg-cyan-400/80 shadow-[0_0_10px_rgba(34,211,238,0.6)]'
                  : 'bg-cyan-500/25 group-hover:bg-cyan-400/70 group-focus-visible:bg-cyan-400/80'
              }`}
            />
            <div
              className={`pointer-events-none absolute w-1.5 h-12 rounded-full transition-all ${
                isResizingSplit
                  ? 'bg-cyan-300 shadow-[0_0_12px_rgba(34,211,238,0.85)] scale-y-110'
                  : 'bg-cyan-400/50 group-hover:bg-cyan-300 group-focus-visible:bg-cyan-300 group-hover:shadow-[0_0_10px_rgba(34,211,238,0.65)]'
              }`}
            />
          </div>
        )}

        {/* Message stream & composer (Right / Full Pane; hidden when Canvas/Stage is set to Full Board/Stage or Calendar) */}
        {!isCalendar && (!hasWorkspacePane || activeViewMode !== 'board') && (
          <div className="chat-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden">
          <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
            <div
              ref={scrollContainerRef}
              onScroll={handleScroll}
              onWheel={(e) => {
                if (e.deltaY < 0) scrollingToBottomRef.current = false;
              }}
              onTouchMove={() => {
                scrollingToBottomRef.current = false;
              }}
              className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2.5 sm:px-5 py-3 sm:py-4 selectable"
            >
              <div ref={scrollContentRef} className="space-y-3">
            <div className="rounded-2xl border border-cyan-500/25 bg-[#0a1320]/75 backdrop-blur-md p-4 mb-4 shadow-lg">
              <div className="text-base font-bold text-white mb-0.5">
                {isDm ? (
                  <>
                    Conversation with <span className="text-cyan-400">{channelTitle}</span>
                  </>
                ) : (
                  <>
                    Welcome to{' '}
                    <span className="text-cyan-400 drop-shadow-[0_0_8px_rgba(34,211,238,0.4)]">
                      #{channel.name}
                    </span>
                  </>
                )}
              </div>
              <p className="text-xs text-[#8ba1bd]">
                {channel.topic ||
                  (isDm
                    ? 'This direct message stream is private between its participants.'
                    : 'Low-latency WebRTC voice, video & screen-sharing stage')}
              </p>
            </div>

            {channelState?.loading && items.length === 0 && (
              <div className="text-xs text-[#7f95b0] py-4 text-center">Loading message history…</div>
            )}

            {items.map((msg, idx) => {
              const prev = items[idx - 1];
              const showDayDivider = !prev || !isSameLocalDay(prev.createdAt, msg.createdAt);
              const messageWidgets = extractMessageWidgets(msg.metadata);
              const webhookWidget = messageWidgets.find(
                (w): w is WebhookCardWidgetPayload => w.type === 'webhook-card',
              );
              const prevIsWebhook = prev
                ? extractMessageWidgets(prev.metadata).some((w) => w.type === 'webhook-card')
                : false;
              const compact =
                !showDayDivider &&
                !msg.replyTo &&
                prev &&
                prev.author.id === msg.author.id &&
                prevIsWebhook === Boolean(webhookWidget) &&
                new Date(msg.createdAt).getTime() - new Date(prev.createdAt).getTime() <
                  5 * 60 * 1000;

              const isMine = msg.author.id === self?.id;
              const canDelete = isDm || isMine || canManageMessagesOrMgr;
              const canPin = isDm || canManageMessages;
              const isHighlighted = highlightedMessageId === msg.id;
              const myMember = self ? members[self.id] : undefined;
              const authorMember = members[msg.author.id];
              const authorAvatarUrl = authorMember?.user.avatarUrl ?? msg.author.avatarUrl;
              const mentionCheck = !isMine
                ? checkMessageMention(msg.content, self, myMember?.nickname)
                : { isMentioned: false, isEveryone: false, mentionType: null };

              const showCyberCardFrame = true;

              const dayDividerLabel = showDayDivider
                ? formatDayDividerLabel(msg.createdAt, nowForTimestamps)
                : '';

              return (
                <Fragment key={msg.id}>
                  {showDayDivider && dayDividerLabel && (
                    <div
                      role="separator"
                      aria-label={dayDividerLabel}
                      className="flex items-center gap-3 my-3 px-2 select-none"
                    >
                      <div className="h-px flex-1 bg-gradient-to-r from-transparent via-[#23324a] to-[#23324a]" />
                      <span className="rounded-full border border-[#23324a]/80 bg-[#0d1523]/90 px-3 py-0.5 text-[11px] font-semibold tracking-wide text-[#8ba1bd] shadow-sm">
                        {dayDividerLabel}
                      </span>
                      <div className="h-px flex-1 bg-gradient-to-l from-transparent via-[#23324a] to-[#23324a]" />
                    </div>
                  )}
                  <div
                    ref={(el) => {
                    messageRefs.current[msg.id] = el;
                  }}
                  onClick={() => {
                    if (
                      typeof window !== 'undefined' &&
                      window.innerWidth < 768 &&
                      !msg.pending &&
                      !window.getSelection()?.toString()
                    ) {
                      setActiveTouchMsgId((cur) => (cur === msg.id ? null : msg.id));
                    }
                  }}
                  className={`group relative rounded-xl px-1 py-0.5 transition-colors ${
                    isHighlighted
                      ? 'bg-cyan-500/15 ring-1 ring-cyan-400/50'
                      : mentionCheck.isMentioned
                        ? mentionCheck.isEveryone
                          ? 'border-l-2 border-amber-400 bg-amber-500/10'
                          : 'border-l-2 border-cyan-400 bg-cyan-500/10'
                        : ''
                  } ${compact ? 'pt-0.5' : 'mt-2.5'}`}
                >
                  {/* Inline quoted reply banner */}
                  {msg.replyTo && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHighlightedMessage(msg.replyTo!.id);
                      }}
                      className="mb-1 ml-10 sm:ml-12 flex items-center gap-1.5 text-[11px] text-[#8ba1bd] hover:text-white truncate max-w-[calc(100%-2.5rem)] sm:max-w-[calc(100%-3rem)] cursor-pointer"
                    >
                      <span className="text-cyan-400">↱</span>
                      <span className="font-medium text-cyan-300">
                        @{msg.replyTo.author.displayName}
                      </span>
                      <span className="truncate opacity-80">
                        {stripMarkdownPreview(msg.replyTo.content)}
                      </span>
                    </button>
                  )}

                  {/* Hover / Touch Action Toolbar */}
                  {!msg.pending && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`${
                        activeTouchMsgId === msg.id
                          ? 'opacity-100 pointer-events-auto'
                          : 'opacity-0 pointer-events-none md:pointer-events-auto'
                      } md:opacity-0 md:group-hover:opacity-100 absolute -top-3 right-2 sm:right-4 z-20 flex flex-wrap items-center gap-0.5 max-w-[calc(100vw-2rem)] rounded-lg border border-cyan-500/35 bg-[#0c1624]/95 px-1.5 py-0.5 shadow-xl transition-opacity select-none`}
                    >
                      {canSend && (
                        <>
                          <button
                            type="button"
                            onClick={() => setPickerMessageId((cur) => (cur === msg.id ? null : msg.id))}
                            title="Add reaction"
                            className="rounded px-1.5 py-0.5 text-xs hover:bg-cyan-950/60 cursor-pointer"
                          >
                            😊
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSelectReply(msg)}
                            title="Reply"
                            className="rounded px-1.5 py-0.5 text-[11px] text-cyan-100 hover:bg-cyan-950/60 hover:text-white cursor-pointer"
                          >
                            Reply
                          </button>
                        </>
                      )}
                      {canPin && (
                        <button
                          type="button"
                          onClick={() => onPinMessage(msg.id, !msg.isPinned)}
                          title={msg.isPinned ? 'Unpin' : 'Pin'}
                          className="rounded px-1.5 py-0.5 text-[11px] text-cyan-100 hover:bg-cyan-950/60 hover:text-white cursor-pointer"
                        >
                          {msg.isPinned ? 'Unpin' : 'Pin'}
                        </button>
                      )}
                      {isMine && (
                        <button
                          type="button"
                          onClick={() => startEdit(msg)}
                          title="Edit message"
                          className="rounded px-1.5 py-0.5 text-[11px] text-cyan-100 hover:bg-cyan-950/60 hover:text-white cursor-pointer"
                        >
                          Edit
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteMsg(msg)}
                          title="Delete message"
                          className="rounded px-1.5 py-0.5 text-[11px] text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                        >
                          Del
                        </button>
                      )}
                      {!isDm && canManageMessagesOrMgr && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenChannelOptions(channel, {
                              initialTab: 'purge',
                              initialPurgeUser: msg.author,
                            })
                          }
                          title={`Purge messages from ${msg.author.displayName}`}
                          className="rounded px-1.5 py-0.5 text-[11px] text-rose-300/80 hover:bg-rose-500/15 hover:text-rose-200 cursor-pointer"
                        >
                          Purge
                        </button>
                      )}
                    </div>
                  )}

                  {/* Quick Emoji Picker Popover */}
                  {pickerMessageId === msg.id && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="absolute -top-11 right-2 sm:right-4 z-30 flex flex-wrap items-center gap-1 max-w-[calc(100vw-2rem)] rounded-xl border border-cyan-500/35 bg-[#0c1624] px-2 py-1 shadow-xl select-none"
                    >
                      {QUICK_EMOJIS.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => {
                            onReactMessage(msg.id, em);
                            setPickerMessageId(null);
                          }}
                          className="rounded p-1 text-sm hover:bg-cyan-950/60 cursor-pointer"
                        >
                          {em}
                        </button>
                      ))}
                      <div className="w-px h-4 bg-cyan-500/25 mx-0.5" />
                      <button
                        type="button"
                        onClick={() => {
                          setPickerMessageId(null);
                          setReactionFullPickerMsgId(msg.id);
                        }}
                        title="More emojis (including guild custom emojis)"
                        aria-label="Open full emoji picker"
                        className="rounded px-1.5 py-0.5 text-xs font-bold text-cyan-200 hover:bg-cyan-950/60 hover:text-white cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  )}

                  {/* Full Emoji Picker for Message Reaction */}
                  {reactionFullPickerMsgId === msg.id && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="relative"
                    >
                      <EmojiPicker
                        open
                        customEmojis={customEmojis}
                        canManageEmojis={canManageEmojis}
                        onManageEmojis={() => openUserSettingsTab('emojis')}
                        onClose={() => setReactionFullPickerMsgId(null)}
                        onSelect={(sel) => {
                          const key =
                            sel.kind === 'custom'
                              ? formatCustomReactionKey(sel.emoji.id)
                              : sel.emoji;
                          onReactMessage(msg.id, key);
                          setReactionFullPickerMsgId(null);
                        }}
                        className="absolute top-1 right-2 sm:right-4 z-50 w-[356px] max-w-[calc(100vw-24px)] h-[410px] flex flex-col rounded-xl border border-[#232a3b] bg-[#121621]/95 shadow-2xl backdrop-blur-xl overflow-hidden"
                      />
                    </div>
                  )}

                  <div className="flex items-start gap-2 sm:gap-3">
                    {compact ? (
                      <time
                        dateTime={msg.createdAt}
                        title={formatFullTimestamp(msg.createdAt)}
                        className="w-8 sm:w-9 shrink-0 text-[10px] text-transparent group-hover:text-[#6e829c] text-right select-none pt-1 cursor-default"
                      >
                        {formatMessageTime(msg.createdAt)}
                      </time>
                    ) : (
                      <div
                        className={`relative h-8 w-8 sm:h-9 sm:w-9 rounded-full overflow-hidden flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 select-none ${
                          msg.author.isBot
                            ? 'bg-[#17142b] text-purple-200 ring-2 ring-purple-500/80 glow-purple'
                            : 'bg-[#1a1326] text-pink-100 ring-2 ring-pink-500/85 glow-magenta'
                        }`}
                      >
                        {authorAvatarUrl ? (
                          <img
                            src={authorAvatarUrl}
                            alt={msg.author.displayName}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          msg.author.displayName.slice(0, 2).toUpperCase()
                        )}
                      </div>
                    )}

                    <div
                      className={`min-w-0 flex-1 relative ${
                        showCyberCardFrame
                          ? msg.author.isBot
                            ? 'chat-message-bubble-bot rounded-2xl backdrop-blur-md px-4 py-2.5'
                            : `chat-message-bubble rounded-2xl backdrop-blur-sm px-3.5 ${compact ? 'py-1.5' : 'py-2'}`
                          : 'px-3.5 py-0.5'
                      }`}
                    >
                      {!compact && (
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="flex items-baseline gap-2 flex-wrap">
                            <span className="text-xs font-bold text-white">
                              {msg.author.displayName}
                            </span>
                            {mentionCheck.isMentioned && (
                              <span
                                className={`rounded px-1.5 py-0.2 text-[9px] font-semibold ${
                                  mentionCheck.isEveryone
                                    ? 'bg-amber-500/20 border border-amber-500/40 text-amber-300'
                                    : 'bg-cyan-500/25 border border-cyan-400/40 text-cyan-200'
                                }`}
                              >
                                {mentionCheck.isEveryone ? '@everyone' : '@ Mentioned'}
                              </span>
                            )}
                            {msg.author.isBot && (
                              <span className="rounded bg-purple-500/25 border border-purple-400/50 px-1.5 py-0.2 text-[9px] font-bold tracking-wider text-purple-200">
                                AI BOT
                              </span>
                            )}
                            {webhookWidget && (
                              <span
                                title={
                                  webhookWidget.source &&
                                  webhookWidget.source !== 'External Webhook'
                                    ? `Webhook · ${webhookWidget.source}`
                                    : 'Webhook'
                                }
                                aria-label={
                                  webhookWidget.source &&
                                  webhookWidget.source !== 'External Webhook'
                                    ? `Webhook: ${webhookWidget.source}`
                                    : 'Webhook'
                                }
                                className="inline-flex items-center self-center text-amber-400/90 select-none"
                              >
                                <svg
                                  viewBox="0 0 16 16"
                                  fill="currentColor"
                                  aria-hidden="true"
                                  className="h-3 w-3"
                                >
                                  <path d="M9.5 1.5L3.5 9h4l-1 5.5 6-7.5h-4l1-5.5z" />
                                </svg>
                              </span>
                            )}
                            {streamingMessages[msg.id] && (
                              <span className="inline-flex items-center gap-1 rounded bg-purple-500/20 border border-purple-400/40 px-1.5 py-0.2 text-[9px] font-medium text-purple-200 animate-pulse">
                                <span className="inline-block h-1.5 w-1.5 rounded-full bg-purple-400 animate-ping mr-0.5" />
                                {msg.author.displayName} is thinking…
                              </span>
                            )}
                            <time
                              dateTime={msg.createdAt}
                              title={formatFullTimestamp(msg.createdAt)}
                              className="text-[10px] text-[#7f95b0] cursor-default"
                            >
                              {formatMessageTimestamp(msg.createdAt, nowForTimestamps)}
                            </time>
                            {msg.isPinned && (
                              <span className="text-[10px] text-amber-400 font-medium">📌 Pinned</span>
                            )}
                          </div>
                          {!msg.pending && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveTouchMsgId((cur) => (cur === msg.id ? null : msg.id));
                              }}
                              aria-label="Message actions"
                              className="md:hidden h-6 w-6 rounded-md text-[#7f95b0] hover:text-white flex items-center justify-center text-xs shrink-0 cursor-pointer"
                            >
                              ⋯
                            </button>
                          )}
                        </div>
                      )}

                      {editingId === msg.id ? (
                        <div className="mt-1 space-y-1.5">
                          <textarea
                            ref={editTextareaRef}
                            rows={1}
                            autoFocus
                            maxLength={maxMessageLength}
                            value={editingContent}
                            onChange={(e) => setEditingContent(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                saveEdit(msg.id);
                              } else if (e.key === 'Escape') {
                                setEditingId(null);
                                focusComposer();
                              }
                            }}
                            style={{ fontSize: 'var(--chat-font-size, 14px)' }}
                            className="w-full rounded-lg border border-cyan-400/60 bg-[#060b12] px-3 py-1.5 text-white leading-relaxed resize-none overflow-y-hidden focus:outline-none"
                          />
                          <div className="flex items-center gap-2 text-[11px] text-[#8ba1bd]">
                            <span>Enter to save · Esc to cancel</span>
                            <button
                              type="button"
                              onClick={() => saveEdit(msg.id)}
                              className="text-cyan-400 hover:text-cyan-300 font-medium cursor-pointer"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (() => {
                        const trimmed = msg.content.trim();
                        const isStandaloneGif =
                          !msg.failed &&
                          trimmed.startsWith('http') &&
                          !/\s/.test(trimmed) &&
                          messageWidgets.some(
                            (w): w is LinkPreviewWidgetPayload =>
                              w.type === 'link-preview' &&
                              w.media?.type === 'gif' &&
                              w.url.replace(/\/+$/, '') === trimmed.replace(/\/+$/, ''),
                          );
                        if (isStandaloneGif) {
                          return msg.isEdited ? (
                            <span className="text-[10px] text-[#6e778c] select-none">(edited)</span>
                          ) : null;
                        }
                        return (
                          <div
                            className={`leading-relaxed ${
                              msg.pending
                                ? 'text-[#8ba1bd]'
                                : msg.failed
                                  ? 'text-rose-400'
                                  : 'text-[#e6eef8]'
                            }`}
                            style={{ fontSize: 'var(--chat-font-size, 14px)' }}
                          >
                            <MarkdownContent content={msg.content} />
                            {msg.isEdited && (
                              <span className="ml-1.5 text-[10px] text-[#6e778c] select-none">
                                (edited)
                              </span>
                            )}
                          </div>
                        );
                      })()}

                      {/* Interactive Chat Widgets (Webhook Cards, Attachments, Link Previews) */}
                      <MessageWidgetsRenderer messageId={msg.id} metadata={msg.metadata} />

                      {/* Reactions bar */}
                      {msg.reactions && msg.reactions.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1 select-none">
                          {msg.reactions.map((r) => {
                            const mine = self ? r.userIds.includes(self.id) : false;
                            const reactorNames = resolveReactionUserNames(
                              r.userIds,
                              members,
                              self,
                              authorByUserId,
                            );
                            const reactorNamesText = formatReactionNames(reactorNames);
                            const showTooltip = (el: HTMLButtonElement) => {
                              const rect = el.getBoundingClientRect();
                              setHoveredReaction({
                                messageId: msg.id,
                                emoji: r.emoji,
                                anchorRect: {
                                  top: rect.top,
                                  bottom: rect.bottom,
                                  left: rect.left,
                                  width: rect.width,
                                },
                              });
                            };
                            const hideTooltip = () => {
                              setHoveredReaction((cur) =>
                                cur && cur.messageId === msg.id && cur.emoji === r.emoji ? null : cur,
                              );
                            };
                            const customId = parseCustomReactionId(r.emoji);
                            const customEmoji = customId ? customEmojisById.get(customId) : undefined;
                            const reactionLabel = customEmoji
                              ? `:${customEmoji.name}:`
                              : customId
                                ? ':deleted:'
                                : r.emoji;
                            return (
                              <button
                                key={r.emoji}
                                type="button"
                                aria-label={
                                  reactorNamesText
                                    ? `${reactionLabel} reaction (${r.userIds.length}): ${reactorNamesText}`
                                    : `${reactionLabel} reaction (${r.userIds.length})`
                                }
                                onClick={() => onReactMessage(msg.id, r.emoji)}
                                onPointerEnter={(e) => {
                                  if (e.pointerType !== 'touch') showTooltip(e.currentTarget);
                                }}
                                onPointerLeave={hideTooltip}
                                onFocus={(e) => showTooltip(e.currentTarget)}
                                onBlur={hideTooltip}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors cursor-pointer ${
                                  mine
                                    ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-100'
                                    : 'border-cyan-500/25 bg-[#0e1928] text-[#9ab0c7] hover:border-cyan-400/45'
                                }`}
                              >
                                {customEmoji ? (
                                  <img
                                    src={customEmoji.url}
                                    alt={`:${customEmoji.name}:`}
                                    className="w-4 h-4 object-contain"
                                  />
                                ) : customId ? (
                                  <span className="text-[10px] font-mono opacity-75">:deleted:</span>
                                ) : (
                                  <span>{r.emoji}</span>
                                )}
                                <span className="text-[11px] font-medium">{r.userIds.length}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {msg.failed && (
                        <div className="mt-1 flex items-center gap-2 text-[11px] text-rose-400">
                          <span>Failed to send: {msg.error ?? 'Error'}</span>
                          <button
                            type="button"
                            onClick={() => removeMessage(channel.id, msg.nonce ?? msg.id)}
                            className="underline hover:text-rose-300 cursor-pointer"
                          >
                            Dismiss
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                </Fragment>
              );
            })}
              </div>
            </div>

            {showGoToCurrent && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    scrollToBottom('smooth');
                    focusComposer();
                  }}
                  className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-cyan-400/50 bg-[#0b1624]/95 hover:bg-[#102035] px-3.5 py-1.5 text-xs font-semibold text-cyan-100 hover:text-white shadow-lg glow-cyan backdrop-blur-md transition-all cursor-pointer"
                >
                  <svg
                    className="h-3.5 w-3.5 text-cyan-300"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 5v14" />
                    <path d="m19 12-7 7-7-7" />
                  </svg>
                  <span>Go to current</span>
                </button>
              </div>
            )}
          </div>

          {/* Typing indicator bar */}
          <div className="min-h-5 py-0.5 px-3 sm:px-5 text-[11px] text-[#8b95a7] flex items-center">
            {typingNames.length > 0 && (
              <span className="flex items-center gap-1.5">
                <span className="inline-flex gap-0.5">
                  <span className="h-1 w-1 rounded-full bg-indigo-400 animate-bounce" />
                  <span className="h-1 w-1 rounded-full bg-indigo-400 animate-bounce [animation-delay:120ms]" />
                  <span className="h-1 w-1 rounded-full bg-indigo-400 animate-bounce [animation-delay:240ms]" />
                </span>
                <span>
                  <strong className="text-white font-medium">{typingNames.join(', ')}</strong>{' '}
                  {typingNames.length === 1 ? 'is' : 'are'} typing…
                </span>
              </span>
            )}
          </div>

          {/* Message composer */}
          <div className="relative px-2.5 sm:px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4 pt-1">
            {/* Hidden file input for attachment uploads */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void uploadFiles(e.target.files);
                  e.target.value = '';
                }
              }}
              className="hidden"
            />

            {/* Mention Autocomplete Popover */}
            {showMentionPopover && (
              <div className="mb-2 max-h-56 overflow-y-auto rounded-xl border border-[#232a3b] bg-[#131722] p-1.5 shadow-xl space-y-0.5">
                <div className="flex items-center justify-between px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
                  <span>Members & Roles</span>
                  <span className="text-[9px] lowercase tracking-normal text-[#8b95a7] font-normal">
                    Press <kbd className="font-mono text-indigo-300 bg-[#1e2433] px-1 py-0.5 rounded border border-[#2b354d]">Tab</kbd> to auto-fill
                  </span>
                </div>
                {matchingMentions.map((s, idx) => {
                  const isSelected =
                    idx === Math.min(selectedIndex, matchingMentions.length - 1);
                  return (
                    <button
                      key={s.id}
                      ref={(el) => {
                        mentionRefs.current[idx] = el;
                      }}
                      type="button"
                      onClick={() => applyMention(s)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#1c2233] border border-indigo-500/50 shadow-xs'
                          : 'hover:bg-[#161a26] border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`h-5 w-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                            s.isSpecial
                              ? 'bg-amber-500/20 text-amber-300'
                              : s.isRole
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-indigo-500/20 text-indigo-300'
                          }`}
                          style={
                            s.roleColor
                              ? { backgroundColor: `${s.roleColor}33`, color: s.roleColor }
                              : undefined
                          }
                        >
                          {s.isSpecial ? '📣' : s.isRole ? '🛡️' : s.name.slice(1, 2).toUpperCase()}
                        </span>
                        <div className="truncate">
                          <span className="text-xs font-semibold text-white">{s.name}</span>
                          <span className="text-[11px] text-[#8b95a7] ml-1.5">{s.sub}</span>
                        </div>
                      </div>
                      <span
                        className={`text-[10px] font-mono shrink-0 px-1.5 py-0.5 rounded transition-colors ${
                          isSelected
                            ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-medium'
                            : 'text-[#6e778c]'
                        }`}
                      >
                        {isSelected ? 'Tab ⇥' : 'Tag'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Emoji Shortcode Autocomplete Popover */}
            {showEmojiAutocomplete && (
              <div className="mb-2 max-h-56 overflow-y-auto rounded-xl border border-[#232a3b] bg-[#131722] p-1.5 shadow-xl space-y-0.5">
                <div className="flex items-center justify-between px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
                  <span>Emojis matching :{emojiQueryMatch?.query}</span>
                  <span className="text-[9px] lowercase tracking-normal text-[#8b95a7] font-normal">
                    Press <kbd className="font-mono text-indigo-300 bg-[#1e2433] px-1 py-0.5 rounded border border-[#2b354d]">Tab</kbd> or <kbd className="font-mono text-indigo-300 bg-[#1e2433] px-1 py-0.5 rounded border border-[#2b354d]">Enter</kbd>
                  </span>
                </div>
                {matchingEmojis.map((item, idx) => {
                  const isSelected =
                    idx === Math.min(emojiAutocompleteIdx, matchingEmojis.length - 1);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => applyEmojiAutocomplete(item)}
                      onMouseEnter={() => setEmojiAutocompleteIdx(idx)}
                      className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#1c2233] border border-indigo-500/50 shadow-xs'
                          : 'hover:bg-[#161a26] border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {item.kind === 'custom' ? (
                          <img
                            src={item.url}
                            alt={`:${item.name}:`}
                            className="w-5 h-5 object-contain shrink-0"
                          />
                        ) : (
                          <span className="text-base leading-none w-5 text-center shrink-0">
                            {item.emoji}
                          </span>
                        )}
                        <span className="text-xs font-mono font-medium text-white truncate">
                          :{item.name}:
                        </span>
                      </div>
                      <span
                        className={`text-[10px] shrink-0 px-1.5 py-0.5 rounded ${
                          item.kind === 'custom'
                            ? 'bg-indigo-500/20 text-indigo-300'
                            : 'text-[#6e778c]'
                        }`}
                      >
                        {item.kind === 'custom' ? 'Guild' : 'Emoji'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Upload error banner */}
            {uploadError && (
              <div className="mb-1.5 flex items-center justify-between rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
                <span>{uploadError}</span>
                <button
                  type="button"
                  onClick={() => setUploadError(null)}
                  className="ml-2 text-rose-300 hover:text-white cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Pending attachment chips */}
            {pendingAttachments.length > 0 && (
              <div className="mb-1.5 flex flex-wrap items-center gap-2 rounded-xl border border-[#232a3b] bg-[#131722] p-2">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.attachmentId}
                    className="flex items-center gap-2 rounded-lg border border-indigo-500/30 bg-[#1a2030] px-2.5 py-1 text-xs text-white"
                  >
                    <span>{att.isImage ? '🖼️' : '📎'}</span>
                    <span className="max-w-44 truncate font-medium">{att.filename}</span>
                    <button
                      type="button"
                      onClick={() => removePendingAttachment(att.attachmentId)}
                      className="text-[#8b95a7] hover:text-rose-400 cursor-pointer"
                      title="Remove attachment"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            {replyingTo && (
              <div className="mb-1.5 flex items-center justify-between rounded-t-xl border border-b-0 border-cyan-500/30 bg-[#0b1624] px-3.5 py-1.5 text-xs text-[#9ab0c7]">
                <span className="truncate">
                  Replying to{' '}
                  <strong className="text-cyan-300">@{replyingTo.author.displayName}</strong>:{' '}
                  <span className="opacity-80">{stripMarkdownPreview(replyingTo.content)}</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setReplyingTo(channel.id, null);
                    focusComposer();
                  }}
                  className="ml-2 text-[#8b95a7] hover:text-white cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            <div className="relative chat-composer rounded-2xl border border-cyan-400/50 bg-[#08121f]/95 focus-within:border-cyan-300 glow-cyan px-3 py-2 flex items-end gap-2.5 transition-colors">
              <GifPicker
                open={gifPickerOpen}
                canManageGuild={hasPermission(permissions, Permissions.MANAGE_GUILD)}
                onClose={() => setGifPickerOpen(false)}
                onSelectGif={handleSelectGif}
              />
              <EmojiPicker
                open={composerEmojiPickerOpen}
                customEmojis={customEmojis}
                canManageEmojis={canManageEmojis}
                onManageEmojis={() => openUserSettingsTab('emojis')}
                onClose={() => setComposerEmojiPickerOpen(false)}
                onSelect={insertComposerEmoji}
              />
              <textarea
                ref={composerRef}
                rows={1}
                disabled={!canSend}
                maxLength={maxMessageLength}
                value={draft}
                onChange={(e) => handleChange(e.target.value, e.target.selectionStart)}
                onClick={(e) => setCursorPosition(e.currentTarget.selectionStart)}
                onKeyUp={(e) => setCursorPosition(e.currentTarget.selectionStart)}
                onSelect={(e) => setCursorPosition(e.currentTarget.selectionStart)}
                onKeyDown={onKeyDown}
                onPaste={handlePaste}
                placeholder={(() => {
                  if (!canSend) return 'You do not have permission to post in this channel';
                  const supportsBots =
                    channel.allowAiAgents && channelSupportsBotResponses(channel.type);
                  const requireMention = channel.botRequireMention ?? true;
                  if (supportsBots && !requireMention) {
                    const resolved = resolveChannelBot(channel, bots);
                    if (resolved.bot) {
                      return `Chat directly with ${resolved.bot.displayName} (@${resolved.bot.username}) in #${channel.name} (no @mention needed)…`;
                    }
                  }
                  return `Message ${isDm ? channelTitle : `#${channel.name}`} — @mention members or press Ctrl+K…`;
                })()}
                style={{ fontSize: 'var(--chat-font-size, 14px)' }}
                className="flex-1 bg-transparent text-white placeholder-[#6d839e] resize-none focus:outline-none leading-relaxed py-0.5 min-h-[28px] overflow-y-hidden"
              />

              <div className="flex items-center gap-2 shrink-0">
                {draft.length > maxMessageLength * 0.85 && (
                  <span
                    className={`text-[10px] font-mono shrink-0 ${
                      draft.length >= maxMessageLength ? 'text-rose-400' : 'text-amber-300/80'
                    }`}
                  >
                    {draft.length}/{maxMessageLength}
                  </span>
                )}

                <div className="flex items-center gap-1.5 shrink-0">
                  {canSend && (
                    <button
                      type="button"
                      onClick={() => {
                        setGifPickerOpen(false);
                        setComposerEmojiPickerOpen((v) => !v);
                      }}
                      title="Insert emoji"
                      aria-label="Insert emoji"
                      aria-expanded={composerEmojiPickerOpen}
                      className={`h-7 w-7 rounded-lg border flex items-center justify-center text-sm transition-colors cursor-pointer ${
                        composerEmojiPickerOpen
                          ? 'border-cyan-400 bg-cyan-500/20 text-white'
                          : 'border-cyan-500/30 bg-[#0e1b2d] hover:bg-cyan-950/50 hover:border-cyan-400/50 text-cyan-200 hover:text-white'
                      }`}
                    >
                      😊
                    </button>
                  )}

                  {canSend && (
                    <button
                      type="button"
                      onClick={() => {
                        setComposerEmojiPickerOpen(false);
                        setGifPickerOpen((v) => !v);
                      }}
                      title="Search Klipy GIFs"
                      aria-label="Search Klipy GIFs"
                      aria-expanded={gifPickerOpen}
                      className={`h-7 px-1.5 rounded-lg border flex items-center justify-center text-[10px] font-bold tracking-wider transition-colors cursor-pointer ${
                        gifPickerOpen
                          ? 'border-cyan-400 bg-cyan-500/20 text-white'
                          : 'border-cyan-500/30 bg-[#0e1b2d] hover:bg-cyan-950/50 hover:border-cyan-400/50 text-cyan-200 hover:text-white'
                      }`}
                    >
                      GIF
                    </button>
                  )}

                  {canAttach && (
                    <button
                      type="button"
                      disabled={uploading || pendingAttachments.length >= maxAttachmentsPerMessage}
                      onClick={() => fileInputRef.current?.click()}
                      title={`Upload media to Sovereign Vault (max ${maxAttachmentMb} MB, up to ${maxAttachmentsPerMessage} files)`}
                      className="h-7 w-7 rounded-lg border border-cyan-500/30 bg-[#0e1b2d] hover:bg-cyan-950/50 hover:border-cyan-400/50 disabled:opacity-40 flex items-center justify-center text-xs text-cyan-200 hover:text-white transition-colors cursor-pointer"
                    >
                      {uploading ? (
                        <span className="text-xs animate-spin">⏳</span>
                      ) : (
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
                          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                          <polyline points="17 8 12 3 7 8" />
                          <line x1="12" y1="3" x2="12" y2="15" />
                        </svg>
                      )}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={
                    !canSend || uploading || (!draft.trim() && pendingAttachments.length === 0)
                  }
                  onClick={submit}
                  className="chat-send-btn rounded-xl bg-gradient-to-r from-indigo-600 via-purple-600 to-indigo-500 hover:from-indigo-500 hover:to-purple-500 border border-purple-400/50 glow-purple disabled:opacity-40 px-4 py-1.5 text-xs font-bold text-white transition-all shrink-0 cursor-pointer"
                >
                  Send
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Delete Message Confirmation Modal */}
      {confirmDeleteMsg && (
        <ModalBackdrop
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
          onClose={() => setConfirmDeleteMsg(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-sm font-semibold text-white">
                {isDm && confirmDeleteMsg.author.id !== self?.id
                  ? 'Delete Message for You?'
                  : 'Delete Message?'}
              </h3>
              <p className="mt-1 text-xs text-[#8b95a7]">
                {isDm && confirmDeleteMsg.author.id !== self?.id
                  ? 'Are you sure you want to delete this message for yourself? Other participants in this conversation will still be able to see it.'
                  : isDm
                    ? 'Are you sure you want to permanently delete this message for everyone in this conversation?'
                    : 'Are you sure you want to permanently delete this message?'}
              </p>
            </div>

            <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3 text-xs text-[#e6e9f0]">
              <div className="font-semibold text-white mb-1">
                {confirmDeleteMsg.author.displayName}
              </div>
              <div className="text-[#c2c9d6] line-clamp-4 break-words">
                <MarkdownContent content={confirmDeleteMsg.content} />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteMsg(null)}
                className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-3 py-1.5 text-xs text-[#e6e9f0] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => {
                  onDeleteMessage(confirmDeleteMsg.id);
                  setConfirmDeleteMsg(null);
                }}
                className="rounded-lg bg-rose-600 hover:bg-rose-500 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                Delete Message
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {hoveredReaction &&
        (() => {
          const targetMsg = items.find((m) => m.id === hoveredReaction.messageId);
          const targetReaction = targetMsg?.reactions?.find(
            (r) => r.emoji === hoveredReaction.emoji,
          );
          if (!targetReaction || targetReaction.userIds.length === 0) return null;
          const names = resolveReactionUserNames(
            targetReaction.userIds,
            members,
            self,
            authorByUserId,
          );
          const customId = parseCustomReactionId(targetReaction.emoji);
          const customEmoji = customId ? customEmojisById.get(customId) ?? null : null;
          return (
            <ReactionTooltip
              emoji={targetReaction.emoji}
              customEmoji={customEmoji}
              names={names}
              anchorRect={hoveredReaction.anchorRect}
            />
          );
        })()}
    </section>
  );
}
