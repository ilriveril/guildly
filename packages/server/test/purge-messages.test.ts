import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { purgeMessages } from '../src/services/messages';

describe('Message Purge & Deleted Bot Handling', () => {
  describe('purgeMessages service', () => {
    it('deletes the requested count of messages and returns their IDs', async () => {
      const mockFindMany = vi.fn().mockResolvedValue([
        { id: 'msg-1' },
        { id: 'msg-2' },
        { id: 'msg-3' },
      ]);
      const mockDeleteMany = vi.fn().mockResolvedValue({ count: 3 });

      const mockPrisma = {
        message: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      const result = await purgeMessages(mockPrisma, {
        channelId: 'chan-123',
        count: 3,
      });

      expect(result).toEqual(['msg-1', 'msg-2', 'msg-3']);
      expect(mockFindMany).toHaveBeenCalledWith({
        where: { channelId: 'chan-123' },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: { id: true },
      });
      expect(mockDeleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['msg-1', 'msg-2', 'msg-3'] } },
      });
    });

    it('filters by author userId when provided', async () => {
      const mockFindMany = vi.fn().mockResolvedValue([{ id: 'bot-msg-1' }]);
      const mockDeleteMany = vi.fn().mockResolvedValue({ count: 1 });

      const mockPrisma = {
        message: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      const result = await purgeMessages(mockPrisma, {
        channelId: 'chan-123',
        count: 10,
        userId: 'user-bot-456',
      });

      expect(result).toEqual(['bot-msg-1']);
      expect(mockFindMany).toHaveBeenCalledWith({
        where: { channelId: 'chan-123', authorId: 'user-bot-456' },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true },
      });
    });

    it('clamps count between 1 and 100', async () => {
      const mockFindMany = vi.fn().mockResolvedValue([]);
      const mockDeleteMany = vi.fn().mockResolvedValue({ count: 0 });

      const mockPrisma = {
        message: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      await purgeMessages(mockPrisma, {
        channelId: 'chan-123',
        count: 500,
      });
      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 100 }),
      );

      await purgeMessages(mockPrisma, {
        channelId: 'chan-123',
        count: -10,
      });
      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 1 }),
      );
    });

    it('returns empty array without calling deleteMany when no messages match', async () => {
      const mockFindMany = vi.fn().mockResolvedValue([]);
      const mockDeleteMany = vi.fn();

      const mockPrisma = {
        message: {
          findMany: mockFindMany,
          deleteMany: mockDeleteMany,
        },
      } as unknown as PrismaClient;

      const result = await purgeMessages(mockPrisma, {
        channelId: 'chan-123',
        count: 10,
      });

      expect(result).toEqual([]);
      expect(mockDeleteMany).not.toHaveBeenCalled();
    });
  });
});
