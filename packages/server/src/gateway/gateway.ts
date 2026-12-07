import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { WebSocket } from 'ws';
import {
  GATEWAY_VERSION,
  GatewayCloseCode,
  HEARTBEAT_INTERVAL_MS,
  Permissions,
  canMoveVoiceMember,
  canReadChannelMessages,
  canViewChannel,
  channelSupportsBotResponses,
  checkMessageMention,
  clientFrameSchema,
  computeChannelPermissions,
  createMessageContentSchema,
  hasPermission,
  isChannelManager,
  parseCustomReactionId,
  shouldNotifyForMessage,
  tokensToShortcodes,
  type ChannelDTO,
  type ChannelNotificationSetting,
  type ClientFrame,
  type MessageDTO,
  type ServerFrame,
  type ServerOp,
  type ServerPayloads,
  type VoiceMusicStateDTO,
  type VoiceParticipantState,
  type WhiteboardActionInput,
} from '@guildly/shared';
import type { AppContext } from '../context';
import type { PresenceStore } from '../realtime/presence';
import type { GuildService } from '../services/guild';
import { getTrustedTunnelUrl, isOriginAllowed } from '../config';
import type { Audience, BusEvent } from '../realtime/bus';
import { SESSION_COOKIE } from '../http/auth';
import {
  MusicCommandError,
  executeMusicCommand,
  type MusicCommandInput,
} from '../services/voice-music-commands';
import {
  createMessage,
  hideOrDeleteDmMessage,
  setMessagePinned,
  toggleMessageReaction,
  updateMessageContent,
} from '../services/messages';
import { maybeTriggerMentionedBot } from '../ai/bot-runner';
import { toAttachmentWidget } from '../http/routes/uploads';
import { deleteAttachmentsForMessages } from '../services/attachments';
import { unfurlMessageBackground } from '../services/unfurler';
import { resolveMessageShortcodes } from '../services/emojis';
import { TokenBucket } from './rate-limit';

const IDENTIFY_TIMEOUT_MS = 10_000;
const MAX_PAYLOAD_BYTES = 128 * 1024;
const TYPING_THROTTLE_MS = 3_000;

export class Connection {
  readonly id = randomUUID();
  userId: string | null = null;
  sessionId: string | null = null;
  roleIds: string[] = [];
  defaultRoleId: string | undefined = undefined;
  permissions = 0n;
  focusedChannelId: string | null = null;
  voiceChannelId: string | null = null;
  lastHeartbeat = Date.now();
  private seq = 0;
  private identifyTimer: NodeJS.Timeout;
  private lastTyping = new Map<string, number>();

  /** Messages: burst of 5, refilling 1 per second. */
  readonly messageBucket = new TokenBucket(5, 1);
  /** All frames: burst of 120, refilling 40/s (flood protection). */
  readonly frameBucket = new TokenBucket(120, 40);

  constructor(
    readonly socket: WebSocket,
    readonly cookieToken: string | undefined,
    onIdentifyTimeout: () => void,
  ) {
    this.identifyTimer = setTimeout(onIdentifyTimeout, IDENTIFY_TIMEOUT_MS);
  }

  get identified() {
    return this.userId !== null;
  }

  markIdentified(
    userId: string,
    sessionId: string,
    roleIds: string[],
    permissions: bigint,
    defaultRoleId?: string,
  ) {
    clearTimeout(this.identifyTimer);
    this.userId = userId;
    this.sessionId = sessionId;
    this.roleIds = roleIds;
    this.defaultRoleId = defaultRoleId;
    this.permissions = permissions;
  }

  send<K extends ServerOp>(op: K, d: ServerPayloads[K]) {
    if (this.socket.readyState !== this.socket.OPEN) return;
    const frame = { op, d, s: ++this.seq } as ServerFrame;
    this.socket.send(JSON.stringify(frame));
  }

  close(code: number, reason: string) {
    clearTimeout(this.identifyTimer);
    if (this.socket.readyState === this.socket.OPEN || this.socket.readyState === this.socket.CONNECTING) {
      this.socket.close(code, reason);
    }
  }

  shouldRelayTyping(channelId: string) {
    const now = Date.now();
    const last = this.lastTyping.get(channelId) ?? 0;
    if (now - last < TYPING_THROTTLE_MS) return false;
    this.lastTyping.set(channelId, now);
    return true;
  }

  dispose() {
    clearTimeout(this.identifyTimer);
  }
}

function parseRawCookies(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  const map: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx !== -1) {
      try {
        map[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      }
    }
  }
  return map;
}

export class Gateway {
  private connections = new Set<Connection>();
  private heartbeatSweep: NodeJS.Timeout;
  private unsubscribe: () => void;

  constructor(
    private app: FastifyInstance,
    private ctx: AppContext,
  ) {
    this.unsubscribe = ctx.bus.subscribe((event) => void this.dispatch(event));
    this.heartbeatSweep = setInterval(() => this.sweep(), HEARTBEAT_INTERVAL_MS);
    this.heartbeatSweep.unref();
  }

  get size() {
    return this.connections.size;
  }

  register() {
    this.app.get(
      '/gateway',
      {
        websocket: true,
        // Reject cross-site WebSocket hijacking before the upgrade completes.
        preValidation: async (req, reply) => {
          const origin = req.headers.origin;
          const tunnelOrigin = getTrustedTunnelUrl(req.headers, this.ctx.config.proxyToken);
          const allowedOrigins = tunnelOrigin
            ? [...this.ctx.config.allowedOrigins, tunnelOrigin]
            : this.ctx.config.allowedOrigins;
          if (
            origin &&
            !isOriginAllowed(origin, allowedOrigins, { allowPrivateLan: this.ctx.config.allowLanOrigins })
          ) {
            this.app.log.warn({ origin }, 'gateway: rejected origin');
            return reply.code(403).send({ error: 'Forbidden origin' });
          }
        },
      },
      (socket, req) => this.accept(socket, req),
    );
  }

  private accept(socket: WebSocket, req: FastifyRequest) {
    const rawCookies = parseRawCookies(req.headers.cookie);
    const cookieToken = req.cookies?.[SESSION_COOKIE] ?? rawCookies[SESSION_COOKIE];

    const conn = new Connection(socket, cookieToken, () => {
      this.app.log.warn({ ip: req.ip }, 'gateway: identify timed out');
      conn.close(GatewayCloseCode.NOT_AUTHENTICATED, 'Identify timeout');
    });
    this.connections.add(conn);

    conn.send('HELLO', {
      heartbeatInterval: HEARTBEAT_INTERVAL_MS,
      version: GATEWAY_VERSION,
      serverTime: Date.now(),
    });

    socket.on('message', (raw, isBinary) => {
      void this.onFrame(conn, raw as Buffer, isBinary).catch((err) => {
        this.app.log.error({ err }, 'gateway: frame handler failed');
        conn.send('ERROR', { code: 'INTERNAL', message: 'Something went wrong' });
      });
    });

    socket.on('close', () => void this.onClose(conn));
    socket.on('error', (err) => this.app.log.warn({ err }, 'gateway: socket error'));
  }

