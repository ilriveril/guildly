import { randomUUID } from 'node:crypto';
import type { BotConfig } from '@prisma/client';
import {
  channelSupportsBotResponses,
  escapeRegex,
  resolveChannelBot,
  type AiProviderKind,
  type ChannelDTO,
  type MessageMetadataEnvelope,
  type MessageWidget,
} from '@guildly/shared';
import type { AppContext } from '../context';
import { decrypt } from '../auth/crypto';
import { aiToolRegistry, fetchSafeWebPreview } from '../extensions/ai-tools';
import { createMessage, updateMessagePayload } from '../services/messages';
import { streamAiCompletion } from './providers';

const URL_REGEX = /https?:\/\/[^\s<>()]+/i;

export interface InvokeBotOptions {
  bot: BotConfig;
  channel: ChannelDTO;
  invokerUserId: string;
  replyToId?: string | null;
  prompt: string;
  extraWidgets?: MessageWidget[];
}

/**
 * Executes an AI bot turn in a channel:
 * 1. Runs enabled AI tools (`channel_history`, `guild_overview`, `calendar_events`, `fetch_web_page`)
 * 2. Creates the bot's reply message in PostgreSQL and broadcasts `MESSAGE_CREATE` + `AI_STREAM_START`
 * 3. Streams token chunks via `AI_STREAM_CHUNK` over the WebSocket gateway
 * 4. Persists the completed text & any widgets, broadcasting `AI_STREAM_END` + `MESSAGE_UPDATE`
 */
