/**
 * Guildly permission system.
 *
 * Permissions are stored as a 64-bit bitfield (Postgres BIGINT, JS bigint).
 * Over the wire they are serialized as decimal strings because JSON cannot
 * represent bigint values.
 */

export const Permissions = {
  ADMINISTRATOR: 1n << 0n,
  MANAGE_GUILD: 1n << 1n,
  MANAGE_CHANNELS: 1n << 2n,
  MANAGE_ROLES: 1n << 3n,
  VIEW_CHANNEL: 1n << 4n,
  SEND_MESSAGES: 1n << 5n,
  // 1n << 6n reserved (previously EMBED_LINKS)
  ATTACH_FILES: 1n << 7n,
  INTERACT_WIDGETS: 1n << 8n,
  TRIGGER_AI_BOTS: 1n << 9n,
  MANAGE_WEBHOOKS: 1n << 10n,
  CREATE_INVITES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 12n,
  MANAGE_BOTS: 1n << 13n,
  CONNECT_VOICE: 1n << 14n,
  SPEAK_VOICE: 1n << 15n,
  STREAM_VIDEO: 1n << 16n,
  // 1n << 17n reserved (previously PLAY_VOICE_MUSIC, combined into MANAGE_VOICE_MUSIC)
  MANAGE_VOICE_MUSIC: 1n << 18n,
  MODERATE_MEMBERS: 1n << 19n,
  // 1n << 20n reserved (previously BAN_MEMBERS, combined into MODERATE_MEMBERS)
  USE_SOUNDBOARD: 1n << 21n,
  MANAGE_SOUNDBOARD: 1n << 22n,
  MANAGE_CANVAS: 1n << 23n,
  MANAGE_EMOJIS: 1n << 24n,
  MANAGE_CALENDAR: 1n << 25n,
} as const;

export type PermissionName = keyof typeof Permissions;

export interface PermissionDescriptor {
  key: PermissionName;
  label: string;
  description: string;
  bit: bigint;
}

