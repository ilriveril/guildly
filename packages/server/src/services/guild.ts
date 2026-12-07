import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Prisma, PrismaClient, User } from '@prisma/client';
import {
  ALL_PERMISSIONS,
  CHANNEL_OVERWRITE_PERMISSIONS,
  DEFAULT_AI_AGENT_PERMISSIONS,
  DEFAULT_INITIATE_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  DEFAULT_MODERATOR_PERMISSIONS,
  canReadChannelMessages,
  canViewChannel,
  computePermissions,
  parsePermissions,
  resolveGuildLimits,
  serializePermissions,
  type BotSummaryDTO,
  type ChannelDTO,
  type ChannelPermissionOverwriteInput,
  type GuildLimitsDTO,
  type GuildSnapshot,
  type MemberDTO,
} from '@guildly/shared';
import type { AppConfig } from '../config';
import type { Audience } from '../realtime/bus';
import type { PresenceStore } from '../realtime/presence';
import type { VoiceRoomManager } from '../realtime/voice';
import type { VoiceMusicManager } from '../realtime/music';
import type { VoiceSoundboardManager } from '../realtime/soundboard';
import type { VoiceWhiteboardManager } from '../realtime/whiteboard';
import {
  toBotSummaryDTO,
  toCategoryDTO,
  toChannelDTO,
  toChannelNotificationSettingDTO,
  toMemberDTO,
  toRoleDTO,
  toSelfUser,
  toUserCategoryPreferenceDTO,
  toUserChannelPreferenceDTO,
} from './serializers';
import { getUserNotificationSoundState } from './notification-sounds';
import { toUserEntrySoundDTO } from './entry-sounds';
import { listGuildCustomEmojis } from './emojis';

export const BUILTIN_ROLES = {
  ADMIN: 'Admin',
  MODERATOR: 'Moderator',
  MEMBER: 'Member',
  INITIATE: 'Initiate',
  AI_AGENT: 'AI Agent',
} as const;

type Tx = Prisma.TransactionClient | PrismaClient;

export interface MemberContext {
  userId: string;
  memberId: string;
  roleIds: string[];
  defaultRoleId?: string;
  permissions: bigint;
}

export const CHANNEL_ACCESS_INCLUDE = {
  participants: { select: { userId: true, hidden: true, clearedAt: true } },
  managers: { select: { userId: true } },
  permissionOverwrites: {
    select: { targetType: true, targetId: true, allow: true, deny: true },
  },
} as const;

export interface SanitizedChannelOverwrite {
  targetType: 'ROLE' | 'MEMBER';
  targetId: string;
  allow: bigint;
  deny: bigint;
}

/**
 * Deduplicates, masks to channel-overwritable permission bits, strips no-ops,
 * and filters out targets that do not belong to `guildId`.
 */
export async function resolveValidChannelOverwrites(
  tx: Tx,
  guildId: string,
  inputs: readonly ChannelPermissionOverwriteInput[],
): Promise<SanitizedChannelOverwrite[]> {
  if (inputs.length === 0) return [];

  const deduped = new Map<string, SanitizedChannelOverwrite>();
  for (const raw of inputs) {
    const deny = parsePermissions(raw.deny) & CHANNEL_OVERWRITE_PERMISSIONS;
    const allow = parsePermissions(raw.allow) & CHANNEL_OVERWRITE_PERMISSIONS & ~deny;
    const key = `${raw.targetType}:${raw.targetId}`;
    if (allow === 0n && deny === 0n) {
      deduped.delete(key);
      continue;
    }
    deduped.set(key, {
      targetType: raw.targetType,
      targetId: raw.targetId,
      allow,
      deny,
    });
  }

  const candidates = Array.from(deduped.values());
  if (candidates.length === 0) return [];

  const roleIds = candidates
    .filter((c) => c.targetType === 'ROLE')
    .map((c) => c.targetId);
  const memberUserIds = candidates
    .filter((c) => c.targetType === 'MEMBER')
    .map((c) => c.targetId);

  const [validRoles, validMembers] = await Promise.all([
    roleIds.length > 0
      ? tx.role.findMany({
          where: { guildId, id: { in: roleIds } },
          select: { id: true },
        })
      : Promise.resolve([]),
    memberUserIds.length > 0
      ? tx.guildMember.findMany({
          where: { guildId, userId: { in: memberUserIds }, user: { isBot: false } },
          select: { userId: true },
        })
      : Promise.resolve([]),
  ]);

  const validRoleSet = new Set(validRoles.map((r) => r.id));
  const validMemberSet = new Set(validMembers.map((m) => m.userId));

  return candidates.filter((c) =>
    c.targetType === 'ROLE' ? validRoleSet.has(c.targetId) : validMemberSet.has(c.targetId),
  );
}