  private async onFrame(conn: Connection, raw: Buffer, isBinary: boolean) {
    if (isBinary || raw.length > MAX_PAYLOAD_BYTES) {
      return conn.close(GatewayCloseCode.INVALID_PAYLOAD, 'Invalid payload');
    }
    if (!conn.frameBucket.take()) {
      conn.send('ERROR', { code: 'RATE_LIMITED', message: 'Rate limited — please slow down' });
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      return conn.close(GatewayCloseCode.INVALID_PAYLOAD, 'Malformed JSON');
    }
    const parsed = clientFrameSchema.safeParse(json);
    if (!parsed.success) {
      conn.send('ERROR', { code: 'INVALID_FRAME', message: parsed.error.issues[0]?.message ?? 'Invalid frame' });
      return;
    }
    const frame = parsed.data;

    if (frame.op === 'IDENTIFY') return this.onIdentify(conn, frame);
    if (!conn.identified) return conn.close(GatewayCloseCode.NOT_AUTHENTICATED, 'Identify first');

    switch (frame.op) {
      case 'HEARTBEAT':
        conn.lastHeartbeat = Date.now();
        conn.send('HEARTBEAT_ACK', { seq: frame.d.seq, serverTime: Date.now() });
        return;
      case 'MESSAGE_SEND':
        return this.onMessageSend(conn, frame.d);
      case 'MESSAGE_EDIT':
        return this.onMessageEdit(conn, frame.d);
      case 'MESSAGE_DELETE':
        return this.onMessageDelete(conn, frame.d);
      case 'MESSAGE_PIN':
        return this.onMessagePin(conn, frame.d);
      case 'MESSAGE_REACT':
        return this.onMessageReact(conn, frame.d);
      case 'TYPING_START':
        return this.onTyping(conn, frame.d.channelId);
      case 'CHANNEL_SWITCH':
        conn.focusedChannelId = frame.d.channelId;
        return;
      case 'PRESENCE_SET': {
        const userId = conn.userId!;
        await this.ctx.presence.setStatus(userId, frame.d.status);
        if (frame.d.status === 'online') {
          await this.ctx.presence.setConnectionIdle(userId, conn.id, false);
        }
        const statuses = await this.ctx.presence.getStatuses([userId]);
        await this.ctx.bus.publish({
          op: 'PRESENCE_UPDATE',
          d: { userId, status: statuses.get(userId) ?? frame.d.status },
          audience: { type: 'all' },
        });
        return;
      }
      case 'PRESENCE_ACTIVITY': {
        const userId = conn.userId!;
        const prevStatus = (await this.ctx.presence.getStatuses([userId])).get(userId);
        await this.ctx.presence.setConnectionIdle(userId, conn.id, frame.d.idle);
        const nextStatus = (await this.ctx.presence.getStatuses([userId])).get(userId);
        if (nextStatus && nextStatus !== prevStatus) {
          await this.ctx.bus.publish({
            op: 'PRESENCE_UPDATE',
            d: { userId, status: nextStatus },
            audience: { type: 'all' },
          });
        }
        return;
      }
      case 'VOICE_JOIN':
        return this.onVoiceJoin(conn, frame.d);
      case 'VOICE_LEAVE':
        return this.onVoiceLeave(conn);
      case 'VOICE_STATE_SET':
        return this.onVoiceStateSet(conn, frame.d);
      case 'VOICE_SIGNAL':
        return this.onVoiceSignal(conn, frame.d);
      case 'VOICE_MUSIC_COMMAND':
        return this.onVoiceMusicCommand(conn, frame.d);
      case 'VOICE_WHITEBOARD_ACTION':
        return this.onVoiceWhiteboardAction(conn, frame.d);
      case 'VOICE_MODERATION':
        return this.onVoiceModeration(conn, frame.d);
      case 'VOICE_SOUNDBOARD_PLAY':
        return this.onVoiceSoundboardPlay(conn, frame.d);
    }
  }

  private async onIdentify(conn: Connection, frame: Extract<ClientFrame, { op: 'IDENTIFY' }>) {
    if (conn.identified) return conn.close(GatewayCloseCode.ALREADY_AUTHENTICATED, 'Already identified');

    const resolved = await this.ctx.sessions.resolve(frame.d.token ?? conn.cookieToken);
    if (!resolved) return conn.close(GatewayCloseCode.AUTHENTICATION_FAILED, 'Authentication failed');
    const member = await this.ctx.guild.getMemberContext(resolved.user.id);
    if (!member) return conn.close(GatewayCloseCode.AUTHENTICATION_FAILED, 'Not a guild member');

    conn.markIdentified(
      resolved.user.id,
      resolved.sessionId,
      member.roleIds,
      member.permissions,
      member.defaultRoleId,
    );

    const prevStatus = (await this.ctx.presence.getStatuses([resolved.user.id])).get(resolved.user.id);
    const cameOnline = await this.ctx.presence.connect(resolved.user.id, conn.id);
    const snapshot = await this.ctx.guild.buildSnapshot(resolved.user, member);
    conn.send('READY', { ...snapshot, sessionId: conn.id });

    const nextStatus = (await this.ctx.presence.getStatuses([resolved.user.id])).get(resolved.user.id) ?? 'online';
    if (cameOnline || nextStatus !== prevStatus) {
      await this.ctx.bus.publish({
        op: 'PRESENCE_UPDATE',
        d: { userId: resolved.user.id, status: nextStatus },
        audience: { type: 'all' },
      });
    }
  }

  private viewerFor(conn: Connection) {
    return {
      userId: conn.userId ?? undefined,
      roleIds: conn.roleIds,
      defaultRoleId: conn.defaultRoleId,
    };
  }

