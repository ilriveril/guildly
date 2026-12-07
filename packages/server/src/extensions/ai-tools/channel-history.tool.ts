import type { AiToolDefinition } from './registry';

export const channelHistoryTool: AiToolDefinition = {
  name: 'channel_history',
  label: 'Channel History & Pins',
  description: 'Reads recent messages and pinned items from the current channel (respecting channel RBAC).',
  async execute({ app, channel }) {
    const [recent, pins] = await Promise.all([
      app.prisma.message.findMany({
        where: { channelId: channel.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
        include: { author: { select: { username: true, displayName: true, isBot: true } } },
      }),
      app.prisma.message.findMany({
        where: { channelId: channel.id, isPinned: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: { author: { select: { username: true, displayName: true } } },
      }),
    ]);

    const lines = recent
      .slice()
      .reverse()
      .map((m) => `[${m.author.displayName} (@${m.author.username})]: ${m.content.slice(0, 300)}`);

    const pinLines = pins.map((p) => `- (${p.author.displayName}): ${p.content.slice(0, 200)}`);

    return [
      `Current Channel: #${channel.name}${channel.topic ? ` (Topic: ${channel.topic})` : ''}`,
      pins.length > 0 ? `Pinned Messages:\n${pinLines.join('\n')}` : 'Pinned Messages: none',
      lines.length > 0 ? `Recent Conversation:\n${lines.join('\n')}` : 'Recent Conversation: (empty)',
    ].join('\n\n');
  },
};