/**
 * Owns the single sovereign guild of this instance: bootstrap, membership,
 * permission resolution and snapshot assembly.
 */
export class GuildService {
  private cachedGuildId: string | null = null;
  private cachedLimits: GuildLimitsDTO | null = null;

  constructor(
    private prisma: PrismaClient,
    private config: AppConfig,
    private presence: PresenceStore,
    private voice?: VoiceRoomManager,
    private music?: VoiceMusicManager,
    private whiteboard?: VoiceWhiteboardManager,
    private soundboard?: VoiceSoundboardManager,
  ) {}

  private get limitsFilePath(): string {
    return path.join(this.config.uploadDir, 'guild-limits.json');
  }

  /** Returns active guild limits, backed by guild-limits.json merged over .env defaults. */
  async getLimits(): Promise<GuildLimitsDTO> {
    if (this.cachedLimits) return { ...this.cachedLimits };
    try {
      const raw = await readFile(this.limitsFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<GuildLimitsDTO>;
      this.cachedLimits = resolveGuildLimits(parsed, this.config.defaultLimits);
    } catch {
      this.cachedLimits = { ...this.config.defaultLimits };
    }
    return { ...this.cachedLimits };
  }

  /** Updates and persists guild limits to disk in uploadDir/guild-limits.json. */
  async updateLimits(patch: Partial<GuildLimitsDTO>): Promise<GuildLimitsDTO> {
    const current = await this.getLimits();
    const next = resolveGuildLimits(patch, current);
    await mkdir(this.config.uploadDir, { recursive: true });
    await writeFile(this.limitsFilePath, JSON.stringify(next, null, 2), 'utf8');
    this.cachedLimits = next;
    return { ...next };
  }

  /** Clears all volatile in-memory real-time room and presence states (on reset/restore). */
  async resetRealtimeState(): Promise<void> {
    this.voice?.clear();
    this.music?.clear();
    this.whiteboard?.clear();
    this.soundboard?.clear();
    await this.presence.reset().catch(() => undefined);
  }

  /** Clears cached guild ID and cached limits so subsequent operations re-resolve. */
  clearCache(): void {
    this.cachedGuildId = null;
    this.cachedLimits = null;
  }

  /** Idempotently create the guild, built-in roles, starter channels and default AI bot. */
  async ensureGuild(): Promise<string> {
    if (this.cachedGuildId) return this.cachedGuildId;

    const existing = await this.prisma.guild.findFirst({ orderBy: { createdAt: 'asc' } });
    if (existing) {
      await this.ensureBuiltinRoles(existing.id);
      await this.ensureCategoriesAndChannels(existing.id);
      await this.ensureDefaultBot(existing.id);
      await this.ensureDefaultCanvasChannel(existing.id);
      await this.ensureDefaultVoiceChannel(existing.id);
      this.cachedGuildId = existing.id;
      return existing.id;
    }

    const guild = await this.prisma.$transaction(async (tx) => {
      const g = await tx.guild.create({
        data: { name: this.config.guildName, description: 'A sovereign Guildly instance.' },
      });

      await tx.role.createMany({
        data: [
          { guildId: g.id, name: BUILTIN_ROLES.ADMIN, color: '#f43f5e', position: 100, permissions: ALL_PERMISSIONS },
          { guildId: g.id, name: BUILTIN_ROLES.AI_AGENT, color: '#a855f7', position: 50, permissions: DEFAULT_AI_AGENT_PERMISSIONS },
          { guildId: g.id, name: BUILTIN_ROLES.MODERATOR, color: '#f59e0b', position: 20, permissions: DEFAULT_MODERATOR_PERMISSIONS },
          { guildId: g.id, name: BUILTIN_ROLES.MEMBER, color: '#10b981', position: 10, permissions: DEFAULT_MEMBER_PERMISSIONS },
          { guildId: g.id, name: BUILTIN_ROLES.INITIATE, color: '#94a3b8', position: 0, permissions: DEFAULT_INITIATE_PERMISSIONS, isDefault: true },
        ],
      });

      const text = await tx.category.create({ data: { guildId: g.id, name: 'Text Channels', position: 0 } });
      const lab = await tx.category.create({ data: { guildId: g.id, name: 'AI Lab', position: 1 } });

      await tx.channel.createMany({
        data: [
          { guildId: g.id, categoryId: text.id, name: 'general', topic: 'Say hello 👋 — mention @guildly-ai or press Ctrl+K for quick actions', position: 0 },
          { guildId: g.id, categoryId: text.id, name: 'announcements', type: 'ANNOUNCEMENT', topic: 'Instance news', position: 1 },
          { guildId: g.id, categoryId: lab.id, name: 'ai-sandbox', type: 'TEXT', topic: 'Chat directly with your default AI bot or mention @guildly-ai', botRequireMention: false, position: 0 },
        ],
      });

      return g;
    });

    await this.ensureDefaultBot(guild.id);
    await this.ensureDefaultCanvasChannel(guild.id);
    await this.ensureDefaultVoiceChannel(guild.id);
    await this.ensureCategoriesAndChannels(guild.id);
    this.cachedGuildId = guild.id;
    return guild.id;
  }

  /**
   * Reconciles built-in and starter roles on existing guilds so all 5 roles
   * (Admin / AI Agent / Moderator / Member / default Initiate) exist with their
   * required permissions, positions, and member/bot assignments.
   */
  async ensureBuiltinRoles(guildId: string) {
    const existingRoles = await this.prisma.role.findMany({ where: { guildId } });
    const requiredRoles = [
      {
        name: BUILTIN_ROLES.ADMIN,
        color: '#f43f5e',
        position: 100,
        permissions: ALL_PERMISSIONS,
        isDefault: false,
      },
      {
        name: BUILTIN_ROLES.AI_AGENT,
        color: '#a855f7',
        position: 50,
        permissions: DEFAULT_AI_AGENT_PERMISSIONS,
        isDefault: false,
      },
      {
        name: BUILTIN_ROLES.MODERATOR,
        color: '#f59e0b',
        position: 20,
        permissions: DEFAULT_MODERATOR_PERMISSIONS,
        isDefault: false,
      },
      {
        name: BUILTIN_ROLES.MEMBER,
        color: '#10b981',
        position: 10,
        permissions: DEFAULT_MEMBER_PERMISSIONS,
        isDefault: false,
      },
      {
        name: BUILTIN_ROLES.INITIATE,
        color: '#94a3b8',
        position: 0,
        permissions: DEFAULT_INITIATE_PERMISSIONS,
        isDefault: true,
      },
    ] as const;

    const rolesByName = new Map(existingRoles.map((r) => [r.name, r]));
    const inSync =
      requiredRoles.every((spec) => {
        const current = rolesByName.get(spec.name);
        return (
          current &&
          current.permissions === spec.permissions &&
          current.isDefault === spec.isDefault
        );
      }) &&
      existingRoles.every((r) => r.name === BUILTIN_ROLES.INITIATE || !r.isDefault);

    if (inSync) {
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.role.updateMany({
        where: { guildId, name: { not: BUILTIN_ROLES.INITIATE }, isDefault: true },
        data: { isDefault: false },
      });

      const existingMemberColor = rolesByName.get(BUILTIN_ROLES.MEMBER)?.color;

      await tx.role.upsert({
        where: { guildId_name: { guildId, name: BUILTIN_ROLES.ADMIN } },
        create: {
          guildId,
          name: BUILTIN_ROLES.ADMIN,
          color: '#f43f5e',
          position: 100,
          permissions: ALL_PERMISSIONS,
          isDefault: false,
        },
        update: {
          position: 100,
          permissions: ALL_PERMISSIONS,
          isDefault: false,
        },
      });

      const aiAgentRole = await tx.role.upsert({
        where: { guildId_name: { guildId, name: BUILTIN_ROLES.AI_AGENT } },
        create: {
          guildId,
          name: BUILTIN_ROLES.AI_AGENT,
          color: '#a855f7',
          position: 50,
          permissions: DEFAULT_AI_AGENT_PERMISSIONS,
          isDefault: false,
        },
        update: {
          position: 50,
          permissions: DEFAULT_AI_AGENT_PERMISSIONS,
          isDefault: false,
        },
      });

      await tx.role.upsert({
        where: { guildId_name: { guildId, name: BUILTIN_ROLES.MODERATOR } },
        create: {
          guildId,
          name: BUILTIN_ROLES.MODERATOR,
          color: '#f59e0b',
          position: 20,
          permissions: DEFAULT_MODERATOR_PERMISSIONS,
          isDefault: false,
        },
        update: {
          position: 20,
          permissions: DEFAULT_MODERATOR_PERMISSIONS,
          isDefault: false,
        },
      });

      await tx.role.upsert({
        where: { guildId_name: { guildId, name: BUILTIN_ROLES.MEMBER } },
        create: {
          guildId,
          name: BUILTIN_ROLES.MEMBER,
          color: '#10b981',
          position: 10,
          permissions: DEFAULT_MEMBER_PERMISSIONS,
          isDefault: false,
        },
        update: {
          position: 10,
          permissions: DEFAULT_MEMBER_PERMISSIONS,
          isDefault: false,
          ...(existingMemberColor === '#94a3b8' ? { color: '#10b981' } : {}),
        },
      });

      const initiateRole = await tx.role.upsert({
        where: { guildId_name: { guildId, name: BUILTIN_ROLES.INITIATE } },
        create: {
          guildId,
          name: BUILTIN_ROLES.INITIATE,
          color: '#94a3b8',
          position: 0,
          permissions: DEFAULT_INITIATE_PERMISSIONS,
          isDefault: true,
        },
        update: {
          position: 0,
          permissions: DEFAULT_INITIATE_PERMISSIONS,
          isDefault: true,
        },
      });

      const humanMembers = await tx.guildMember.findMany({
        where: { guildId, user: { isBot: false } },
        select: { id: true },
      });
      if (humanMembers.length > 0) {
        await tx.role.update({
          where: { id: initiateRole.id },
          data: { members: { connect: humanMembers.map((m) => ({ id: m.id })) } },
        });
      }

      const botMembers = await tx.guildMember.findMany({
        where: { guildId, user: { isBot: true } },
        select: { id: true },
      });
      for (const b of botMembers) {
        await tx.guildMember.update({
          where: { id: b.id },
          data: { roles: { set: [{ id: aiAgentRole.id }] } },
        });
      }
    });
  }

