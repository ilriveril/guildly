import { randomUUID } from 'node:crypto';
import { rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { extractMessageWidgets, type AttachmentWidgetPayload } from '@guildly/shared';

/**
 * Builds an organized relative storage key under `uploadDir` separated by
 * guild channels (`channels/<channelId>/...`) and DMs (`dms/<channelId>/...`).
 */
export function buildAttachmentStorageKey(
  channelType: string,
  channelId: string,
  ext: string,
): string {
  const bucket = channelType === 'DM' || channelType === 'GROUP_DM' ? 'dms' : 'channels';
  const safeChannelId = path.basename(channelId);
  const normalizedExt = ext ? (ext.startsWith('.') ? ext : `.${ext}`) : '';
  return `${bucket}/${safeChannelId}/${randomUUID()}${normalizedExt}`;
}

/**
 * Safely resolves an attachment's `storageKey` inside `uploadDir`, supporting both
 * organized subfolder keys (`channels/<id>/...`, `dms/<id>/...`) and legacy root keys.
 */
export function resolveAttachmentPath(uploadDir: string, storageKey: string): string {
  const resolvedUploadDir = path.resolve(uploadDir);
  const cleaned = storageKey.replace(/\0/g, '').replace(/^[/\\]+/, '');
  if (!cleaned) {
    throw new Error('Invalid attachment storage key');
  }
  const normalized = path.normalize(cleaned);
  const resolvedTarget = path.resolve(resolvedUploadDir, normalized);
  if (!resolvedTarget.startsWith(resolvedUploadDir + path.sep)) {
    throw new Error('Invalid attachment storage key');
  }
  return resolvedTarget;
}

async function unlinkAttachmentFiles(
  uploadDir: string,
  records: Array<{ storageKey: string }>,
): Promise<void> {
  const resolvedUploadDir = path.resolve(uploadDir);
  const parentDirs = new Set<string>();

  await Promise.all(
    records.map(async (att) => {
      try {
        const filePath = resolveAttachmentPath(resolvedUploadDir, att.storageKey);
        const parentDir = path.dirname(filePath);
        if (parentDir !== resolvedUploadDir) {
          parentDirs.add(parentDir);
        }
        await unlink(filePath);
      } catch {
        // File may already have been unlinked or missing on disk
      }
    }),
  );

  // Prune now-empty per-channel / per-DM subdirectories cleanly
  await Promise.all(
    Array.from(parentDirs).map((dir) => rmdir(dir).catch(() => undefined)),
  );
}

/**
 * Permanently deletes physical attachment files from disk and removes
 * their metadata records from the database.
 */
export async function deleteAttachmentsByIds(
  prisma: PrismaClient,
  uploadDir: string,
  attachmentIds: string[],
): Promise<number> {
  if (!attachmentIds || attachmentIds.length === 0) return 0;

  // 1. Fetch matching attachment records to get storage keys
  const records = await prisma.attachment.findMany({
    where: { id: { in: attachmentIds } },
    select: { id: true, storageKey: true },
  });

  if (records.length === 0) return 0;

  // 2. Unlink physical files on disk
  await unlinkAttachmentFiles(uploadDir, records);

  // 3. Remove attachment rows from database
  const result = await prisma.attachment.deleteMany({
    where: { id: { in: records.map((r) => r.id) } },
  });

  return result.count;
}

/**
 * Permanently deletes a single attachment by ID from disk and database.
 */
export async function deleteAttachment(
  prisma: PrismaClient,
  uploadDir: string,
  attachmentId: string,
): Promise<boolean> {
  const count = await deleteAttachmentsByIds(prisma, uploadDir, [attachmentId]);
  return count > 0;
}

/**
 * Extracts all attachment widgets from messages and permanently deletes their
 * physical files from disk and database records.
 */
export async function deleteAttachmentsForMessages(
  prisma: PrismaClient,
  uploadDir: string,
  messages: Array<{ metadata?: unknown }>,
): Promise<number> {
  const attachmentIds: string[] = [];

  for (const msg of messages) {
    if (!msg.metadata) continue;
    const widgets = extractMessageWidgets(msg.metadata);
    for (const w of widgets) {
      if (w.type === 'attachment' && (w as AttachmentWidgetPayload).attachmentId) {
        attachmentIds.push((w as AttachmentWidgetPayload).attachmentId);
      }
    }
  }

  if (attachmentIds.length === 0) return 0;
  return deleteAttachmentsByIds(prisma, uploadDir, attachmentIds);
}

/**
 * Permanently unlinks all attachment files for a given channel and deletes the DB records.
 * Call this before deleting a channel so physical files aren't orphaned by database cascade.
 */
export async function deleteAttachmentsForChannel(
  prisma: PrismaClient,
  uploadDir: string,
  channelId: string,
): Promise<number> {
  const records = await prisma.attachment.findMany({
    where: { channelId },
    select: { id: true, storageKey: true },
  });

  if (records.length === 0) return 0;

  await unlinkAttachmentFiles(uploadDir, records);

  const result = await prisma.attachment.deleteMany({
    where: { id: { in: records.map((r) => r.id) } },
  });

  return result.count;
}