export const PERMISSION_DESCRIPTORS: readonly PermissionDescriptor[] = [
  {
    key: 'ADMINISTRATOR',
    label: 'Administrator',
    description: 'Grants all permissions and bypasses channel access restrictions.',
    bit: Permissions.ADMINISTRATOR,
  },
  {
    key: 'MANAGE_GUILD',
    label: 'Manage Guild',
    description: 'Update instance settings and guild profile.',
    bit: Permissions.MANAGE_GUILD,
  },
  {
    key: 'MANAGE_CHANNELS',
    label: 'Manage Channels',
    description: 'Create, edit, reorder, and configure access on channels.',
    bit: Permissions.MANAGE_CHANNELS,
  },
  {
    key: 'MANAGE_ROLES',
    label: 'Manage Roles',
    description: 'Create, edit, delete custom roles and assign roles to members.',
    bit: Permissions.MANAGE_ROLES,
  },
  {
    key: 'MANAGE_MESSAGES',
    label: 'Manage Messages',
    description: 'Pin, unpin, and delete messages sent by other members.',
    bit: Permissions.MANAGE_MESSAGES,
  },
  {
    key: 'VIEW_CHANNEL',
    label: 'View Channels',
    description: 'Read public channels and participate in direct messages.',
    bit: Permissions.VIEW_CHANNEL,
  },
  {
    key: 'SEND_MESSAGES',
    label: 'Send Messages',
    description: 'Post messages, replies, and reactions in accessible channels.',
    bit: Permissions.SEND_MESSAGES,
  },
  {
    key: 'ATTACH_FILES',
    label: 'Attach Files',
    description: 'Upload files and media attachments.',
    bit: Permissions.ATTACH_FILES,
  },
  {
    key: 'INTERACT_WIDGETS',
    label: 'Interact with Web Widgets',
    description: 'Interact with embedded message widgets and cards.',
    bit: Permissions.INTERACT_WIDGETS,
  },
  {
    key: 'MANAGE_CANVAS',
    label: 'Edit Canvas',
    description: 'Edit shared canvas notes, task cards, and bookmarks in canvas channels.',
    bit: Permissions.MANAGE_CANVAS,
  },
  {
    key: 'MANAGE_CALENDAR',
    label: 'Create & Edit Calendar Events',
    description: 'Create calendar events and edit or delete your own events in calendar channels.',
    bit: Permissions.MANAGE_CALENDAR,
  },
  {
    key: 'TRIGGER_AI_BOTS',
    label: 'Trigger AI Agents',
    description: 'Invoke local and cloud AI bots in channels and agent threads.',
    bit: Permissions.TRIGGER_AI_BOTS,
  },
  {
    key: 'MANAGE_BOTS',
    label: 'Manage AI Bots',
    description: 'Create, configure, and connect local/LAN Ollama or cloud AI bots.',
    bit: Permissions.MANAGE_BOTS,
  },
  {
    key: 'MANAGE_WEBHOOKS',
    label: 'Manage Webhooks',
    description: 'Create and revoke HMAC-signed incoming and outgoing webhooks.',
    bit: Permissions.MANAGE_WEBHOOKS,
  },
  {
    key: 'CREATE_INVITES',
    label: 'Create Invites',
    description: 'Generate cryptographically signed invite tokens for new members.',
    bit: Permissions.CREATE_INVITES,
  },
  {
    key: 'CONNECT_VOICE',
    label: 'Connect to Voice & Stage',
    description: 'Join WebRTC voice, video, and screen-sharing rooms.',
    bit: Permissions.CONNECT_VOICE,
  },
  {
    key: 'SPEAK_VOICE',
    label: 'Speak in Voice Rooms',
    description: 'Transmit live microphone audio in voice rooms.',
    bit: Permissions.SPEAK_VOICE,
  },
  {
    key: 'STREAM_VIDEO',
    label: 'Video & Screen Share',
    description: 'Stream live camera video and desktop/window screen shares.',
    bit: Permissions.STREAM_VIDEO,
  },
  {
    key: 'MANAGE_VOICE_MUSIC',
    label: 'Play & Manage Voice Music',
    description: 'Play/queue music in voice rooms, control playback, skip, seek, and moderate shared playlists.',
    bit: Permissions.MANAGE_VOICE_MUSIC,
  },
  {
    key: 'MODERATE_MEMBERS',
    label: 'Moderate Members',
    description: 'Kick, restore, ban, and unban guild members.',
    bit: Permissions.MODERATE_MEMBERS,
  },
  {
    key: 'USE_SOUNDBOARD',
    label: 'Use Soundboard in Voice Rooms',
    description: 'Trigger community soundboard audio clips in active voice channels.',
    bit: Permissions.USE_SOUNDBOARD,
  },
  {
    key: 'MANAGE_SOUNDBOARD',
    label: 'Manage Guild Soundboard',
    description: 'Upload, rename, and delete soundboard audio clips for the guild.',
    bit: Permissions.MANAGE_SOUNDBOARD,
  },
  {
    key: 'MANAGE_EMOJIS',
    label: 'Manage Custom Emojis',
    description: 'Upload, rename, and delete custom emojis for the guild.',
    bit: Permissions.MANAGE_EMOJIS,
  },
] as const;

export const ALL_PERMISSIONS: bigint = Object.values(Permissions).reduce(
  (acc, bit) => acc | bit,
  0n,
);

/**
 * Subset of permissions that may be overridden per channel via ChannelPermissionOverwrite.
 * Guild-wide administrative bits (ADMINISTRATOR, MANAGE_GUILD, MANAGE_ROLES, etc.) are excluded.
 */
export const CHANNEL_OVERWRITE_PERMISSION_KEYS = [
  'VIEW_CHANNEL',
  'SEND_MESSAGES',
  'ATTACH_FILES',
  'INTERACT_WIDGETS',
  'MANAGE_MESSAGES',
  'MANAGE_CANVAS',
  'MANAGE_CALENDAR',
  'TRIGGER_AI_BOTS',
  'CONNECT_VOICE',
  'SPEAK_VOICE',
  'STREAM_VIDEO',
  'USE_SOUNDBOARD',
  'MANAGE_VOICE_MUSIC',
] as const satisfies readonly PermissionName[];

export type ChannelOverwritePermissionName = (typeof CHANNEL_OVERWRITE_PERMISSION_KEYS)[number];

export const CHANNEL_OVERWRITE_PERMISSIONS: bigint = CHANNEL_OVERWRITE_PERMISSION_KEYS.reduce(
  (acc, key) => acc | Permissions[key],
  0n,
);

export const CHANNEL_PERMISSION_DESCRIPTORS: readonly PermissionDescriptor[] =
  CHANNEL_OVERWRITE_PERMISSION_KEYS.map(
    (key) => PERMISSION_DESCRIPTORS.find((d) => d.key === key)!,
  );