  /** Ensures at least one category exists and that all non-DM channels are assigned to a category. */
  async ensureCategoriesAndChannels(guildId: string) {
    let defaultCat = await this.prisma.category.findFirst({
      where: { guildId },
      orderBy: { position: 'asc' },
    });
    if (!defaultCat) {
      defaultCat = await this.prisma.category.create({
        data: { guildId, name: 'Text Channels', position: 0 },
      });
    }

    await this.prisma.channel.updateMany({
      where: {
        guildId,
        categoryId: null,
        type: { notIn: ['DM', 'GROUP_DM'] },
      },
      data: {
        categoryId: defaultCat.id,
      },
    });
  }

  /** Ensures a starter #voice-lounge VOICE_STAGE channel exists. */
  async ensureDefaultVoiceChannel(guildId: string) {
    const existing = await this.prisma.channel.findFirst({
      where: { guildId, type: 'VOICE_STAGE' },
    });
    if (existing) return existing;

    let voiceCategory = await this.prisma.category.findFirst({
      where: { guildId, name: 'Voice & Stage' },
    });
    if (!voiceCategory) {
      voiceCategory = await this.prisma.category.create({
        data: { guildId, name: 'Voice & Stage', position: 2 },
      });
    }

    return this.prisma.channel.create({
      data: {
        guildId,
        categoryId: voiceCategory.id,
        name: 'voice-lounge',
        type: 'VOICE_STAGE',
        topic: 'Low-latency WebRTC voice, video & screen-sharing stage',
        position: 0,
      },
    });
  }

