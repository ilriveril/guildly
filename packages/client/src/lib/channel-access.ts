import {
  canViewChannel,
  computeChannelPermissions,
  computePermissions,
  parsePermissions,
  type ChannelAccessTarget,
  type ViewerAccessContext,
} from '@guildly/shared';

/**
 * Builds a ViewerAccessContext for the currently authenticated guild member.
 */
export function buildSelfViewer(
  self: { id: string } | null | undefined,
  members: Record<string, { roleIds: readonly string[] }>,
  roles: ReadonlyArray<{ id: string; isDefault?: boolean }>,
): ViewerAccessContext {
  return {
    userId: self?.id,
    roleIds: self ? (members[self.id]?.roleIds ?? []) : [],
    defaultRoleId: roles.find((r) => r.isDefault)?.id,
  };
}

/**
 * Resolves the effective permission bitfield for a viewer in a specific channel,
 * applying channel permission overwrites on top of guild-wide permissions.
 */
export function resolveChannelPermissions(
  guildPermissions: bigint,
  channel: ChannelAccessTarget | null | undefined,
  viewer: ViewerAccessContext = {},
): bigint {
  if (!channel) return guildPermissions;
  return computeChannelPermissions(guildPermissions, channel, viewer);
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
