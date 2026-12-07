import type { AiToolDefinition } from './registry';

export const guildOverviewTool: AiToolDefinition = {
  name: 'guild_overview',
  label: 'Guild Directory & Roles',
  description: 'Provides the AI bot with the guild name, public channels, roles, and member count.',
  async execute({ app }) {
    const guildId = await app.guild.ensureGuild();
    const [guild, channels, roles, memberCount] = await Promise.all([
      app.prisma.guild.findUnique({ where: { id: guildId } }),
      app.prisma.channel.findMany({
        where: { guildId, isPrivate: false, allowAiAgents: true, type: { notIn: ['DM', 'GROUP_DM'] } },
        orderBy: { position: 'asc' },
        select: { name: true, type: true, topic: true },
      }),
      app.prisma.role.findMany({
        where: { guildId },
        orderBy: { position: 'desc' },
        select: { name: true },
      }),
      app.prisma.guildMember.count({ where: { guildId } }),
    ]);

    if (!guild) return null;
    const channelSummary = channels
      .map((c) => `#${c.name} (${c.type}${c.topic ? ` — ${c.topic}` : ''})`)
      .join(', ');
    const roleSummary = roles.map((r) => r.name).join(', ');

    return `Guild: ${guild.name} (${memberCount} members)\nPublic Channels: ${channelSummary}\nRoles: ${roleSummary}`;
  },
};