export type PermissionOverwriteTargetType = 'ROLE' | 'MEMBER';

export interface ChannelPermissionOverwrite {
  targetType: PermissionOverwriteTargetType;
  targetId: string;
  allow: string | bigint;
  deny: string | bigint;
}

export interface ChannelPermissionOverwriteDTO {
  targetType: PermissionOverwriteTargetType;
  targetId: string;
  /** Decimal string of 64-bit allowed permission bitfield. */
  allow: string;
  /** Decimal string of 64-bit denied permission bitfield. */
  deny: string;
}

/** Default permissions for the built-in default "Initiate" role. */
export const DEFAULT_INITIATE_PERMISSIONS: bigint =
  Permissions.VIEW_CHANNEL |
  Permissions.SEND_MESSAGES |
  Permissions.INTERACT_WIDGETS |
  Permissions.CONNECT_VOICE |
  Permissions.SPEAK_VOICE;

/** Default permissions for the starter "Member" role. */
export const DEFAULT_MEMBER_PERMISSIONS: bigint =
  DEFAULT_INITIATE_PERMISSIONS |
  Permissions.USE_SOUNDBOARD |
  Permissions.MANAGE_VOICE_MUSIC |
  Permissions.STREAM_VIDEO |
  Permissions.CREATE_INVITES |
  Permissions.TRIGGER_AI_BOTS |
  Permissions.ATTACH_FILES |
  Permissions.MANAGE_CALENDAR;

/** Default permissions for the starter "Moderator" role. */
export const DEFAULT_MODERATOR_PERMISSIONS: bigint =
  DEFAULT_MEMBER_PERMISSIONS |
  Permissions.MANAGE_CHANNELS |
  Permissions.MANAGE_ROLES |
  Permissions.MANAGE_MESSAGES |
  Permissions.MANAGE_CANVAS |
  Permissions.MANAGE_WEBHOOKS |
  Permissions.MODERATE_MEMBERS |
  Permissions.MANAGE_SOUNDBOARD |
  Permissions.MANAGE_EMOJIS;

/** Default permissions for the built-in "AI Agent" role. */
export const DEFAULT_AI_AGENT_PERMISSIONS: bigint =
  Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES;

/** Combine a set of role bitfields into effective permissions. */
export function computePermissions(rolePermissions: Iterable<bigint>): bigint {
  let effective = 0n;
  for (const p of rolePermissions) effective |= p;
  if ((effective & Permissions.ADMINISTRATOR) === Permissions.ADMINISTRATOR) {
    return ALL_PERMISSIONS;
  }
  return effective;
}

/** True when `effective` contains every bit in `required` (ADMINISTRATOR implies all). */
export function hasPermission(effective: bigint, required: bigint): boolean {
  if ((effective & Permissions.ADMINISTRATOR) === Permissions.ADMINISTRATOR) return true;
  return (effective & required) === required;
}

export function serializePermissions(value: bigint): string {
  return value.toString(10);
}

export function parsePermissions(value: string | null | undefined): bigint {
  if (!value || !/^\d+$/.test(value)) return 0n;
  return BigInt(value);
}

export interface ChannelAccessTarget {
  type?: string;
  isPrivate: boolean;
  participantIds?: readonly string[];
  managerUserIds?: readonly string[];
  permissionOverwrites?: readonly ChannelPermissionOverwrite[];
}

export interface ViewerAccessContext {
  userId?: string;
  roleIds?: readonly string[];
  /** ID of the guild's built-in default role (Initiate), applied before other role overwrites. */
  defaultRoleId?: string;
}

function toPermissionBits(value: string | bigint | null | undefined): bigint {
  if (typeof value === 'bigint') return value;
  return parsePermissions(value);
}

/**
 * Applies Discord-style channel permission overwrites on top of a base permission bitfield:
 *   1. Default role (@everyone / Initiate) overwrite (deny then allow)
 *   2. All other assigned role overwrites combined (deny then allow; allow wins over deny)
 *   3. Member-specific overwrite (deny then allow)
 * Only channel-scoped bits (`CHANNEL_OVERWRITE_PERMISSIONS`) can be altered.
 */
