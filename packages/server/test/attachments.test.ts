import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { uploadAttachmentSchema } from '@guildly/shared';
import {
  buildAttachmentStorageKey,
  resolveAttachmentPath,
  deleteAttachmentsByIds,
  deleteAttachment,
  deleteAttachmentsForMessages,
  deleteAttachmentsForChannel,
} from '../src/services/attachments';
import { purgeMessages } from '../src/services/messages';

describe('Attachment Permanent Deletion Service', () => {
  let tempUploadDir: string;

  beforeEach(async () => {
    tempUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'guildly-test-uploads-'));
  });

  afterEach(async () => {
    await fs.rm(tempUploadDir, { recursive: true, force: true }).catch(() => undefined);
  });

  describe('deleteAttachmentsByIds', () => {
    it('returns 0 when given an empty list of IDs', async () => {
      const mockPrisma = {
        attachment: {
          findMany: vi.fn(),
          deleteMany: vi.fn(),
        },
      } as unknown as PrismaClient;

      const deleted = await deleteAttachmentsByIds(mockPrisma, tempUploadDir, []);
      expect(deleted).toBe(0);
      expect(mockPrisma.attachment.findMany).not.toHaveBeenCalled();
    });

    it('permanently unlinks file on disk and removes record from database', async () => {
      const storageKey = 'test-file-1.png';
      const diskFilePath = path.join(tempUploadDir, storageKey);
      await fs.writeFile(diskFilePath, 'image bytes');

      // Verify file exists
      const existsBefore = await fs
        .access(diskFilePath)
        .then(() => true)
        .catch(() => false);
      expect(existsBefore).toBe(true);

      const mockFindMany = vi.fn().mockResolvedValue([
        { id: 'att-1', storageKey },
      ]);
      const mockDeleteMany = vi.fn().mockResolvedValue({ count: 1 });

      const mockPrisma = {
        attachment: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      const count = await deleteAttachmentsByIds(mockPrisma, tempUploadDir, ['att-1']);

      expect(count).toBe(1);
      expect(mockFindMany).toHaveBeenCalledWith({
        where: { id: { in: ['att-1'] } },
        select: { id: true, storageKey: true },
      });
      expect(mockDeleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['att-1'] } },
      });

      // Verify physical file was removed from disk
      const existsAfter = await fs
        .access(diskFilePath)
        .then(() => true)
        .catch(() => false);
      expect(existsAfter).toBe(false);
    });

    it('gracefully handles files that were already missing from disk', async () => {
      const mockFindMany = vi.fn().mockResolvedValue([
        { id: 'att-missing', storageKey: 'does-not-exist.png' },
      ]);
      const mockDeleteMany = vi.fn().mockResolvedValue({ count: 1 });

      const mockPrisma = {
        attachment: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      const count = await deleteAttachmentsByIds(mockPrisma, tempUploadDir, ['att-missing']);
      expect(count).toBe(1);
    });
  });

  describe('deleteAttachment', () => {
    it('returns true when an attachment was found and deleted', async () => {
      const mockPrisma = {
        attachment: {
          findMany: vi.fn().mockResolvedValue([{ id: 'att-1', storageKey: 'k1.txt' }]),
          deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
      } as unknown as PrismaClient;

      const res = await deleteAttachment(mockPrisma, tempUploadDir, 'att-1');
      expect(res).toBe(true);
    });

    it('returns false when attachment ID is not in DB', async () => {
      const mockPrisma = {
        attachment: {
          findMany: vi.fn().mockResolvedValue([]),
          deleteMany: vi.fn(),
        },
      } as unknown as PrismaClient;

      const res = await deleteAttachment(mockPrisma, tempUploadDir, 'unknown');
      expect(res).toBe(false);
    });
  });

  describe('deleteAttachmentsForMessages', () => {
    it('extracts attachment widgets from metadata and removes them from disk', async () => {
      const file1 = 'att-uuid-1.pdf';
      const file2 = 'att-uuid-2.png';
      await fs.writeFile(path.join(tempUploadDir, file1), 'pdf');
      await fs.writeFile(path.join(tempUploadDir, file2), 'png');

      const mockFindMany = vi.fn().mockResolvedValue([
        { id: 'att-1', storageKey: file1 },
        { id: 'att-2', storageKey: file2 },
      ]);
      const mockDeleteMany = vi.fn().mockResolvedValue({ count: 2 });

      const mockPrisma = {
        attachment: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      const messages = [
        {
          metadata: {
            widgets: [
              {
                id: 'w-1',
                type: 'attachment',
                attachmentId: 'att-1',
                filename: 'doc.pdf',
              },
            ],
          },
        },
        {
          // Message with non-attachment widget
          metadata: {
            widgets: [
              { id: 'w-poll', type: 'poll', question: 'Favorite color?' },
            ],
          },
        },
        {
          // Message with second attachment
          metadata: {
            widgets: [
              {
                id: 'w-2',
                type: 'attachment',
                attachmentId: 'att-2',
                filename: 'photo.png',
              },
            ],
          },
        },
        {
          // Message without metadata
          metadata: null,
        },
      ];

      const count = await deleteAttachmentsForMessages(mockPrisma, tempUploadDir, messages);
      expect(count).toBe(2);

      // Verify both files unlinked from disk
      const file1Exists = await fs.access(path.join(tempUploadDir, file1)).then(() => true).catch(() => false);
      const file2Exists = await fs.access(path.join(tempUploadDir, file2)).then(() => true).catch(() => false);
      expect(file1Exists).toBe(false);
      expect(file2Exists).toBe(false);
    });
  });

  describe('deleteAttachmentsForChannel', () => {
    it('unlinks all files in the channel and deletes attachment rows', async () => {
      const f1 = 'chan-file1.jpg';
      const f2 = 'chan-file2.jpg';
      await fs.writeFile(path.join(tempUploadDir, f1), 'bytes1');
      await fs.writeFile(path.join(tempUploadDir, f2), 'bytes2');

      const mockFindMany = vi.fn().mockResolvedValue([
        { id: 'att-c1', storageKey: f1 },
        { id: 'att-c2', storageKey: f2 },
      ]);
      const mockDeleteMany = vi.fn().mockResolvedValue({ count: 2 });

      const mockPrisma = {
        attachment: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      const count = await deleteAttachmentsForChannel(mockPrisma, tempUploadDir, 'channel-1');
      expect(count).toBe(2);
      expect(mockFindMany).toHaveBeenCalledWith({
        where: { channelId: 'channel-1' },
        select: { id: true, storageKey: true },
      });

      const f1Exists = await fs.access(path.join(tempUploadDir, f1)).then(() => true).catch(() => false);
      const f2Exists = await fs.access(path.join(tempUploadDir, f2)).then(() => true).catch(() => false);
      expect(f1Exists).toBe(false);
      expect(f2Exists).toBe(false);
    });
  });

  describe('purgeMessages with attachments', () => {
    it('purges messages and cleans up their attachments on disk when uploadDir is supplied', async () => {
      const f1 = 'purge-file.png';
      await fs.writeFile(path.join(tempUploadDir, f1), 'purge me');

      const mockFindManyMessages = vi.fn().mockResolvedValue([
        {
          id: 'msg-with-att',
          metadata: {
            widgets: [
              { id: 'w1', type: 'attachment', attachmentId: 'att-purge', filename: 'file.png' },
            ],
          },
        },
      ]);
      const mockDeleteManyMessages = vi.fn().mockResolvedValue({ count: 1 });

      const mockFindManyAttachments = vi.fn().mockResolvedValue([
        { id: 'att-purge', storageKey: f1 },
      ]);
      const mockDeleteManyAttachments = vi.fn().mockResolvedValue({ count: 1 });

      const mockPrisma = {
        message: {
          findMany: mockFindManyMessages,
          deleteMany: mockDeleteManyMessages,
        },
        attachment: {
          findMany: mockFindManyAttachments,
          deleteMany: mockDeleteManyAttachments,
        },
      } as unknown as PrismaClient;

      const result = await purgeMessages(
        mockPrisma,
        { channelId: 'chan-purge', count: 5, uploadDir: tempUploadDir },
      );

      expect(result).toEqual(['msg-with-att']);
      expect(mockFindManyAttachments).toHaveBeenCalledWith({
        where: { id: { in: ['att-purge'] } },
        select: { id: true, storageKey: true },
      });
      expect(mockDeleteManyAttachments).toHaveBeenCalled();

      // File on disk must be unlinked
      const fileExists = await fs.access(path.join(tempUploadDir, f1)).then(() => true).catch(() => false);
      expect(fileExists).toBe(false);
    });
  });

  describe('organized attachment storage keys & arbitrary MIME types', () => {
    it('places guild channel attachments under channels/<channelId>/ and DM attachments under dms/<channelId>/', () => {
      const channelKey = buildAttachmentStorageKey('TEXT', 'chan-123', '.exe');
      const dmKey = buildAttachmentStorageKey('DM', 'dm-456', '.png');
      const groupDmKey = buildAttachmentStorageKey('GROUP_DM', 'gdm-789', '.zip');

      expect(channelKey).toMatch(/^channels\/chan-123\/[a-f0-9-]+\.exe$/);
      expect(dmKey).toMatch(/^dms\/dm-456\/[a-f0-9-]+\.png$/);
      expect(groupDmKey).toMatch(/^dms\/gdm-789\/[a-f0-9-]+\.zip$/);
    });

    it('resolves organized and legacy root keys safely and rejects path traversal', () => {
      const resolvedChannel = resolveAttachmentPath(tempUploadDir, 'channels/chan-1/setup.exe');
      expect(resolvedChannel).toBe(path.resolve(tempUploadDir, 'channels', 'chan-1', 'setup.exe'));

      const resolvedLegacy = resolveAttachmentPath(tempUploadDir, 'legacy-file.png');
      expect(resolvedLegacy).toBe(path.resolve(tempUploadDir, 'legacy-file.png'));

      expect(() => resolveAttachmentPath(tempUploadDir, '../outside.txt')).toThrow();
      expect(() => resolveAttachmentPath(tempUploadDir, 'channels/../../outside.txt')).toThrow();
      expect(() => resolveAttachmentPath(tempUploadDir, '')).toThrow();
    });

    it('deletes attachments inside organized channel/DM subdirectories and prunes empty directories', async () => {
      const storageKey = 'dms/dm-clean-1/installer.exe';
      const diskFilePath = resolveAttachmentPath(tempUploadDir, storageKey);
      await fs.mkdir(path.dirname(diskFilePath), { recursive: true });
      await fs.writeFile(diskFilePath, 'MZ-binary');

      const mockPrisma = {
        attachment: {
          findMany: vi.fn().mockResolvedValue([{ id: 'att-sub-1', storageKey }]),
          deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
      } as unknown as PrismaClient;

      const count = await deleteAttachmentsByIds(mockPrisma, tempUploadDir, ['att-sub-1']);
      expect(count).toBe(1);

      const fileExists = await fs.access(diskFilePath).then(() => true).catch(() => false);
      const dirExists = await fs.access(path.dirname(diskFilePath)).then(() => true).catch(() => false);
      expect(fileExists).toBe(false);
      expect(dirExists).toBe(false);
    });

    it('accepts arbitrary binary/executable MIME types in uploadAttachmentSchema', () => {
      for (const mimeType of [
        'application/vnd.microsoft.portable-executable',
        'application/x-msdownload',
        'application/octet-stream',
        'application/x-7z-compressed',
        'text/csv',
      ]) {
        const res = uploadAttachmentSchema.safeParse({
          filename: 'installer.exe',
          mimeType,
          dataBase64: Buffer.from('MZ').toString('base64'),
        });
        expect(res.success).toBe(true);
      }

      expect(
        uploadAttachmentSchema.safeParse({
          filename: 'bad.exe',
          mimeType: 'not a valid mime',
          dataBase64: Buffer.from('MZ').toString('base64'),
        }).success,
      ).toBe(false);
    });
  });
});
