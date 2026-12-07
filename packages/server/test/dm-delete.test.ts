import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_MEMBER_PERMISSIONS } from '@guildly/shared';
import { hideOrDeleteDmMessage } from '../src/services/messages';
import { Gateway, Connection } from '../src/gateway/gateway';
import { MemoryBus } from '../src/realtime/bus';
import { MemoryPresence } from '../src/realtime/presence';

describe('DM Per-User Message Deletion & Garbage Collection', () => {
  let tempUploadDir: string;

  beforeEach(async () => {
    tempUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'guildly-dm-delete-'));
  });

  afterEach(async () => {
    await fs.rm(tempUploadDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('only appends acting user to hiddenForUserIds while other participants have not deleted the message', async () => {
    const storageKey = 'dm-shared-file.png';
    const filePath = path.join(tempUploadDir, storageKey);
    await fs.writeFile(filePath, 'image-data');

    const mockUpdate = vi.fn().mockResolvedValue({});
    const mockDelete = vi.fn();
    const mockAttachmentFindMany = vi.fn();
    const mockAttachmentDeleteMany = vi.fn();

    const mockPrisma = {
      message: {
        update: mockUpdate,
        delete: mockDelete,
      },
      attachment: {
        findMany: mockAttachmentFindMany,
        deleteMany: mockAttachmentDeleteMany,
      },
    } as unknown as PrismaClient;

    const result = await hideOrDeleteDmMessage(
      mockPrisma,
      tempUploadDir,
      {
        id: 'msg-dm-1',
        hiddenForUserIds: [],
        metadata: {
          widgets: [
            { id: 'w-1', type: 'attachment', attachmentId: 'att-dm-1', filename: 'photo.png' },
          ],
        },
      },
      ['user-a', 'user-b'],
      'user-a',
    );

    expect(result).toEqual({ hardDeleted: false });
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 'msg-dm-1' },
      data: { hiddenForUserIds: ['user-a'] },
    });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockAttachmentFindMany).not.toHaveBeenCalled();
    expect(mockAttachmentDeleteMany).not.toHaveBeenCalled();

    // Physical attachment stays on disk for user-b
    const exists = await fs.access(filePath).then(() => true).catch(() => false);
    expect(exists).toBe(true);
  });

  it('permanently deletes message row and physical attachments once every participant has deleted it', async () => {
    const storageKey = 'dm-gc-file.pdf';
    const filePath = path.join(tempUploadDir, storageKey);
    await fs.writeFile(filePath, 'pdf-data');

    const mockUpdate = vi.fn();
    const mockDelete = vi.fn().mockResolvedValue({ id: 'msg-dm-2' });
    const mockAttachmentFindMany = vi
      .fn()
      .mockResolvedValue([{ id: 'att-dm-2', storageKey }]);
    const mockAttachmentDeleteMany = vi.fn().mockResolvedValue({ count: 1 });

    const mockPrisma = {
      message: {
        update: mockUpdate,
        delete: mockDelete,
      },
      attachment: {
        findMany: mockAttachmentFindMany,
        deleteMany: mockAttachmentDeleteMany,
      },
    } as unknown as PrismaClient;

    const result = await hideOrDeleteDmMessage(
      mockPrisma,
      tempUploadDir,
      {
        id: 'msg-dm-2',
        hiddenForUserIds: ['user-a', 'user-c'],
        metadata: {
          widgets: [
            { id: 'w-2', type: 'attachment', attachmentId: 'att-dm-2', filename: 'doc.pdf' },
          ],
        },
      },
      ['user-a', 'user-b', 'user-c'],
      'user-b',
    );

    expect(result).toEqual({ hardDeleted: true });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockAttachmentFindMany).toHaveBeenCalledWith({
      where: { id: { in: ['att-dm-2'] } },
      select: { id: true, storageKey: true },
    });
    expect(mockAttachmentDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['att-dm-2'] } },
    });
    expect(mockDelete).toHaveBeenCalledWith({ where: { id: 'msg-dm-2' } });

    // Physical attachment has now been garbage-collected from disk
    const exists = await fs.access(filePath).then(() => true).catch(() => false);
    expect(exists).toBe(false);
  });
});