function applyChannelOverwrites(
  base: bigint,
  overwrites: readonly ChannelPermissionOverwrite[] | undefined,
  viewer: ViewerAccessContext,
): bigint {
  if (!overwrites || overwrites.length === 0) return base;

  let effective = base;
  const roleIdSet = new Set(viewer.roleIds ?? []);
  const defaultRoleId = viewer.defaultRoleId;

  // 1. Default role overwrite (if specified and viewer holds it, or roleIds not restricted)
  if (defaultRoleId && (viewer.roleIds === undefined || roleIdSet.has(defaultRoleId))) {
    const defaultOw = overwrites.find(
      (o) => o.targetType === 'ROLE' && o.targetId === defaultRoleId,
    );
    if (defaultOw) {
      const deny = toPermissionBits(defaultOw.deny) & CHANNEL_OVERWRITE_PERMISSIONS;
      const allow = toPermissionBits(defaultOw.allow) & CHANNEL_OVERWRITE_PERMISSIONS & ~deny;
      effective = (effective & ~deny) | allow;
    }
  }

  // 2. Other assigned role overwrites (combined OR: allow beats deny across peer roles)
  if (roleIdSet.size > 0) {
    let roleAllow = 0n;
    let roleDeny = 0n;
    for (const o of overwrites) {
      if (o.targetType !== 'ROLE') continue;
      if (defaultRoleId && o.targetId === defaultRoleId) continue;
      if (!roleIdSet.has(o.targetId)) continue;
      const deny = toPermissionBits(o.deny) & CHANNEL_OVERWRITE_PERMISSIONS;
      const allow = toPermissionBits(o.allow) & CHANNEL_OVERWRITE_PERMISSIONS & ~deny;
      roleDeny |= deny;
      roleAllow |= allow;
    }
    if (roleDeny !== 0n || roleAllow !== 0n) {
      effective = (effective & ~roleDeny) | roleAllow;
    }
  }

  // 3. Member-specific overwrite (highest precedence)
  if (viewer.userId) {
    const memberOw = overwrites.find(
      (o) => o.targetType === 'MEMBER' && o.targetId === viewer.userId,
    );
    if (memberOw) {
      const deny = toPermissionBits(memberOw.deny) & CHANNEL_OVERWRITE_PERMISSIONS;
      const allow = toPermissionBits(memberOw.allow) & CHANNEL_OVERWRITE_PERMISSIONS & ~deny;
      effective = (effective & ~deny) | allow;
    }
  }

  return effective;
}

/**
 * Computes a member's effective permissions inside a specific channel, combining their
 * guild-wide role permissions with channel rules (`isPrivate`, `ANNOUNCEMENT`, `managerUserIds`,
 * `participantIds`) and Discord-style `permissionOverwrites`.
 *
 * - `ADMINISTRATOR` always resolves to `ALL_PERMISSIONS`.
 * - If the viewer cannot view the channel (`VIEW_CHANNEL` is absent), resolves to `0n`.
 */
