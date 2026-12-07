import type {
  BotConfig,
  Category,
  Channel,
  ChannelManager,
  ChannelNotificationSetting as PrismaChannelNotificationSetting,
  ChannelParticipant,
  ChannelPermissionOverwrite,
  GuildMember,
  Message,
  MessageReaction,
  Role,
  User,
  UserCategoryPreference as PrismaUserCategoryPreference,
  UserChannelPreference as PrismaUserChannelPreference,
} from '@prisma/client';
import type {
  BotSummaryDTO,
  CategoryDTO,
  ChannelDTO,
  ChannelNotificationSetting as ChannelNotificationSettingDTO,
  MemberDTO,
  MessageDTO,
  MessageReactionDTO,
  PresenceStatus,
  PublicUser,
  RoleDTO,
  SelfUser,
  UserCategoryPreferenceDTO,
  UserChannelPreferenceDTO,
} from '@guildly/shared';
import { serializePermissions } from '@guildly/shared';

export type HydratedChannel = Channel & {
  participants?: Pick<ChannelParticipant, 'userId'>[];
  managers?: Pick<ChannelManager, 'userId'>[];
  permissionOverwrites?: Pick<
    ChannelPermissionOverwrite,
    'targetType' | 'targetId' | 'allow' | 'deny'
  >[];
};

export type HydratedMessage = Message & {
  author: User;
  replyTo?: (Pick<Message, 'id' | 'content'> & {
    author: User;
    hiddenForUserIds?: string[];
    createdAt?: Date;
  }) | null;
  reactions?: Pick<MessageReaction, 'emoji' | 'userId'>[];
};

export function toPublicUser(u: User): PublicUser {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    avatarUrl: u.avatarUrl,
    bannerUrl: u.bannerUrl ?? null,
    bio: u.bio ?? null,
    isBot: u.isBot,
  };
}

export function toSelfUser(u: User, member?: Pick<GuildMember, 'notificationsMuted'> | null): SelfUser {
  return {
    ...toPublicUser(u),
    totpEnabled: u.totpEnabled,
    isInstanceAdmin: u.isInstanceAdmin,
    notificationsMuted: member?.notificationsMuted ?? false,
  };
}

export function toRoleDTO(r: Role): RoleDTO {
  return {
    id: r.id,
    name: r.name,
    color: r.color,
    position: r.position,
    permissions: serializePermissions(r.permissions),
    isDefault: r.isDefault,
  };
}

export function toCategoryDTO(c: Category): CategoryDTO {
  return { id: c.id, name: c.name, position: c.position };
}

export function toBotSummaryDTO(
  b: Pick<BotConfig, 'id' | 'userId' | 'isEnabled' | 'isDefault'> & {
    user: Pick<User, 'username' | 'displayName' | 'avatarUrl'>;
  },
): BotSummaryDTO {
  return {
    id: b.id,
    userId: b.userId,
    username: b.user.username,
    displayName: b.user.displayName,
    avatarUrl: b.user.avatarUrl,
    isEnabled: b.isEnabled,
    isDefault: b.isDefault,
  };
}

export function toChannelDTO(c: HydratedChannel): ChannelDTO {
  return {
    id: c.id,
    categoryId: c.categoryId,
    name: c.name,
    topic: c.topic,
    type: c.type,
    position: c.position,
    isPrivate: c.isPrivate,
    allowAiAgents: c.allowAiAgents,
    botId: c.botId ?? null,
    botRequireMention: c.botRequireMention,
    participantIds: c.participants?.map((p) => p.userId) ?? [],
    managerUserIds: c.managers?.map((m) => m.userId) ?? [],
    permissionOverwrites:
      c.permissionOverwrites?.map((o) => ({
        targetType: o.targetType,
        targetId: o.targetId,
        allow: serializePermissions(o.allow),
        deny: serializePermissions(o.deny),
      })) ?? [],
  };
}

export function toChannelNotificationSettingDTO(
  row: Pick<PrismaChannelNotificationSetting, 'userId' | 'channelId' | 'level' | 'mutedUntil'>,
): ChannelNotificationSettingDTO {
  return {
    userId: row.userId,
    channelId: row.channelId,
    level: row.level,
    mutedUntil: row.mutedUntil ? row.mutedUntil.toISOString() : null,
  };
}

export function toUserChannelPreferenceDTO(
  row: Pick<PrismaUserChannelPreference, 'channelId' | 'hidden' | 'position'>,
): UserChannelPreferenceDTO {
  return {
    channelId: row.channelId,
    hidden: row.hidden,
    position: row.position ?? null,
  };
}

export function toUserCategoryPreferenceDTO(
  row: Pick<PrismaUserCategoryPreference, 'categoryId' | 'hidden' | 'position'>,
): UserCategoryPreferenceDTO {
  return {
    categoryId: row.categoryId,
    hidden: row.hidden,
    position: row.position ?? null,
  };
}

export function toMemberDTO(
  m: GuildMember & { user: User; roles: Pick<Role, 'id'>[] },
  status: PresenceStatus,
  hasEntrySound?: boolean,
): MemberDTO {
  return {
    userId: m.userId,
    user: toPublicUser(m.user),
    nickname: m.nickname,
    roleIds: m.roles.map((r) => r.id),
    joinedAt: m.joinedAt.toISOString(),
    status,
    notificationsMuted: m.notificationsMuted ?? false,
    ...(hasEntrySound !== undefined ? { hasEntrySound } : {}),
  };
}

function aggregateReactions(rows: Pick<MessageReaction, 'emoji' | 'userId'>[] | undefined): MessageReactionDTO[] {
  if (!rows || rows.length === 0) return [];
  const byEmoji = new Map<string, string[]>();
  for (const r of rows) {
    let list = byEmoji.get(r.emoji);
    if (!list) byEmoji.set(r.emoji, (list = []));
    if (!list.includes(r.userId)) list.push(r.userId);
  }
  return Array.from(byEmoji.entries()).map(([emoji, userIds]) => ({ emoji, userIds }));
}

export function toMessageDTO(
  m: HydratedMessage,
  viewer?: { userId?: string; clearedAt?: Date | null },
): MessageDTO {
  const isReplyHidden = Boolean(
    m.replyTo &&
      ((viewer?.userId && m.replyTo.hiddenForUserIds?.includes(viewer.userId)) ||
        (viewer?.clearedAt && m.replyTo.createdAt && m.replyTo.createdAt <= viewer.clearedAt)),
  );

  return {
    id: m.id,
    channelId: m.channelId,
    author: toPublicUser(m.author),
    content: m.content,
    replyToId: isReplyHidden ? null : (m.replyToId ?? null),
    replyTo:
      m.replyTo && !isReplyHidden
        ? {
            id: m.replyTo.id,
            author: toPublicUser(m.replyTo.author),
            content: m.replyTo.content,
          }
        : null,
    reactions: aggregateReactions(m.reactions),
    isPinned: m.isPinned,
    isEdited: m.isEdited,
    metadata: m.metadata ?? null,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}