  /** Ensures a starter #project-board CANVAS_WIDGET channel exists. */
  async ensureDefaultCanvasChannel(guildId: string) {
    const existing = await this.prisma.channel.findFirst({
      where: { guildId, type: 'CANVAS_WIDGET' },
    });
    if (existing) return existing;

    const category = await this.prisma.category.findFirst({
      where: { guildId },
      orderBy: { position: 'desc' },
    });

    return this.prisma.channel.create({
      data: {
        guildId,
        categoryId: category?.id ?? null,
        name: 'project-board',
        type: 'CANVAS_WIDGET',
        topic: 'Interactive Kanban tasks, shared notes & guild bookmarks',
        position: 10,
      },
    });
  }

  /** Ensures the built-in @guildly-ai bot user, membership, and BotConfig exist. */
  async ensureDefaultBot(guildId: string) {
    const existingBot = await this.prisma.botConfig.findFirst({
      where: { guildId },
      orderBy: { createdAt: 'asc' },
    });
    if (existingBot) return existingBot;

    const aiRole = await this.prisma.role.findFirst({
      where: { guildId, name: BUILTIN_ROLES.AI_AGENT },
    });

    const roleConnect = aiRole ? [{ id: aiRole.id }] : [];

    return this.prisma.$transaction(async (tx) => {
      let botUser = await tx.user.findUnique({ where: { username: 'guildly-ai' } });
      if (!botUser) {
        botUser = await tx.user.create({
          data: {
            username: 'guildly-ai',
            displayName: 'Guildly AI',
            passwordHash: '!bot-account-no-password-login!',
            isBot: true,
          },
        });
      }

      const existingMember = await tx.guildMember.findUnique({
        where: { guildId_userId: { guildId, userId: botUser.id } },
      });
      if (!existingMember) {
        await tx.guildMember.create({
          data: {
            guildId,
            userId: botUser.id,
            roles: { connect: roleConnect },
          },
        });
      }

      return tx.botConfig.create({
        data: {
          guildId,
          userId: botUser.id,
          name: 'Guildly AI',
          provider: 'builtin',
          modelName: 'guildly-smart-v1',
          systemPrompt:
            'You are Guildly AI, a helpful, concise, security-minded community assistant running inside a sovereign Guildly instance.',
          enabledTools: ['channel_history', 'guild_overview', 'calendar_events', 'fetch_web_page'],
          isEnabled: true,
          isDefault: true,
        },
      });
    });
  }