export function computeChannelPermissions(
  guildPermissions: bigint,
  channel: ChannelAccessTarget,
  viewer: ViewerAccessContext = {},
): bigint {
  // Direct Messages are strictly visible only to their participants.
  if (channel.type === 'DM' || channel.type === 'GROUP_DM') {
    if (!viewer.userId || !channel.participantIds?.includes(viewer.userId)) return 0n;
    return guildPermissions;
  }

  if ((guildPermissions & Permissions.ADMINISTRATOR) === Permissions.ADMINISTRATOR) {
    return ALL_PERMISSIONS;
  }

  const hasGuildManageChannels = hasPermission(guildPermissions, Permissions.MANAGE_CHANNELS);
  const isExplicitManager = Boolean(
    viewer.userId && channel.managerUserIds?.includes(viewer.userId),
  );

  // Designated channel managers / Stage Hosts have full channel-scoped control inside
  // the channel they host and bypass all channel overwrites for that channel.
  if (isExplicitManager) {
    return guildPermissions | CHANNEL_OVERWRITE_PERMISSIONS;
  }

  const isExplicitParticipant = Boolean(
    viewer.userId && channel.participantIds?.includes(viewer.userId),
  );

  let base = guildPermissions;

  // Private channels withhold VIEW_CHANNEL unless explicitly granted via participant list,
  // manager/MANAGE_CHANNELS privilege, or an ALLOW VIEW_CHANNEL permission overwrite.
  // Private VOICE_STAGE channels also withhold CONNECT_VOICE so granting VIEW_CHANNEL alone
  // lets members see the room and who is inside without allowing them to join.
  if (channel.isPrivate) {
    const hasImplicitPrivateView =
      hasGuildManageChannels || isExplicitManager || isExplicitParticipant;
    if (!hasImplicitPrivateView) {
      base &= ~Permissions.VIEW_CHANNEL;
      if (channel.type === 'VOICE_STAGE') {
        base &= ~Permissions.CONNECT_VOICE;
      }
    }
  }

  // Announcement channels default to read-only unless the member has MANAGE_CHANNELS,
  // is a channel manager, or receives an explicit ALLOW SEND_MESSAGES overwrite.
  if (channel.type === 'ANNOUNCEMENT' && !hasGuildManageChannels && !isExplicitManager) {
    base &= ~Permissions.SEND_MESSAGES;
  }

  let effective = applyChannelOverwrites(base, channel.permissionOverwrites, viewer);

  // Channel managers (MANAGE_CHANNELS) with guild VIEW_CHANNEL cannot lock themselves out of viewing.
  if (hasGuildManageChannels && hasPermission(guildPermissions, Permissions.VIEW_CHANNEL)) {
    effective |= Permissions.VIEW_CHANNEL;
  }

  if (!hasPermission(effective, Permissions.VIEW_CHANNEL)) {
    return 0n;
  }

  // On VOICE_STAGE channels, without CONNECT_VOICE a member is view-only: they can see the
  // room and active roster, but cannot join voice, use voice features, or participate in room chat.
  if (channel.type === 'VOICE_STAGE' && !hasPermission(effective, Permissions.CONNECT_VOICE)) {
    effective &= ~(
      Permissions.SEND_MESSAGES |
      Permissions.ATTACH_FILES |
      Permissions.INTERACT_WIDGETS |
      Permissions.MANAGE_MESSAGES |
      Permissions.TRIGGER_AI_BOTS |
      Permissions.SPEAK_VOICE |
      Permissions.STREAM_VIDEO |
      Permissions.USE_SOUNDBOARD |
      Permissions.MANAGE_VOICE_MUSIC
    );
  }

  return effective;
}

/**
 * Convenience helper to check whether a member has `required` permissions in `channel`.
 */
export function hasChannelPermission(
  guildPermissions: bigint,
  channel: ChannelAccessTarget,
  required: bigint,
  viewer: ViewerAccessContext = {},
): boolean {
  return hasPermission(computeChannelPermissions(guildPermissions, channel, viewer), required);
}

/**
 * Whether a member with `effective` guild permissions (and optional userId / roleIds)
 * may see a channel or DM conversation.
 */
export function canViewChannel(
  effective: bigint,
  channel: ChannelAccessTarget,
  viewer: ViewerAccessContext = {},
): boolean {
  // Direct Messages are strictly visible only to their participants.
  if (channel.type === 'DM' || channel.type === 'GROUP_DM') {
    if (!viewer.userId) return false;
    return Boolean(channel.participantIds?.includes(viewer.userId));
  }

  return hasPermission(
    computeChannelPermissions(effective, channel, viewer),
    Permissions.VIEW_CHANNEL,
  );
}

/**
 * Whether a member with `effective` guild permissions may read text chat / message history
 * in `channel`. For VOICE_STAGE rooms, reading room text chat requires `CONNECT_VOICE` in
 * addition to `VIEW_CHANNEL` so view-only members only see the room and its active roster.
 */
export function canReadChannelMessages(
  effective: bigint,
  channel: ChannelAccessTarget,
  viewer: ViewerAccessContext = {},
): boolean {
  if (channel.type === 'DM' || channel.type === 'GROUP_DM') {
    if (!viewer.userId) return false;
    return Boolean(channel.participantIds?.includes(viewer.userId));
  }

  const channelPerms = computeChannelPermissions(effective, channel, viewer);
  if (!hasPermission(channelPerms, Permissions.VIEW_CHANNEL)) return false;
  if (channel.type === 'VOICE_STAGE' && !hasPermission(channelPerms, Permissions.CONNECT_VOICE)) {
    return false;
  }
  return true;
}

/**
 * Computes a member's effective guild permission bitfield from their assigned `roleIds`
 * and the guild's `roles` list.
 */
export function resolveMemberPermissions(
  roleIds: readonly string[],
  roles: ReadonlyArray<{ id: string; permissions: string | bigint }>,
): bigint {
  const roleMap = new Map<string, bigint>();
  for (const r of roles) {
    roleMap.set(
      r.id,
      typeof r.permissions === 'bigint' ? r.permissions : parsePermissions(r.permissions),
    );
  }
  return computePermissions(roleIds.map((id) => roleMap.get(id) ?? 0n));
}