describe('Gateway DM Message Deletion with Attachments', () => {
  let tempUploadDir: string;
  let bus: MemoryBus;
  let presence: MemoryPresence;
  let gateway: Gateway;

  beforeEach(async () => {
    tempUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'guildly-dm-gw-delete-'));
    bus = new MemoryBus();
    presence = new MemoryPresence();
  });

  afterEach(async () => {
    if (gateway) await gateway.close();
    await bus.close();
    await fs.rm(tempUploadDir, { recursive: true, force: true }).catch(() => undefined);
  });

  function makeGateway(prisma: PrismaClient, participantIds: string[], channelType: 'DM' | 'GROUP_DM' = 'DM') {
    const channelDto = {
      id: 'dm-chan-1',
      categoryId: null,
      name: 'Alice & Bob',
      topic: null,
      type: channelType,
      position: 0,
      isPrivate: true,
      allowAiAgents: false,
      participantIds,
      managerUserIds: [],
    };
    const mockApp = {
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      get: vi.fn(),
    } as any;
    const mockCtx = {
      bus,
      presence,
      prisma,
      config: { uploadDir: tempUploadDir },
      guild: {
        getChannelDTO: vi.fn().mockResolvedValue(channelDto),
        channelAudience: vi.fn().mockReturnValue({
          type: 'channel',
          channelId: channelDto.id,
          channelType: channelDto.type,
          isPrivate: true,
          participantIds,
          managerUserIds: [],
        }),
      },
    } as any;
    gateway = new Gateway(mockApp, mockCtx);
    return { gateway, channelDto };
  }

  function makeConn(userId: string) {
    const sock = {
      readyState: 1,
      OPEN: 1,
      CONNECTING: 0,
      CLOSING: 2,
      CLOSED: 3,
      send: vi.fn(),
      close: vi.fn(),
    } as any;
    const conn = new Connection(sock, undefined, () => {});
    conn.markIdentified(userId, `sess-${userId}`, [], DEFAULT_MEMBER_PERMISSIONS);
    (gateway as any).connections.add(conn);
    return conn;
  }

  it('immediately deletes attachment on disk and DB and broadcasts MESSAGE_DELETE when author deletes own DM message', async () => {
    const storageKey = 'dm-own-upload.png';
    const filePath = path.join(tempUploadDir, storageKey);
    await fs.writeFile(filePath, 'png-bytes');

    const mockMessageDelete = vi.fn().mockResolvedValue({ id: 'msg-own-1' });
    const mockMessageUpdate = vi.fn();
    const mockAttachmentFindMany = vi.fn().mockResolvedValue([{ id: 'att-own-1', storageKey }]);
    const mockAttachmentDeleteMany = vi.fn().mockResolvedValue({ count: 1 });

    const mockPrisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'msg-own-1',
          channelId: 'dm-chan-1',
          authorId: 'user-a',
          hiddenForUserIds: [],
          metadata: {
            widgets: [{ id: 'w-own-1', type: 'attachment', attachmentId: 'att-own-1', filename: 'photo.png' }],
          },
        }),
        delete: mockMessageDelete,
        update: mockMessageUpdate,
      },
      attachment: {
        findMany: mockAttachmentFindMany,
        deleteMany: mockAttachmentDeleteMany,
      },
    } as unknown as PrismaClient;

    makeGateway(mockPrisma, ['user-a', 'user-b'], 'DM');
    const connA = makeConn('user-a');
    const busPublishSpy = vi.spyOn(bus, 'publish');

    await (gateway as any).onMessageDelete(connA, { messageId: 'msg-own-1' });

    expect(mockMessageUpdate).not.toHaveBeenCalled();
    expect(mockAttachmentFindMany).toHaveBeenCalledWith({
      where: { id: { in: ['att-own-1'] } },
      select: { id: true, storageKey: true },
    });
    expect(mockAttachmentDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['att-own-1'] } },
    });
    expect(mockMessageDelete).toHaveBeenCalledWith({ where: { id: 'msg-own-1' } });
    expect(busPublishSpy).toHaveBeenCalledWith({
      op: 'MESSAGE_DELETE',
      d: { channelId: 'dm-chan-1', messageId: 'msg-own-1' },
      audience: expect.objectContaining({ type: 'channel', channelId: 'dm-chan-1' }),
    });

    const exists = await fs.access(filePath).then(() => true).catch(() => false);
    expect(exists).toBe(false);
  });

  it('keeps upload on disk and only hides message for acting user when deleting a peer DM message', async () => {
    const storageKey = 'dm-peer-upload.png';
    const filePath = path.join(tempUploadDir, storageKey);
    await fs.writeFile(filePath, 'peer-png-bytes');

    const mockMessageDelete = vi.fn();
    const mockMessageUpdate = vi.fn().mockResolvedValue({});
    const mockAttachmentFindMany = vi.fn();
    const mockAttachmentDeleteMany = vi.fn();

    const mockPrisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'msg-peer-1',
          channelId: 'dm-chan-1',
          authorId: 'user-b',
          hiddenForUserIds: [],
          metadata: {
            widgets: [{ id: 'w-peer-1', type: 'attachment', attachmentId: 'att-peer-1', filename: 'peer.png' }],
          },
        }),
        delete: mockMessageDelete,
        update: mockMessageUpdate,
      },
      attachment: {
        findMany: mockAttachmentFindMany,
        deleteMany: mockAttachmentDeleteMany,
      },
    } as unknown as PrismaClient;

    makeGateway(mockPrisma, ['user-a', 'user-b'], 'GROUP_DM');
    const connA = makeConn('user-a');
    const busPublishSpy = vi.spyOn(bus, 'publish');

    await (gateway as any).onMessageDelete(connA, { messageId: 'msg-peer-1' });

    expect(mockMessageUpdate).toHaveBeenCalledWith({
      where: { id: 'msg-peer-1' },
      data: { hiddenForUserIds: ['user-a'] },
    });
    expect(mockMessageDelete).not.toHaveBeenCalled();
    expect(mockAttachmentFindMany).not.toHaveBeenCalled();
    expect(mockAttachmentDeleteMany).not.toHaveBeenCalled();
    expect(busPublishSpy).toHaveBeenCalledWith({
      op: 'MESSAGE_DELETE',
      d: { channelId: 'dm-chan-1', messageId: 'msg-peer-1' },
      audience: { type: 'user', userId: 'user-a' },
    });

    const exists = await fs.access(filePath).then(() => true).catch(() => false);
    expect(exists).toBe(true);
  });
});