  /** Add a user to the guild with the default role (+ Admin for the instance owner). */
  async addMember(user: Pick<User, 'id' | 'isInstanceAdmin'>, tx: Tx = this.prisma) {
    const guildId = await this.ensureGuild();
    const roles = await tx.role.findMany({
      where: {
        guildId,
        OR: [{ isDefault: true }, ...(user.isInstanceAdmin ? [{ name: BUILTIN_ROLES.ADMIN }] : [])],
      },
      select: { id: true },
    });
    return tx.guildMember.create({
      data: { guildId, userId: user.id, roles: { connect: roles } },
      include: { user: true, roles: { select: { id: true } } },
    });
  }

  async getMemberContext(userId: string): Promise<MemberContext | null> {
    const guildId = await this.ensureGuild();
    const member = await this.prisma.guildMember.findUnique({
      where: { guildId_userId: { guildId, userId } },
      include: { roles: { select: { id: true, permissions: true, isDefault: true } } },
    });
    if (!member) return null;
    const defaultRole = member.roles.find((r) => r.isDefault);
    return {
      userId,
      memberId: member.id,
      roleIds: member.roles.map((r) => r.id),
      defaultRoleId: defaultRole?.id,
      permissions: computePermissions(member.roles.map((r) => r.permissions)),
    };
  }