/**
 * Whether a guild member (human or AI bot) is permitted to view/participate in `channel`.
 * AI bots are governed solely by `channel.allowAiAgents` on guild channels (never DMs).
 */
export function canMemberAccessChannel(
  member: { userId: string; roleIds: readonly string[]; isBot: boolean },
  channel: ChannelAccessTarget & { allowAiAgents?: boolean },
  roles: ReadonlyArray<{ id: string; permissions: string | bigint; isDefault?: boolean }>,
): boolean {
  if (channel.type === 'DM' || channel.type === 'GROUP_DM') {
    return Boolean(channel.participantIds?.includes(member.userId));
  }
  if (member.isBot) {
    return channel.type !== 'ANNOUNCEMENT' && channel.allowAiAgents !== false;
  }
  const effective = resolveMemberPermissions(member.roleIds, roles);
  const defaultRoleId = roles.find((r) => r.isDefault)?.id;
  return canViewChannel(effective, channel, {
    userId: member.userId,
    roleIds: member.roleIds,
    defaultRoleId,
  });
}

/**
 * Whether a member is a designated Channel Manager / Stage Host.
 * Administrators and members with MANAGE_CHANNELS implicitly hold manager privileges.
 * For VOICE_STAGE channels, explicitly assigned managerUserIds are also recognized.
 */
export function isChannelManager(
  channel: { type?: string; managerUserIds?: readonly string[] } | null | undefined,
  userId?: string | null,
  effectiveGuildPermissions?: bigint,
): boolean {
  if (!channel) return false;
  if (effectiveGuildPermissions !== undefined) {
    if (
      hasPermission(effectiveGuildPermissions, Permissions.ADMINISTRATOR) ||
      hasPermission(effectiveGuildPermissions, Permissions.MANAGE_CHANNELS)
    ) {
      return true;
    }
  }
  if (!userId) return false;
  return Boolean(channel.managerUserIds?.includes(userId));
}

/**
 * Whether an actor may move a connected voice member from `sourceChannel` to `targetChannel`.
 * Allowed for guild Administrators, Moderators (`MODERATE_MEMBERS`), Channel Managers
 * (`MANAGE_CHANNELS`), or designated Stage Hosts who manage both the source and destination rooms.
 */
export function canMoveVoiceMember(
  sourceChannel: { id?: string; type?: string; managerUserIds?: readonly string[] } | null | undefined,
  targetChannel: { id?: string; type?: string; managerUserIds?: readonly string[] } | null | undefined,
  userId?: string | null,
  effectiveGuildPermissions?: bigint,
): boolean {
  if (!sourceChannel || !targetChannel) return false;
  if (sourceChannel.type !== 'VOICE_STAGE' || targetChannel.type !== 'VOICE_STAGE') return false;
  if (sourceChannel.id && targetChannel.id && sourceChannel.id === targetChannel.id) return false;

  if (effectiveGuildPermissions !== undefined) {
    if (
      hasPermission(effectiveGuildPermissions, Permissions.ADMINISTRATOR) ||
      hasPermission(effectiveGuildPermissions, Permissions.MANAGE_CHANNELS) ||
      hasPermission(effectiveGuildPermissions, Permissions.MODERATE_MEMBERS)
    ) {
      return true;
    }
  }

  return (
    isChannelManager(sourceChannel, userId, effectiveGuildPermissions) &&
    isChannelManager(targetChannel, userId, effectiveGuildPermissions)
  );
}

/**
 * Whether a member can configure the assigned AI bot and Require @mention toggle
 * for a guild channel (Manage Channels / Admin / Channel Manager / Manage Bots).
 */
export function canManageChannelBot(
  channel: { type?: string; managerUserIds?: readonly string[] } | null | undefined,
  userId?: string | null,
  effectiveGuildPermissions?: bigint,
): boolean {
  if (!channel) return false;
  if (
    channel.type !== 'TEXT' &&
    channel.type !== 'VOICE_STAGE' &&
    channel.type !== 'CANVAS_WIDGET'
  ) {
    return false;
  }
  if (
    effectiveGuildPermissions !== undefined &&
    hasPermission(effectiveGuildPermissions, Permissions.MANAGE_BOTS)
  ) {
    return true;
  }
  return isChannelManager(channel, userId, effectiveGuildPermissions);
}