  private async onMessageSend(
    conn: Connection,
    d: {
      channelId: string;
      content: string;
      replyToId?: string | null;
      attachmentIds?: string[];
      nonce?: string;
    },
  ) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message, nonce: d.nonce });

    if (!conn.messageBucket.take()) return fail('RATE_LIMITED', 'You are sending messages too quickly');

    const limits = await this.ctx.guild.getLimits();
    if (d.attachmentIds && d.attachmentIds.length > limits.maxAttachmentsPerMessage) {
      return fail(
        'INVALID_CONTENT',
        `Too many attachments (maximum ${limits.maxAttachmentsPerMessage} per message)`,
      );
    }

    const hasAttachments = Boolean(d.attachmentIds && d.attachmentIds.length > 0);
    if (hasAttachments && d.content.trim().length > limits.maxMessageLength) {
      return fail(
        'INVALID_CONTENT',
        `Messages are limited to ${limits.maxMessageLength.toLocaleString()} characters`,
      );
    }
    const content = hasAttachments
      ? { success: true as const, data: d.content.trim() }
      : createMessageContentSchema(limits.maxMessageLength).safeParse(d.content);
    if (!content.success) return fail('INVALID_CONTENT', content.error.issues[0]?.message ?? 'Invalid message');

    const channel = await this.ctx.guild.getChannelDTO(d.channelId);
    const viewer = this.viewerFor(conn);
    if (!channel || !canViewChannel(conn.permissions, channel, viewer)) {
      return fail('UNKNOWN_CHANNEL', 'Channel not found');
    }

    const channelPerms = computeChannelPermissions(conn.permissions, channel, viewer);
    if (!hasPermission(channelPerms, Permissions.SEND_MESSAGES)) {
      return fail('MISSING_PERMISSION', 'You cannot send messages in this channel');
    }

    if (hasAttachments && !hasPermission(channelPerms, Permissions.ATTACH_FILES)) {
      return fail('MISSING_PERMISSION', 'You do not have permission to attach files');
    }

    const attachmentWidgets = hasAttachments
      ? (
          await this.ctx.prisma.attachment.findMany({
            where: {
              id: { in: d.attachmentIds! },
              channelId: channel.id,
              uploaderId: conn.userId!,
            },
          })
        ).map(toAttachmentWidget)
      : [];

    if (hasAttachments && attachmentWidgets.length === 0 && !content.data) {
      return fail('INVALID_CONTENT', 'No valid attachments found');
    }

    // 1. Standard message creation (with optional file attachments)
    const rawContent =
      content.data || `📎 Attached ${attachmentWidgets.map((a) => a.filename).join(', ')}`;
    const guildId = content.data ? await this.ctx.guild.ensureGuild() : '';
    const finalContent = content.data
      ? await resolveMessageShortcodes(this.ctx.prisma, guildId, rawContent)
      : rawContent;
    const message = await createMessage(this.ctx.prisma, {
      channelId: channel.id,
      authorId: conn.userId!,
      content: finalContent,
      replyToId: d.replyToId ?? null,
      metadata: attachmentWidgets.length > 0 ? ({ widgets: attachmentWidgets } as never) : undefined,
    });

    await this.unhideDmParticipantsIfNeeded(channel);

    await this.ctx.bus.publish({
      op: 'MESSAGE_CREATE',
      d: { message, nonce: d.nonce },
      audience: this.ctx.guild.channelMessageAudience(channel),
    });

    // Archive message into semantic memory if channel is indexed by any active bot
    this.ctx.semanticMemory.scheduleMessageIndex(message.id);

    // 2. Trigger AI bot response if allowed on this channel type and sender has TRIGGER_AI_BOTS permission
    if (
      channel.allowAiAgents &&
      channelSupportsBotResponses(channel.type) &&
      hasPermission(channelPerms, Permissions.TRIGGER_AI_BOTS)
    ) {
      void maybeTriggerMentionedBot(this.ctx, {
        channel,
        senderUserId: conn.userId!,
        messageId: message.id,
        content: content.data,
        replyToId: message.replyToId,
      }).catch((err) => {
        this.app.log.error({ err }, 'mentioned bot invocation failed');
      });
    }

    // 3. Asynchronously unfurl links and media in background
    if (content.data && content.data.includes('http')) {
      void unfurlMessageBackground(this.ctx.prisma, this.ctx.bus, {
        messageId: message.id,
        content: content.data,
        authorId: conn.userId!,
        audience: this.ctx.guild.channelMessageAudience(channel),
        klipy: this.ctx.klipy,
      }).catch((err) => {
        this.app.log.error({ err, messageId: message.id }, 'background link unfurl failed');
      });
    }
  }

  private async onMessageEdit(conn: Connection, d: { messageId: string; content: string }) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    const limits = await this.ctx.guild.getLimits();
    const content = createMessageContentSchema(limits.maxMessageLength).safeParse(d.content);
    if (!content.success) return fail('INVALID_CONTENT', content.error.issues[0]?.message ?? 'Invalid message');

    const msg = await this.ctx.prisma.message.findUnique({
      where: { id: d.messageId },
      select: { id: true, channelId: true, authorId: true },
    });
    if (!msg) return fail('UNKNOWN_MESSAGE', 'Message not found');
    if (msg.authorId !== conn.userId) return fail('FORBIDDEN', 'You can only edit your own messages');

    const channel = await this.ctx.guild.getChannelDTO(msg.channelId);
    if (!channel || !canReadChannelMessages(conn.permissions, channel, this.viewerFor(conn))) {
      return fail('UNKNOWN_CHANNEL', 'Channel not found');
    }

    const guildId = await this.ctx.guild.ensureGuild();
    const resolvedEditContent = await resolveMessageShortcodes(
      this.ctx.prisma,
      guildId,
      content.data,
    );
    const updated = await updateMessageContent(this.ctx.prisma, msg.id, resolvedEditContent);
    await this.ctx.bus.publish({
      op: 'MESSAGE_UPDATE',
      d: { message: updated },
      audience: this.ctx.guild.channelMessageAudience(channel),
    });

    // Re-index updated message content if channel is indexed
    this.ctx.semanticMemory.scheduleMessageIndex(updated.id);

    // Asynchronously unfurl newly added links in edited message
    if (content.data && content.data.includes('http')) {
      void unfurlMessageBackground(this.ctx.prisma, this.ctx.bus, {
        messageId: updated.id,
        content: content.data,
        authorId: msg.authorId,
        audience: this.ctx.guild.channelMessageAudience(channel),
        klipy: this.ctx.klipy,
      }).catch((err) => {
        this.app.log.error({ err, messageId: updated.id }, 'background link unfurl on edit failed');
      });
    }
  }

  /** Restores a hidden DM or Group DM to any participant's sidebar when a new message arrives. */
  private async unhideDmParticipantsIfNeeded(channel: ChannelDTO) {
    if (channel.type !== 'DM' && channel.type !== 'GROUP_DM') return;
    const hidden = await this.ctx.prisma.channelParticipant.findMany({
      where: { channelId: channel.id, hidden: true },
      select: { userId: true },
    });
    if (hidden.length === 0) return;

    const userIds = hidden.map((p) => p.userId);
    await this.ctx.prisma.channelParticipant.updateMany({
      where: { channelId: channel.id, userId: { in: userIds } },
      data: { hidden: false },
    });
    await this.ctx.bus.publish({
      op: 'CHANNEL_CREATE',
      d: { channel },
      audience: { type: 'users', userIds },
    });
  }

  private async onMessageDelete(conn: Connection, d: { messageId: string }) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    const msg = await this.ctx.prisma.message.findUnique({
      where: { id: d.messageId },
      select: { id: true, channelId: true, authorId: true, metadata: true, hiddenForUserIds: true },
    });
    if (!msg) return fail('UNKNOWN_MESSAGE', 'Message not found');

    const channel = await this.ctx.guild.getChannelDTO(msg.channelId);
    if (!channel || !canReadChannelMessages(conn.permissions, channel, this.viewerFor(conn))) {
      return fail('UNKNOWN_CHANNEL', 'Channel not found');
    }

    if (channel.type === 'DM' || channel.type === 'GROUP_DM') {
      if (msg.authorId !== conn.userId) {
        await hideOrDeleteDmMessage(
          this.ctx.prisma,
          this.ctx.config.uploadDir,
          msg,
          channel.participantIds,
          conn.userId!,
        );
        await this.ctx.bus.publish({
          op: 'MESSAGE_DELETE',
          d: { channelId: channel.id, messageId: msg.id },
          audience: { type: 'user', userId: conn.userId! },
        });
        return;
      }
    } else {
      const channelPerms = computeChannelPermissions(conn.permissions, channel, this.viewerFor(conn));
      const canDeleteAny =
        hasPermission(channelPerms, Permissions.MANAGE_MESSAGES) ||
        isChannelManager(channel, conn.userId, conn.permissions);
      if (msg.authorId !== conn.userId && !canDeleteAny) {
        return fail('MISSING_PERMISSION', 'You cannot delete this message');
      }
    }

    // Permanently remove any attachments attached to this message from disk and database
    await deleteAttachmentsForMessages(this.ctx.prisma, this.ctx.config.uploadDir, [msg]);

    await this.ctx.prisma.message.delete({ where: { id: msg.id } });
    await this.ctx.bus.publish({
      op: 'MESSAGE_DELETE',
      d: { channelId: channel.id, messageId: msg.id },
      audience: this.ctx.guild.channelMessageAudience(channel),
    });
  }

  private async onMessagePin(conn: Connection, d: { messageId: string; pinned: boolean }) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    const msg = await this.ctx.prisma.message.findUnique({
      where: { id: d.messageId },
      select: { id: true, channelId: true },
    });
    if (!msg) return fail('UNKNOWN_MESSAGE', 'Message not found');

    const channel = await this.ctx.guild.getChannelDTO(msg.channelId);
    if (!channel || !canReadChannelMessages(conn.permissions, channel, this.viewerFor(conn))) {
      return fail('UNKNOWN_CHANNEL', 'Channel not found');
    }

    const isDm = channel.type === 'DM' || channel.type === 'GROUP_DM';
    const channelPerms = computeChannelPermissions(conn.permissions, channel, this.viewerFor(conn));
    if (!isDm && !hasPermission(channelPerms, Permissions.MANAGE_MESSAGES)) {
      return fail('MISSING_PERMISSION', 'Manage Messages permission is required to pin messages');
    }

    const updated = await setMessagePinned(this.ctx.prisma, msg.id, d.pinned);
    await this.ctx.bus.publish({
      op: 'MESSAGE_UPDATE',
      d: { message: updated },
      audience: this.ctx.guild.channelMessageAudience(channel),
    });
  }

  private async onMessageReact(conn: Connection, d: { messageId: string; emoji: string }) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    const msg = await this.ctx.prisma.message.findUnique({
      where: { id: d.messageId },
      select: { id: true, channelId: true },
    });
    if (!msg) return fail('UNKNOWN_MESSAGE', 'Message not found');

    const channel = await this.ctx.guild.getChannelDTO(msg.channelId);
    const viewer = this.viewerFor(conn);
    if (!channel || !canReadChannelMessages(conn.permissions, channel, viewer)) {
      return fail('UNKNOWN_CHANNEL', 'Channel not found');
    }
    const channelPerms = computeChannelPermissions(conn.permissions, channel, viewer);
    if (!hasPermission(channelPerms, Permissions.SEND_MESSAGES)) {
      return fail('MISSING_PERMISSION', 'You cannot react in this channel');
    }

    const customEmojiId = parseCustomReactionId(d.emoji);
    if (customEmojiId) {
      const [emojiExists, existingReaction] = await Promise.all([
        this.ctx.prisma.customEmoji.findUnique({
          where: { id: customEmojiId },
          select: { id: true },
        }),
        this.ctx.prisma.messageReaction.findUnique({
          where: {
            messageId_userId_emoji: {
              messageId: msg.id,
              userId: conn.userId!,
              emoji: d.emoji,
            },
          },
          select: { id: true },
        }),
      ]);
      if (!emojiExists && !existingReaction) {
        return fail('UNKNOWN_EMOJI', 'Custom emoji no longer exists');
      }
    }

    const updated = await toggleMessageReaction(this.ctx.prisma, {
      messageId: msg.id,
      userId: conn.userId!,
      emoji: d.emoji,
    });
    await this.ctx.bus.publish({
      op: 'MESSAGE_UPDATE',
      d: { message: updated },
      audience: this.ctx.guild.channelMessageAudience(channel),
    });
  }

  private async onTyping(conn: Connection, channelId: string) {
    if (!conn.shouldRelayTyping(channelId)) return;
    const channel = await this.ctx.guild.getChannelDTO(channelId);
    const viewer = this.viewerFor(conn);
    if (!channel || !canReadChannelMessages(conn.permissions, channel, viewer)) return;
    if (!hasPermission(computeChannelPermissions(conn.permissions, channel, viewer), Permissions.SEND_MESSAGES)) return;
    await this.ctx.bus.publish({
      op: 'TYPING_START',
      d: { channelId, userId: conn.userId!, at: Date.now() },
      audience: this.ctx.guild.channelMessageAudience(channel),
    });
  }

  private async onVoiceJoin(
    conn: Connection,
    d: { channelId: string; muted?: boolean; deafened?: boolean },
  ) {
    const fail = (code: string, message: string) =>
      conn.send('ERROR', { code, message, op: 'VOICE_JOIN', channelId: d.channelId });
    const channel = await this.ctx.guild.getChannelDTO(d.channelId);
    const viewer = this.viewerFor(conn);
    if (!channel || !canViewChannel(conn.permissions, channel, viewer)) {
      return fail('UNKNOWN_CHANNEL', 'Voice channel not found');
    }
    if (channel.type !== 'VOICE_STAGE') {
      return fail('INVALID_CHANNEL', 'Channel is not a voice or stage room');
    }
    const channelPerms = computeChannelPermissions(conn.permissions, channel, viewer);
    if (!hasPermission(channelPerms, Permissions.CONNECT_VOICE)) {
      return fail('MISSING_PERMISSION', 'Missing CONNECT_VOICE permission');
    }

    const previousChannelId = this.ctx.voice.getUserState(conn.userId!)?.channelId;
    const canSpeak = hasPermission(channelPerms, Permissions.SPEAK_VOICE);
    const states = this.ctx.voice.join(conn.userId!, channel.id, {
      muted: !canSpeak ? true : (d.muted ?? false),
      deafened: d.deafened ?? false,
    });
    this.ctx.music.cancelEmptyChannelTimer(channel.id);

    // Track active voice channel on this connection and clear from other connections of this user
    for (const c of this.connections) {
      if (c !== conn && c.userId === conn.userId) {
        c.voiceChannelId = null;
      }
    }
    conn.voiceChannelId = channel.id;

    // If entering a new voice room and the user has an enabled personal entry clip,
    // publish VOICE_ENTRY_SOUND_PLAY before VOICE_STATE_UPDATE so listeners (and the joiner)
    // can replace the default join chime cleanly without double-playing.
    const enteredNewRoom = previousChannelId !== channel.id;
    const joinedState = this.ctx.voice.getUserState(conn.userId!);
    if (
      enteredNewRoom &&
      joinedState &&
      !joinedState.serverMuted &&
      hasPermission(channelPerms, Permissions.USE_SOUNDBOARD)
    ) {
      const entrySound = await this.ctx.prisma.userEntrySound.findUnique({
        where: { userId: conn.userId! },
      });
      if (
        entrySound &&
        entrySound.enabled &&
        this.ctx.soundboard.canPlayEntrySound(conn.userId!, channel.id).allowed
      ) {
        this.ctx.soundboard.recordEntrySoundPlay(
          conn.userId!,
          channel.id,
          entrySound.id,
          entrySound.durationSec,
        );
        await this.ctx.bus.publish({
          op: 'VOICE_ENTRY_SOUND_PLAY',
          d: {
            channelId: channel.id,
            userId: conn.userId!,
            soundId: entrySound.id,
            url: `/api/voice/entry-sound/${conn.userId!}/audio?v=${entrySound.id}`,
            durationSec: entrySound.durationSec,
            triggeredAt: Date.now(),
          },
          audience: this.ctx.guild.channelAudience(channel),
        });
      }
    }

    await this.ctx.bus.publish({
      op: 'VOICE_STATE_UPDATE',
      d: { states },
      audience: { type: 'all' },
    });

    if (previousChannelId && previousChannelId !== channel.id) {
      await this.handleEmptyChannelMusic(previousChannelId, states);
    }
  }

  private async onVoiceLeave(conn: Connection) {
    conn.voiceChannelId = null;
    for (const c of this.connections) {
      if (c.userId === conn.userId) {
        c.voiceChannelId = null;
      }
    }
    const userVoiceState = this.ctx.voice.getUserState(conn.userId!);
    const channelId = userVoiceState?.channelId;
    const { removed, states } = this.ctx.voice.leave(conn.userId!);
    if (!removed) return;
    await this.ctx.bus.publish({
      op: 'VOICE_STATE_UPDATE',
      d: { states },
      audience: { type: 'all' },
    });
    await this.handleEmptyChannelMusic(channelId, states);
  }

  private async onVoiceStateSet(
    conn: Connection,
    d: {
      muted?: boolean;
      deafened?: boolean;
      speaking?: boolean;
      videoEnabled?: boolean;
      screenSharing?: boolean;
    },
  ) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    const current = this.ctx.voice.getUserState(conn.userId!);
    if (!current) return;

    if (d.muted === false && current.serverMuted) {
      return fail('SERVER_MUTED', 'You are server-muted by a stage host');
    }
    const channel = await this.ctx.guild.getChannelDTO(current.channelId);
    const channelPerms = channel
      ? computeChannelPermissions(conn.permissions, channel, this.viewerFor(conn))
      : conn.permissions;
    if (d.muted === false && !hasPermission(channelPerms, Permissions.SPEAK_VOICE)) {
      return fail('MISSING_PERMISSION', 'Missing SPEAK_VOICE permission');
    }
    if (
      (d.videoEnabled === true || d.screenSharing === true) &&
      !hasPermission(channelPerms, Permissions.STREAM_VIDEO)
    ) {
      return fail('MISSING_PERMISSION', 'Missing STREAM_VIDEO permission');
    }

    const addingStreams =
      (d.videoEnabled === true && !current.videoEnabled ? 1 : 0) +
      (d.screenSharing === true && !current.screenSharing ? 1 : 0);
    if (addingStreams > 0) {
      const limits = await this.ctx.guild.getLimits();
      const activeStreams = this.ctx.voice.countActiveStreamsInChannel(current.channelId);
      if (activeStreams + addingStreams > limits.maxConcurrentStreamsPerRoom) {
        return fail(
          'STREAM_LIMIT_REACHED',
          `This voice room has reached the limit of ${limits.maxConcurrentStreamsPerRoom} concurrent video/screen streams.`,
        );
      }
    }

    const states = this.ctx.voice.updateState(conn.userId!, d);
    if (!states) return;

    await this.ctx.bus.publish({
      op: 'VOICE_STATE_UPDATE',
      d: { states },
      audience: { type: 'all' },
    });
  }

  private async onVoiceSignal(
    conn: Connection,
    d: {
      targetUserId: string;
      signalType: 'offer' | 'answer' | 'ice-candidate' | 'watch-prefs';
      payload: Record<string, unknown>;
    },
  ) {
    const senderState = this.ctx.voice.getUserState(conn.userId!);
    const targetState = this.ctx.voice.getUserState(d.targetUserId);
    if (!senderState || !targetState || senderState.channelId !== targetState.channelId) {
      return;
    }

    await this.ctx.bus.publish({
      op: 'VOICE_SIGNAL_RELAY',
      d: {
        fromUserId: conn.userId!,
        channelId: senderState.channelId,
        signalType: d.signalType,
        payload: d.payload,
      },
      audience: { type: 'user', userId: d.targetUserId },
    });
  }

  private async publishMusicState(channelId: string, state: VoiceMusicStateDTO) {
    const channel = await this.ctx.guild.getChannelDTO(channelId).catch(() => null);
    const audience: Audience = channel
      ? this.ctx.guild.channelAudience(channel)
      : { type: 'all' };
    await this.ctx.bus.publish({
      op: 'VOICE_MUSIC_UPDATE',
      d: { channelId, state },
      audience,
    });
  }

  private async handleEmptyChannelMusic(
    channelId: string | null | undefined,
    states: VoiceParticipantState[],
  ) {
    if (!channelId || states.some((s) => s.channelId === channelId)) {
      return;
    }
    const emptyState = this.ctx.music.handleEmptyChannel(channelId);
    if (emptyState) {
      await this.publishMusicState(channelId, emptyState);
    }
    this.ctx.music.scheduleEmptyChannelClear(
      channelId,
      async (clearedState) => {
        await this.publishMusicState(channelId, clearedState);
      },
      () => !this.ctx.voice.getAllStates().some((s) => s.channelId === channelId),
    );
  }

  private async onVoiceMusicCommand(
    conn: Connection,
    d: { channelId: string } & MusicCommandInput,
  ) {
    try {
      await executeMusicCommand(this.ctx, {
        userId: conn.userId!,
        roleIds: conn.roleIds,
        defaultRoleId: conn.defaultRoleId,
        permissions: conn.permissions,
        channelId: d.channelId,
        command: d,
        requireVoiceMembership: true,
      });
    } catch (err) {
      if (err instanceof MusicCommandError) {
        conn.send('ERROR', { code: err.code, message: err.message });
        return;
      }
      throw err;
    }
  }

  private async onVoiceWhiteboardAction(
    conn: Connection,
    d: {
      channelId: string;
      action: WhiteboardActionInput;
    },
  ) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    const channel = await this.ctx.guild.getChannelDTO(d.channelId);
    if (!channel || !canViewChannel(conn.permissions, channel, this.viewerFor(conn))) {
      return fail('UNKNOWN_CHANNEL', 'Voice channel not found');
    }
    if (channel.type !== 'VOICE_STAGE') {
      return fail('INVALID_CHANNEL', 'Whiteboard is only supported in Voice & Stage channels');
    }

    const userVoice = this.ctx.voice.getUserState(conn.userId!);
    if (!userVoice || userVoice.channelId !== d.channelId) {
      return fail(
        'NOT_IN_CHANNEL',
        'You must be connected to this voice channel to use the whiteboard',
      );
    }

    const member = await this.ctx.guild.getMemberDTO(conn.userId!);
    const userName = member?.nickname ?? member?.user.displayName ?? 'Member';

    const state = this.ctx.whiteboard.applyAction(d.channelId, d.action, {
      id: conn.userId!,
      name: userName,
    });

    await this.ctx.bus.publish({
      op: 'VOICE_WHITEBOARD_UPDATE',
      d: { channelId: d.channelId, state },
      audience: this.ctx.guild.channelMessageAudience(channel),
    });
  }

  private async onVoiceModeration(
    conn: Connection,
    d: {
      channelId: string;
      targetUserId: string;
      action: 'server_mute' | 'server_unmute' | 'disconnect' | 'move';
      targetChannelId?: string;
    },
  ) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    const channel = await this.ctx.guild.getChannelDTO(d.channelId);
    if (!channel || channel.type !== 'VOICE_STAGE') {
      return fail('INVALID_CHANNEL', 'Voice moderation is only available for Voice & Stage channels');
    }

    if (d.action === 'move') {
      if (!d.targetChannelId || d.targetChannelId === d.channelId) {
        return fail('INVALID_CHANNEL', 'A different destination voice channel is required');
      }
      const targetChannel = await this.ctx.guild.getChannelDTO(d.targetChannelId);
      if (!targetChannel || targetChannel.type !== 'VOICE_STAGE') {
        return fail('INVALID_CHANNEL', 'Destination channel is not a Voice & Stage channel');
      }

      const actorViewer = this.viewerFor(conn);
      if (
        !canViewChannel(conn.permissions, channel, actorViewer) ||
        !canViewChannel(conn.permissions, targetChannel, actorViewer) ||
        !canMoveVoiceMember(channel, targetChannel, conn.userId, conn.permissions)
      ) {
        return fail('MISSING_PERMISSION', 'You do not have permission to move members between these voice channels');
      }

      const targetVoiceState = this.ctx.voice.getUserState(d.targetUserId);
      if (!targetVoiceState || targetVoiceState.channelId !== d.channelId) {
        return fail('TARGET_NOT_CONNECTED', 'Target user is not connected to this voice stage');
      }

      const targetCtx = await this.ctx.guild.getMemberContext(d.targetUserId);
      if (!targetCtx) {
        return fail('UNKNOWN_MEMBER', 'Target member not found');
      }
      const targetViewer = {
        userId: targetCtx.userId,
        roleIds: targetCtx.roleIds,
        defaultRoleId: targetCtx.defaultRoleId,
      };
      if (!canViewChannel(targetCtx.permissions, targetChannel, targetViewer)) {
        return fail(
          'TARGET_NO_ACCESS',
          'Target member cannot view the destination voice channel',
        );
      }

      const targetChannelPerms = computeChannelPermissions(
        targetCtx.permissions,
        targetChannel,
        targetViewer,
      );
      const canTargetSpeak = hasPermission(targetChannelPerms, Permissions.SPEAK_VOICE);
      const states = this.ctx.voice.move(d.targetUserId, targetChannel.id, {
        forceMuted: !canTargetSpeak,
      });
      if (!states) return;

      for (const c of this.connections) {
        if (c.userId === d.targetUserId && c.voiceChannelId === d.channelId) {
          c.voiceChannelId = targetChannel.id;
        }
      }
      this.ctx.music.cancelEmptyChannelTimer(targetChannel.id);

      await this.ctx.bus.publish({
        op: 'VOICE_FORCE_MOVE',
        d: {
          fromChannelId: d.channelId,
          toChannelId: targetChannel.id,
          movedByUserId: conn.userId!,
          reason: 'Moved to another voice channel by a moderator',
        },
        audience: { type: 'user', userId: d.targetUserId },
      });

      await this.ctx.bus.publish({
        op: 'VOICE_STATE_UPDATE',
        d: { states },
        audience: { type: 'all' },
      });

      await this.handleEmptyChannelMusic(d.channelId, states);
      return;
    }

    const isHost = isChannelManager(channel, conn.userId, conn.permissions);
    if (!isHost) {
      return fail('MISSING_PERMISSION', 'You are not a host or manager of this voice stage');
    }

    const targetVoiceState = this.ctx.voice.getUserState(d.targetUserId);
    if (!targetVoiceState || targetVoiceState.channelId !== d.channelId) {
      return fail('TARGET_NOT_CONNECTED', 'Target user is not connected to this voice stage');
    }

    if (d.action === 'server_mute' || d.action === 'server_unmute') {
      const isMute = d.action === 'server_mute';
      const states = this.ctx.voice.serverMute(d.targetUserId, isMute);
      if (!states) return;
      await this.ctx.bus.publish({
        op: 'VOICE_STATE_UPDATE',
        d: { states },
        audience: { type: 'all' },
      });
      return;
    }

    if (d.action === 'disconnect') {
      const { removed, states } = this.ctx.voice.leave(d.targetUserId);
      if (!removed) return;
      await this.ctx.bus.publish({
        op: 'VOICE_STATE_UPDATE',
        d: { states },
        audience: { type: 'all' },
      });

      // Relay disconnect event directly to target user's active client connections
      await this.ctx.bus.publish({
        op: 'VOICE_FORCE_DISCONNECT',
        d: { channelId: d.channelId, reason: 'Disconnected by a stage host' },
        audience: { type: 'user', userId: d.targetUserId },
      });

      // If channel is now empty, handle music stop
      await this.handleEmptyChannelMusic(d.channelId, states);
      return;
    }
  }

  private async onVoiceSoundboardPlay(
    conn: Connection,
    d: {
      channelId: string;
      soundId: string;
    },
  ) {
    const fail = (code: string, message: string) => conn.send('ERROR', { code, message });
    if (!conn.userId) return fail('NOT_AUTHENTICATED', 'Not authenticated');

    const channel = await this.ctx.guild.getChannelDTO(d.channelId);
    if (!channel || channel.type !== 'VOICE_STAGE') {
      return fail('INVALID_CHANNEL', 'Soundboard is only available in Voice & Stage channels');
    }

    if (!canViewChannel(conn.permissions, channel, this.viewerFor(conn))) {
      return fail('FORBIDDEN', 'Access denied to this voice channel');
    }

    // Must be connected to this voice channel
    const userVoice = this.ctx.voice.getUserState(conn.userId);
    if (!userVoice || userVoice.channelId !== d.channelId) {
      return fail('NOT_IN_CHANNEL', 'You must be connected to this voice lounge to play sounds');
    }

    // Server-muted users cannot trigger soundboard
    if (userVoice.serverMuted) {
      return fail('SERVER_MUTED', 'You cannot use the soundboard while server-muted');
    }

    // Check USE_SOUNDBOARD permission
    const channelPerms = computeChannelPermissions(conn.permissions, channel, this.viewerFor(conn));
    if (!hasPermission(channelPerms, Permissions.USE_SOUNDBOARD)) {
      return fail('MISSING_PERMISSION', 'You do not have permission to use the soundboard');
    }

    const sound = await this.ctx.prisma.soundboardSound.findUnique({
      where: { id: d.soundId },
    });
    if (!sound) {
      return fail('NOT_FOUND', 'Sound effect not found');
    }

    // Check rate limit & room concurrency cap
    const check = this.ctx.soundboard.canPlaySound(conn.userId, d.channelId);
    if (!check.allowed) {
      return fail('RATE_LIMITED', check.reason ?? 'Soundboard rate limit exceeded');
    }

    // Record the play
    this.ctx.soundboard.recordSoundPlay(conn.userId, d.channelId, sound.id, sound.durationSec);

    // Broadcast trigger to all connected clients in this voice channel
    await this.ctx.bus.publish({
      op: 'VOICE_SOUNDBOARD_TRIGGER',
      d: {
        channelId: d.channelId,
        userId: conn.userId,
        soundId: sound.id,
        name: sound.name,
        url: `/api/soundboard/${sound.id}/audio`,
        durationSec: sound.durationSec,
        triggeredAt: Date.now(),
      },
      audience: this.ctx.guild.channelAudience(channel),
    });
  }

  private async onClose(conn: Connection) {
    conn.dispose();
    this.connections.delete(conn);
    if (!conn.userId) return;

    // Immediately evict active voice participant when their socket disconnects,
    // regardless of whether the user has other sessions or tabs still connected.
    const activeVoiceChannel = conn.voiceChannelId;
    if (activeVoiceChannel) {
      conn.voiceChannelId = null;
      const { removed, states } = this.ctx.voice.leave(conn.userId);
      if (removed) {
        await this.ctx.bus.publish({
          op: 'VOICE_STATE_UPDATE',
          d: { states },
          audience: { type: 'all' },
        });
        await this.handleEmptyChannelMusic(activeVoiceChannel, states);
      }
    }

    const prevStatus = (await this.ctx.presence.getStatuses([conn.userId])).get(conn.userId);
    const wentOffline = await this.ctx.presence.disconnect(conn.userId, conn.id);
    if (wentOffline) {
      // Fallback cleanup in case voice state lingered without active conn tracking
      const userVoiceState = this.ctx.voice.getUserState(conn.userId);
      if (userVoiceState) {
        const channelId = userVoiceState.channelId;
        const { removed, states } = this.ctx.voice.leave(conn.userId);
        if (removed) {
          await this.ctx.bus.publish({
            op: 'VOICE_STATE_UPDATE',
            d: { states },
            audience: { type: 'all' },
          });
          await this.handleEmptyChannelMusic(channelId, states);
        }
      }
      await this.ctx.bus.publish({
        op: 'PRESENCE_UPDATE',
        d: { userId: conn.userId, status: 'offline' },
        audience: { type: 'all' },
      });
    } else {
      const nextStatus = (await this.ctx.presence.getStatuses([conn.userId])).get(conn.userId);
      if (nextStatus && nextStatus !== prevStatus) {
        await this.ctx.bus.publish({
          op: 'PRESENCE_UPDATE',
          d: { userId: conn.userId, status: nextStatus },
          audience: { type: 'all' },
        });
      }
    }
  }

  private canReceive(conn: Connection, audience: Audience) {
    switch (audience.type) {
      case 'all':
        return true;
      case 'user':
        return conn.userId === audience.userId;
      case 'users':
        return conn.userId !== null && audience.userIds.includes(conn.userId);
      case 'channel': {
        const target = {
          type: audience.channelType,
          isPrivate: audience.isPrivate,
          participantIds: audience.participantIds,
          managerUserIds: audience.managerUserIds,
          permissionOverwrites: audience.permissionOverwrites,
        };
        return audience.requireVoiceConnect
          ? canReadChannelMessages(conn.permissions, target, this.viewerFor(conn))
          : canViewChannel(conn.permissions, target, this.viewerFor(conn));
      }
    }
  }

  private async refreshConnectionsForUser(userId?: string) {
    const targetIds = new Set<string>();
    for (const conn of this.connections) {
      if (!conn.identified || !conn.userId) continue;
      if (userId && conn.userId !== userId) continue;
      targetIds.add(conn.userId);
    }
    if (targetIds.size === 0) return;

    const entries = await Promise.all(
      Array.from(targetIds).map(async (uid) => [uid, await this.ctx.guild.getMemberContext(uid)] as const),
    );
    const contexts = new Map(entries);

    for (const conn of this.connections) {
      if (!conn.identified || !conn.userId) continue;
      const member = contexts.get(conn.userId);
      if (member) {
        conn.roleIds = member.roleIds;
        conn.defaultRoleId = member.defaultRoleId;
        conn.permissions = member.permissions;
      }
    }
  }

  private async dispatch(event: BusEvent) {
    // Keep live socket roleIds & effective permissions in sync before filtering.
    if (event.op === 'MEMBER_REMOVE') {
      for (const conn of this.connections) {
        if (conn.userId === event.d.userId) {
          conn.close(GatewayCloseCode.AUTHENTICATION_FAILED, 'Removed from guild');
        }
      }
    } else if (event.op === 'GUILD_RESET') {
      for (const conn of Array.from(this.connections)) {
        if (conn.identified) {
          conn.send('GUILD_RESET', event.d);
        }
        conn.close(GatewayCloseCode.AUTHENTICATION_FAILED, event.d.reason ?? 'Guild has been disbanded');
      }
      return;
    } else if (event.op === 'MEMBER_UPDATE') {
      await this.refreshConnectionsForUser(event.d.member.userId);
    } else if (event.op === 'ROLE_UPSERT' || event.op === 'ROLE_DELETE') {
      await this.refreshConnectionsForUser();
    } else if (event.op === 'MESSAGE_CREATE') {
      void this.dispatchPushForMessage(event.d.message);
    }

    for (const conn of this.connections) {
      if (conn.identified && this.canReceive(conn, event.audience)) {
        conn.send(event.op, event.d as never);
      }
    }
  }

  private async dispatchPushForMessage(message: MessageDTO) {
    try {
      if (!(await this.ctx.pushNotifications.acquireMessageDispatchLock(message.id))) {
        return;
      }

      const channel = await this.ctx.guild.getChannelDTO(message.channelId);
      if (!channel) return;

      const connectedUserIds = new Set<string>();
      for (const conn of this.connections) {
        if (conn.identified && conn.userId) {
          connectedUserIds.add(conn.userId);
        }
      }

      const targetUserIds = await resolveMessagePushTargetUserIds({
        prisma: this.ctx.prisma,
        guild: this.ctx.guild,
        presence: this.ctx.presence,
        channel,
        message,
        connectedUserIds,
      });
      if (targetUserIds.length === 0) return;

      const title =
        channel.type === 'DM'
          ? `@${message.author.displayName}`
          : channel.type === 'GROUP_DM'
            ? `${channel.name} · @${message.author.displayName}`
            : `#${channel.name} · @${message.author.displayName}`;
      const body = tokensToShortcodes(message.content).slice(0, 140);
      const targetUrl = `/?channelId=${encodeURIComponent(channel.id)}&messageId=${encodeURIComponent(message.id)}`;
      await this.ctx.pushNotifications.sendToUsers(targetUserIds, {
        title,
        body,
        icon: message.author.avatarUrl ?? '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        data: { url: targetUrl, channelId: channel.id, messageId: message.id },
        tag: `msg-${channel.id}`,
      });
    } catch (err) {
      this.app.log.warn({ err }, 'Failed to dispatch push notification for message');
    }
  }

  private sweep() {
    const deadline = Date.now() - HEARTBEAT_INTERVAL_MS * 2;
    for (const conn of this.connections) {
      if (conn.identified && conn.lastHeartbeat < deadline) {
        conn.close(GatewayCloseCode.SESSION_TIMEOUT, 'Heartbeat timeout');
      }
    }
  }

  terminateAll(code = GatewayCloseCode.AUTHENTICATION_FAILED, reason = 'Guild has been disbanded') {
    for (const conn of Array.from(this.connections)) {
      conn.close(code, reason);
    }
  }

  async close() {
    clearInterval(this.heartbeatSweep);
    this.ctx.music?.cancelAllEmptyChannelTimers();
    this.unsubscribe();
    for (const conn of this.connections) conn.close(1001, 'Server shutting down');
  }
}