  async getMemberDTO(userId: string): Promise<MemberDTO | null> {
    const guildId = await this.ensureGuild();
    const [member, entrySound] = await Promise.all([
      this.prisma.guildMember.findUnique({
        where: { guildId_userId: { guildId, userId } },
        include: { user: true, roles: { select: { id: true } } },
      }),
      this.prisma.userEntrySound.findUnique({
        where: { userId },
        select: { id: true },
      }),
    ]);
    if (!member) return null;
    const statuses = await this.presence.getStatuses([userId]);
    return toMemberDTO(member, statuses.get(userId) ?? 'offline', Boolean(entrySound));
  }

  async getChannelDTO(channelId: string): Promise<ChannelDTO | null> {
    const ch = await this.prisma.channel.findUnique({
      where: { id: channelId },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    return ch ? toChannelDTO(ch) : null;
  }

  channelAudience(ch: ChannelDTO): Audience {
    return {
      type: 'channel',
      channelId: ch.id,
      channelType: ch.type,
      isPrivate: ch.isPrivate,
      participantIds: ch.participantIds,
      managerUserIds: ch.managerUserIds,
      permissionOverwrites: ch.permissionOverwrites,
    };
  }

  /**
   * Audience for channel chat messages, typing, and voice whiteboard updates.
   * For VOICE_STAGE channels, requires CONNECT_VOICE in addition to VIEW_CHANNEL.
   */
  channelMessageAudience(ch: ChannelDTO): Audience {
    return {
      type: 'channel',
      channelId: ch.id,
      channelType: ch.type,
      isPrivate: ch.isPrivate,
      participantIds: ch.participantIds,
      managerUserIds: ch.managerUserIds,
      permissionOverwrites: ch.permissionOverwrites,
      requireVoiceConnect: true,
    };
  }

  async listBotSummaries(guildId?: string): Promise<BotSummaryDTO[]> {
    const resolvedGuildId = guildId ?? (await this.ensureGuild());
    const rows = await this.prisma.botConfig.findMany({
      where: { guildId: resolvedGuildId },
      include: {
        user: { select: { username: true, displayName: true, avatarUrl: true } },
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return rows.map(toBotSummaryDTO);
  }

  async buildSnapshot(user: User, member: MemberContext): Promise<GuildSnapshot> {
    const guildId = await this.ensureGuild();
    const [
      guild,
      categories,
      channels,
      roles,
      members,
      bots,
      limits,
      channelNotificationRows,
      channelPreferenceRows,
      categoryPreferenceRows,
      soundState,
      entrySoundRows,
      emojis,
    ] = await Promise.all([
      this.prisma.guild.findUniqueOrThrow({ where: { id: guildId } }),
      this.prisma.category.findMany({ where: { guildId }, orderBy: { position: 'asc' } }),
      this.prisma.channel.findMany({
        where: { guildId },
        include: CHANNEL_ACCESS_INCLUDE,
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      }),
      this.prisma.role.findMany({ where: { guildId }, orderBy: [{ position: 'desc' }, { createdAt: 'asc' }] }),
      this.prisma.guildMember.findMany({
        where: { guildId },
        include: { user: true, roles: { select: { id: true } } },
        orderBy: { joinedAt: 'asc' },
      }),
      this.listBotSummaries(guildId),
      this.getLimits(),
      this.prisma.channelNotificationSetting.findMany({ where: { userId: user.id } }),
      this.prisma.userChannelPreference.findMany({ where: { userId: user.id } }),
      this.prisma.userCategoryPreference.findMany({ where: { userId: user.id } }),
      getUserNotificationSoundState(this.prisma, user.id),
      this.prisma.userEntrySound.findMany(),
      listGuildCustomEmojis(this.prisma, guildId),
    ]);

    const entrySoundUserIds = new Set(entrySoundRows.map((row) => row.userId));
    const myEntrySoundRow = entrySoundRows.find((row) => row.userId === user.id) ?? null;

    const statuses = await this.presence.getStatuses(members.map((m) => m.userId));
    const defaultRoleId = member.defaultRoleId ?? roles.find((r) => r.isDefault)?.id;
    const viewer = { userId: user.id, roleIds: member.roleIds, defaultRoleId };
    const currentMemberRow = members.find((m) => m.userId === user.id);
    const visibleChannels = channels
      .filter((c) => {
        if (c.type === 'DM' || c.type === 'GROUP_DM') {
          const participant = c.participants?.find((p) => p.userId === user.id);
          if (participant?.hidden) return false;
        }
        return true;
      })
      .map(toChannelDTO)
      .filter((c) => canViewChannel(member.permissions, c, viewer));
    const visibleChannelIds = new Set(visibleChannels.map((c) => c.id));
    const nowMs = Date.now();
    const channelNotificationSettings = channelNotificationRows
      .filter(
        (s) =>
          visibleChannelIds.has(s.channelId) &&
          !(s.level === 'NONE' && s.mutedUntil && s.mutedUntil.getTime() <= nowMs),
      )
      .map(toChannelNotificationSettingDTO);
    const userChannelPreferences = channelPreferenceRows
      .filter((p) => visibleChannelIds.has(p.channelId))
      .map(toUserChannelPreferenceDTO);
    const validCategoryIds = new Set(categories.map((c) => c.id));
    const userCategoryPreferences = categoryPreferenceRows
      .filter((p) => validCategoryIds.has(p.categoryId))
      .map(toUserCategoryPreferenceDTO);

    return {
      guild: { id: guild.id, name: guild.name, description: guild.description, iconUrl: guild.iconUrl, limits },
      self: toSelfUser(user, currentMemberRow),
      permissions: serializePermissions(member.permissions),
      categories: categories.map(toCategoryDTO),
      channels: visibleChannels,
      roles: roles.map(toRoleDTO),
      members: members.map((m) =>
        toMemberDTO(
          m,
          m.user.isBot ? 'online' : (statuses.get(m.userId) ?? 'offline'),
          entrySoundUserIds.has(m.userId),
        ),
      ),
      emojis,
      bots,
      voiceStates: this.voice ? this.voice.getAllStates() : [],
      voiceMusicStates: this.music ? this.music.getAllStatesRecord() : {},
      voiceWhiteboardStates: this.whiteboard
        ? Object.fromEntries(
            Object.entries(this.whiteboard.getAllStatesRecord()).filter(([chId]) => {
              const ch = visibleChannels.find((c) => c.id === chId);
              return ch ? canReadChannelMessages(member.permissions, ch, viewer) : false;
            }),
          )
        : {},
      channelNotificationSettings,
      userChannelPreferences,
      userCategoryPreferences,
      notificationSounds: soundState.sounds,
      notificationSoundPreferences: soundState.preferences,
      entrySound: myEntrySoundRow ? toUserEntrySoundDTO(myEntrySoundRow) : null,
    };
  }

  /**
   * Disbands the sovereign guild and resets the instance to factory fresh:
   * 1. Wipes all database tables (Guild, User, Session, Channels, Messages, etc.)
   * 2. Clears cached guild ID in memory
   * 3. Clears voice rooms and music states
   * 4. Removes uploaded files from the disk storage vault
   * 5. Re-invokes ensureGuild() so a clean sovereign guild with default channels is provisioned
   */
  async disbandAndReset(): Promise<string> {
    await this.prisma.$transaction(async (tx) => {
      // Cascades to all channels, canvases, messages, reactions, roles, members, invites, bots, webhooks, attachments, audit logs, bans
      await tx.guild.deleteMany();
      // Cascades to remaining sessions, push subscriptions
      await tx.user.deleteMany();
      await tx.passwordResetToken.deleteMany();
      await tx.session.deleteMany();
      await tx.pushSubscription.deleteMany();
    });

    this.cachedGuildId = null;
    this.cachedLimits = null;
    await this.resetRealtimeState();

    try {
      if (this.config.uploadDir && existsSync(this.config.uploadDir)) {
        const entries = await readdir(this.config.uploadDir);
        for (const entry of entries) {
          const fullPath = path.join(this.config.uploadDir, entry);
          await rm(fullPath, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    } catch {
      // Non-fatal if upload storage cleaning encounters an issue
    }

    return this.ensureGuild();
  }
}