export async function invokeBotInChannel(ctx: AppContext, opts: InvokeBotOptions): Promise<void> {
  const { bot, channel, invokerUserId, replyToId, prompt } = opts;
  if (!channel.allowAiAgents || !channelSupportsBotResponses(channel.type)) return;
  const provider = (bot.provider as AiProviderKind) || 'builtin';
  const configuredTools = Array.isArray(bot.enabledTools)
    ? (bot.enabledTools as string[])
    : ['channel_history', 'guild_overview', 'calendar_events', 'fetch_web_page'];
  const enabledTools =
    bot.memoryIndexingEnabled && !configuredTools.includes('guild_memory')
      ? [...configuredTools, 'guild_memory']
      : configuredTools;

  // Gather tool context in parallel
  const toolOutputs = await Promise.all(
    enabledTools.map(async (toolName) => {
      const tool = aiToolRegistry.get(toolName);
      if (!tool) return null;
      try {
        return await tool.execute({
          app: ctx,
          channel,
          invokerUserId,
          prompt,
          bot,
          excludeMessageId: replyToId ?? null,
        });
      } catch {
        return null;
      }
    }),
  );

  const toolContext = toolOutputs.filter((t): t is string => Boolean(t)).join('\n\n');

  // Optional link preview widget if prompt contains a safe public URL
  const widgets: MessageWidget[] = [...(opts.extraWidgets ?? [])];
  const urlMatch = prompt.match(URL_REGEX);
  if (urlMatch && enabledTools.includes('fetch_web_page')) {
    const preview = await fetchSafeWebPreview(urlMatch[0]);
    if (preview) {
      widgets.push({
        id: randomUUID(),
        type: 'link-preview',
        url: preview.url,
        domain: preview.domain,
        title: preview.title,
        description: preview.description,
      });
    }
  }

  const initialMetadata: MessageMetadataEnvelope = {
    widgets: widgets.length > 0 ? widgets : undefined,
    ai: {
      botId: bot.id,
      provider,
      modelName: bot.modelName,
      streaming: true,
      toolsUsed: enabledTools,
    },
  };

  // Create initial placeholder message
  const placeholder = await createMessage(ctx.prisma, {
    channelId: channel.id,
    authorId: bot.userId,
    content: '▍',
    replyToId: replyToId ?? null,
    metadata: initialMetadata as never,
  });

  const audience = ctx.guild.channelMessageAudience(channel);
  await ctx.bus.publish({
    op: 'MESSAGE_CREATE',
    d: { message: placeholder },
    audience,
  });

  await ctx.bus.publish({
    op: 'AI_STREAM_START',
    d: {
      messageId: placeholder.id,
      channelId: channel.id,
      botUserId: bot.userId,
      provider,
      modelName: bot.modelName,
    },
    audience,
  });

  let apiKey: string | null = null;
  if (bot.apiKeyEncrypted) {
    try {
      apiKey = decrypt(ctx.keys.botVault, bot.apiKeyEncrypted);
    } catch {
      apiKey = null;
    }
  }

  let accumulated = '';
  try {
    const stream = streamAiCompletion({
      provider,
      modelName: bot.modelName,
      apiEndpoint: bot.apiEndpoint,
      apiKey,
      systemPrompt:
        bot.systemPrompt ||
        'You are Guildly AI, a helpful, concise assistant inside a sovereign Guildly instance.',
      userPrompt: prompt,
      toolContext,
    });

    for await (const delta of stream) {
      accumulated += delta;
      await ctx.bus.publish({
        op: 'AI_STREAM_CHUNK',
        d: {
          messageId: placeholder.id,
          channelId: channel.id,
          delta,
          content: accumulated,
        },
        audience,
      });
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Provider request failed';
    accumulated = accumulated
      ? `${accumulated}\n\n*(Stream interrupted: ${reason})*`
      : `⚠️ **AI Provider Error (\`${provider}\` / \`${bot.modelName}\`):** ${reason}\n\n*Check the host/IP or API key in **AI Bot Studio**.*`;
  }

  const finalContent = accumulated.trim() || '(No response generated)';
  const finalMetadata: MessageMetadataEnvelope = {
    widgets: widgets.length > 0 ? widgets : undefined,
    ai: {
      botId: bot.id,
      provider,
      modelName: bot.modelName,
      streaming: false,
      toolsUsed: enabledTools,
    },
  };

  const finalized = await updateMessagePayload(ctx.prisma, placeholder.id, {
    content: finalContent,
    metadata: finalMetadata as never,
  });

  await ctx.bus.publish({
    op: 'AI_STREAM_END',
    d: {
      messageId: placeholder.id,
      channelId: channel.id,
      message: finalized,
    },
    audience,
  });

  await ctx.bus.publish({
    op: 'MESSAGE_UPDATE',
    d: { message: finalized },
    audience,
  });

  ctx.semanticMemory.scheduleMessageIndex(finalized.id);
}

/**
 * Determines which enabled AI bot (if any) should respond to a newly sent message:
 * 1. Explicit `@bot-username` mention always routes to that mentioned bot (room bot is a default, not an exclusive lock).
 * 2. Direct reply (`replyToId`) to a bot's message routes to that bot even when `botRequireMention` is ON.
 * 3. When `botRequireMention` is OFF (auto-reply mode), routes to the channel's assigned bot (or Guild Default fallback),
 *    with smart-skip for empty/attachment-only messages, direct replies to humans, or `@mentions` of other human members.
 * DMs, Group DMs, and Announcement channels are excluded from bot responses.
 */
export async function resolveTriggeredBot(
  ctx: AppContext,
  opts: {
    channel: ChannelDTO;
    senderUserId: string;
    content: string;
    replyToId?: string | null;
  },
): Promise<(BotConfig & { user: { username: string } }) | null> {
  if (!opts.channel.allowAiAgents || !channelSupportsBotResponses(opts.channel.type)) {
    return null;
  }

  const guildId = await ctx.guild.ensureGuild();
  const enabledBots = await ctx.prisma.botConfig.findMany({
    where: { guildId, isEnabled: true },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    include: { user: { select: { username: true } } },
  });
  if (enabledBots.length === 0) return null;

  const mentionMatches = Array.from(opts.content.matchAll(/@([a-z0-9_.-]{3,32})/gi)).map((m) =>
    m[1]!.toLowerCase(),
  );

  // 1. Explicit @bot mention (first mentioned enabled bot wins)
  const botByUsername = new Map(enabledBots.map((b) => [b.user.username.toLowerCase(), b]));
  let targetBot: (BotConfig & { user: { username: string } }) | null =
    mentionMatches.map((u) => botByUsername.get(u)).find((b): b is NonNullable<typeof b> => Boolean(b)) ??
    null;

  // Load reply parent once if present (used for both reply-to-bot trigger and reply-to-human smart skip)
  let validReplyParent: { authorId: string; author: { isBot: boolean } } | null = null;
  if (!targetBot && opts.replyToId) {
    const parent = await ctx.prisma.message.findUnique({
      where: { id: opts.replyToId },
      select: { channelId: true, authorId: true, author: { select: { isBot: true } } },
    });
    if (parent && parent.channelId === opts.channel.id) {
      validReplyParent = { authorId: parent.authorId, author: parent.author };
    }
  }

  // 2. Direct reply to a bot's message triggers that bot even when Require @mention is ON
  if (!targetBot && validReplyParent?.author.isBot) {
    targetBot = enabledBots.find((b) => b.userId === validReplyParent!.authorId) ?? null;
  }

  // 3. Auto-reply mode when Require @mention is OFF
  const requireMention = opts.channel.botRequireMention ?? true;
  if (!targetBot && !requireMention) {
    // Smart skip: ignore attachment-only messages with no text
    if (!opts.content.trim()) return null;

    // Smart skip: ignore direct replies to human users
    if (validReplyParent && !validReplyParent.author.isBot) return null;

    // Smart skip: ignore messages explicitly @mentioning another human guild member
    const candidateUsernames = mentionMatches.filter((u) => u !== 'everyone' && u !== 'here');
    if (candidateUsernames.length > 0) {
      const mentionedHuman = await ctx.prisma.guildMember.findFirst({
        where: {
          guildId,
          userId: { not: opts.senderUserId },
          user: {
            isBot: false,
            username: { in: candidateUsernames },
          },
        },
        select: { userId: true },
      });
      if (mentionedHuman) return null;
    }

    targetBot = resolveChannelBot(opts.channel, enabledBots).bot;
  }

  if (!targetBot || targetBot.userId === opts.senderUserId) return null;
  return targetBot;
}

export async function maybeTriggerMentionedBot(
  ctx: AppContext,
  opts: {
    channel: ChannelDTO;
    senderUserId: string;
    messageId: string;
    content: string;
    replyToId?: string | null;
  },
): Promise<void> {
  const targetBot = await resolveTriggeredBot(ctx, opts);
  if (!targetBot) return;

  const cleanedPrompt =
    opts.content.replace(new RegExp(`@${escapeRegex(targetBot.user.username)}\\b`, 'gi'), '').trim() ||
    'Hello!';

  await invokeBotInChannel(ctx, {
    bot: targetBot,
    channel: opts.channel,
    invokerUserId: opts.senderUserId,
    replyToId: opts.messageId,
    prompt: cleanedPrompt,
  });
}
