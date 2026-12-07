import type { Prisma, PrismaClient } from '@prisma/client';
import type { MessageDTO } from '@guildly/shared';
import { toMessageDTO } from './serializers';
import { deleteAttachmentsForMessages } from './attachments';

export const MESSAGE_INCLUDE = {
  author: true,
  replyTo: {
    select: {
      id: true,
      content: true,
      author: true,
      hiddenForUserIds: true,
      createdAt: true,
    },
  },
  reactions: {
    select: {
      emoji: true,
      userId: true,
    },
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

export async function getMessageById(prisma: PrismaClient, messageId: string): Promise<MessageDTO | null> {
  const row = await prisma.message.findUnique({
    where: { id: messageId },
    include: MESSAGE_INCLUDE,
  });
  return row ? toMessageDTO(row) : null;
}

export async function createMessage(
  prisma: PrismaClient,
  input: {
    channelId: string;
    authorId: string;
    content: string;
    replyToId?: string | null;
    metadata?: Prisma.InputJsonValue;
  },
): Promise<MessageDTO> {
  let validReplyId: string | null = null;
  if (input.replyToId) {
    const parent = await prisma.message.findUnique({
      where: { id: input.replyToId },
      select: { id: true, channelId: true },
    });
    if (parent && parent.channelId === input.channelId) {
      validReplyId = parent.id;
    }
  }

  const message = await prisma.message.create({
    data: {
      channelId: input.channelId,
      authorId: input.authorId,
      content: input.content,
      replyToId: validReplyId,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    },
    include: MESSAGE_INCLUDE,
  });
  return toMessageDTO(message);
}

export async function updateMessageContent(
  prisma: PrismaClient,
  messageId: string,
  content: string,
): Promise<MessageDTO> {
  const updated = await prisma.message.update({
    where: { id: messageId },
    data: { content, isEdited: true },
    include: MESSAGE_INCLUDE,
  });
  return toMessageDTO(updated);
}

export async function updateMessagePayload(
  prisma: PrismaClient | Prisma.TransactionClient,
  messageId: string,
  data: { content?: string; metadata?: Prisma.InputJsonValue; isEdited?: boolean },
): Promise<MessageDTO> {
  const updated = await prisma.message.update({
    where: { id: messageId },
    data: {
      ...(data.content !== undefined ? { content: data.content } : {}),
      ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
      ...(data.isEdited !== undefined ? { isEdited: data.isEdited } : {}),
    },
    include: MESSAGE_INCLUDE,
  });
  return toMessageDTO(updated);
}

export async function setMessagePinned(
  prisma: PrismaClient,
  messageId: string,
  isPinned: boolean,
): Promise<MessageDTO> {
  const updated = await prisma.message.update({
    where: { id: messageId },
    data: { isPinned },
    include: MESSAGE_INCLUDE,
  });
  return toMessageDTO(updated);
}

export async function toggleMessageReaction(
  prisma: PrismaClient,
  input: { messageId: string; userId: string; emoji: string },
): Promise<MessageDTO> {
  const where = {
    messageId_userId_emoji: {
      messageId: input.messageId,
      userId: input.userId,
      emoji: input.emoji,
    },
  };
  const existing = await prisma.messageReaction.findUnique({ where });
  if (existing) {
    await prisma.messageReaction.delete({ where: { id: existing.id } });
  } else {
    await prisma.messageReaction.create({ data: input });
  }
  const refreshed = await prisma.message.findUniqueOrThrow({
    where: { id: input.messageId },
    include: MESSAGE_INCLUDE,
  });
  return toMessageDTO(refreshed);
}

/** Newest-first page from the DB, returned oldest-first for rendering. */
export async function listMessages(
  prisma: PrismaClient,
  channelId: string,
  opts: { before?: string; limit: number; viewerUserId?: string; clearedAt?: Date | null },
): Promise<MessageDTO[]> {
  let cursorDate: Date | undefined;
  if (opts.before) {
    const pivot = await prisma.message.findUnique({
      where: { id: opts.before },
      select: { createdAt: true, channelId: true },
    });
    if (pivot && pivot.channelId === channelId) cursorDate = pivot.createdAt;
  }
  const createdAtFilter: Prisma.DateTimeFilter = {
    ...(cursorDate ? { lt: cursorDate } : {}),
    ...(opts.clearedAt ? { gt: opts.clearedAt } : {}),
  };
  const rows = await prisma.message.findMany({
    where: {
      channelId,
      ...(Object.keys(createdAtFilter).length > 0 ? { createdAt: createdAtFilter } : {}),
      ...(opts.viewerUserId ? { NOT: { hiddenForUserIds: { has: opts.viewerUserId } } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: opts.limit,
    include: MESSAGE_INCLUDE,
  });
  const viewer = { userId: opts.viewerUserId, clearedAt: opts.clearedAt };
  return rows.reverse().map((row) => toMessageDTO(row, viewer));
}

export async function listPinnedMessages(
  prisma: PrismaClient,
  channelId: string,
  opts?: { viewerUserId?: string; clearedAt?: Date | null },
): Promise<MessageDTO[]> {
  const rows = await prisma.message.findMany({
    where: {
      channelId,
      isPinned: true,
      ...(opts?.clearedAt ? { createdAt: { gt: opts.clearedAt } } : {}),
      ...(opts?.viewerUserId ? { NOT: { hiddenForUserIds: { has: opts.viewerUserId } } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: MESSAGE_INCLUDE,
  });
  const viewer = { userId: opts?.viewerUserId, clearedAt: opts?.clearedAt };
  return rows.map((row) => toMessageDTO(row, viewer));
}

export async function searchAccessibleMessages(
  prisma: PrismaClient,
  opts: {
    channelIds: string[];
    query: string;
    limit: number;
    viewerUserId?: string;
    clearedAtByChannelId?: Map<string, Date>;
  },
): Promise<MessageDTO[]> {
  if (opts.channelIds.length === 0) return [];
  const rows = await prisma.message.findMany({
    where: {
      channelId: { in: opts.channelIds },
      content: { contains: opts.query, mode: 'insensitive' },
      ...(opts.viewerUserId ? { NOT: { hiddenForUserIds: { has: opts.viewerUserId } } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: opts.limit,
    include: MESSAGE_INCLUDE,
  });
  return rows
    .filter((row) => {
      const clearedAt = opts.clearedAtByChannelId?.get(row.channelId);
      return !clearedAt || row.createdAt > clearedAt;
    })
    .map((row) =>
      toMessageDTO(row, {
        userId: opts.viewerUserId,
        clearedAt: opts.clearedAtByChannelId?.get(row.channelId) ?? null,
      }),
    );
}

/**
 * Hides a DM/Group DM message for a single participant, or permanently deletes
 * the message and its attachments once every participant has deleted it.
 */
export async function hideOrDeleteDmMessage(
  prisma: PrismaClient,
  uploadDir: string,
  msg: { id: string; metadata?: unknown; hiddenForUserIds?: string[] },
  participantIds: string[],
  userId: string,
): Promise<{ hardDeleted: boolean }> {
  const nextHidden = Array.from(new Set([...(msg.hiddenForUserIds ?? []), userId]));
  if (participantIds.length > 0 && participantIds.every((pid) => nextHidden.includes(pid))) {
    await deleteAttachmentsForMessages(prisma, uploadDir, [msg]);
    await prisma.message.delete({ where: { id: msg.id } });
    return { hardDeleted: true };
  }

  await prisma.message.update({
    where: { id: msg.id },
    data: { hiddenForUserIds: nextHidden },
  });
  return { hardDeleted: false };
}

/**
 * Purges the most recent N messages in a channel, optionally filtered by author user ID.
 * Returns the IDs of the deleted messages.
 */
export async function purgeMessages(
  prisma: PrismaClient,
  opts: {
    channelId: string;
    count: number;
    userId?: string;
    uploadDir?: string;
  },
): Promise<string[]> {
  const { channelId, count, userId, uploadDir } = opts;
  const clampedCount = Math.min(Math.max(count, 1), 100);

  const targets = await prisma.message.findMany({
    where: {
      channelId,
      ...(userId ? { authorId: userId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: clampedCount,
    select: uploadDir ? { id: true, metadata: true } : { id: true },
  });

  if (targets.length === 0) return [];

  if (uploadDir) {
    await deleteAttachmentsForMessages(
      prisma,
      uploadDir,
      targets as Array<{ id: string; metadata?: unknown }>,
    );
  }

  const messageIds = targets.map((t) => t.id);

  await prisma.message.deleteMany({
    where: { id: { in: messageIds } },
  });

  return messageIds;
}
