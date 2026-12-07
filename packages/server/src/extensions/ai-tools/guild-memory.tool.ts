import {
  GUILD_MEMORY_TOOL_DESCRIPTOR,
  guildMemoryToolArgsSchema,
} from '@guildly/shared';
import type { AiToolDefinition } from './registry';

const CHANNEL_MENTION_REGEX = /(?:^|\s)#([a-z0-9_-]{1,64})\b/i;

function extractPromptQueryAndFilter(prompt: string): {
  searchQuery: string;
  channelFilter?: string;
} {
  let searchQuery = prompt.trim();
  let channelFilter: string | undefined;

  const match = searchQuery.match(CHANNEL_MENTION_REGEX);
  if (match?.[1]) {
    channelFilter = match[1].toLowerCase();
  }

  return { searchQuery, channelFilter };
}

export const guildMemoryTool: AiToolDefinition = {
  ...GUILD_MEMORY_TOOL_DESCRIPTOR,
  async execute({ app, invokerUserId, prompt, bot, excludeMessageId, args }) {
    let searchQuery: string;
    let channelFilter: string | undefined;

    if (args) {
      const parsed = guildMemoryToolArgsSchema.safeParse(args);
      if (!parsed.success) return null;
      searchQuery = parsed.data.search_query;
      channelFilter = parsed.data.channel_filter;
    } else {
      const extracted = extractPromptQueryAndFilter(prompt);
      searchQuery = extracted.searchQuery;
      channelFilter = extracted.channelFilter;
    }

    if (!searchQuery) return null;

    const matches = await app.semanticMemory.searchMemory({
      query: searchQuery,
      channelFilter,
      invokerUserId,
      bot,
      excludeMessageId,
      limit: 8,
    });

    if (matches.length === 0) return null;

    const lines = matches.map((m) => {
      const dateStr = m.timestamp.slice(0, 10);
      const scorePct = Math.round(m.similarity * 100);
      if (m.kind === 'canvas') {
        return `[Canvas #${m.channelName} | updated ${dateStr} | match ${scorePct}%]\n${m.content.slice(0, 800)}`;
      }
      const authorLabel = m.authorDisplayName
        ? `${m.authorDisplayName} (@${m.authorUsername})`
        : 'Member';
      return `[#${m.channelName} | ${dateStr} | match ${scorePct}%] ${authorLabel}: ${m.content.slice(0, 500)}`;
    });

    return [
      `--- LONG-TERM SEMANTIC MEMORY (Query: "${searchQuery}"${channelFilter ? `, Channel Filter: #${channelFilter}` : ''}) ---`,
      ...lines,
    ].join('\n\n');
  },
};