/**
 * Resolves offline, authorized Web Push recipient user IDs for a newly created message.
 * Global guild mute overrides per-channel overrides; otherwise channel settings are
 * evaluated before falling back to channel-type defaults.
 */
export async function resolveMessagePushTargetUserIds(params: {
  prisma: Pick<PrismaClient, 'channelNotificationSetting' | 'guildMember'>;
  guild: Pick<GuildService, 'ensureGuild' | 'getMemberContext'>;
  presence: Pick<PresenceStore, 'getStatuses'> & Partial<Pick<PresenceStore, 'getPreferredStatuses'>>;
  channel: ChannelDTO;
  message: MessageDTO;
  connectedUserIds: ReadonlySet<string>;
  nowMs?: number;
}): Promise<string[]> {
  const { prisma, guild, presence, channel, message, connectedUserIds } = params;
  const nowMs = params.nowMs ?? Date.now();
  const isDm = channel.type === 'DM' || channel.type === 'GROUP_DM';
  const guildId = await guild.ensureGuild();

  const settingRows = await prisma.channelNotificationSetting.findMany({
    where: { channelId: channel.id, userId: { not: message.author.id } },
    select: { userId: true, channelId: true, level: true, mutedUntil: true },
  });

  const settingsByUserId = new Map<string, ChannelNotificationSetting>();
  const allOverrideUserIds: string[] = [];
  for (const row of settingRows) {
    const dto: ChannelNotificationSetting = {
      userId: row.userId,
      channelId: row.channelId,
      level: row.level,
      mutedUntil: row.mutedUntil ? row.mutedUntil.toISOString() : null,
    };
    settingsByUserId.set(row.userId, dto);
    if (row.level === 'ALL' && !(row.mutedUntil && row.mutedUntil.getTime() > nowMs)) {
      allOverrideUserIds.push(row.userId);
    }
  }

  const hasAtSign = message.content.includes('@');
  if (!isDm && allOverrideUserIds.length === 0 && !hasAtSign) {
    return [];
  }

  let userIdFilter: { in: string[] } | { not: string };
  if (isDm) {
    const dmParticipantIds = channel.participantIds.filter((id) => id !== message.author.id);
    if (dmParticipantIds.length === 0) return [];
    userIdFilter = { in: dmParticipantIds };
  } else if (hasAtSign) {
    userIdFilter = { not: message.author.id };
  } else {
    userIdFilter = { in: allOverrideUserIds };
  }

  const members = await prisma.guildMember.findMany({
    where: {
      guildId,
      userId: userIdFilter,
      notificationsMuted: false,
      user: { isBot: false },
    },
    select: {
      userId: true,
      nickname: true,
      notificationsMuted: true,
      user: { select: { username: true, displayName: true } },
    },
  });

  const preferredStatuses =
    members.length > 0 && presence.getPreferredStatuses
      ? await presence.getPreferredStatuses(members.map((m) => m.userId))
      : new Map<string, 'online' | 'idle' | 'dnd'>();

  const candidateUserIds = members
    .filter((m) => {
      const isMentioned = hasAtSign
        ? checkMessageMention(
            message.content,
            { id: m.userId, username: m.user.username, displayName: m.user.displayName },
            m.nickname,
          ).isMentioned
        : false;
      return shouldNotifyForMessage({
        setting: settingsByUserId.get(m.userId) ?? null,
        guildMuted: m.notificationsMuted,
        dnd: preferredStatuses.get(m.userId) === 'dnd',
        channelType: channel.type,
        isMentioned,
        nowMs,
      }).notify;
    })
    .map((m) => m.userId);

  if (candidateUserIds.length === 0) return [];

  // Filter out users who currently have the app open and restrict strictly by channel visibility.
  const uniqueCandidates = Array.from(new Set(candidateUserIds));
  const presenceStatuses = await presence.getStatuses(uniqueCandidates);
  const offlineCandidates = uniqueCandidates.filter(
    (userId) => !connectedUserIds.has(userId) && (presenceStatuses.get(userId) ?? 'offline') === 'offline',
  );
  if (offlineCandidates.length === 0) return [];

  const allowedChecks = await Promise.all(
    offlineCandidates.map(async (userId) => {
      const member = await guild.getMemberContext(userId);
      if (!member) return null;
      const visible = canReadChannelMessages(member.permissions, channel, {
        userId,
        roleIds: member.roleIds,
        defaultRoleId: member.defaultRoleId,
      });
      return visible ? userId : null;
    }),
  );
  return allowedChecks.filter((id): id is string => id !== null);
}
