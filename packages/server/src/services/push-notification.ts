import webpush from 'web-push';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { safeHttpUrl } from '@guildly/shared';
import { validateHostSafety } from './unfurler/ssrf-guard';

export interface PushPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  data?: Record<string, unknown>;
  tag?: string;
}

export class PushNotificationService {
  private publicKey: string | null = null;
  private privateKey: string | null = null;
  private initialized = false;
  private readonly dispatchedMessageIds = new Set<string>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly log?: FastifyBaseLogger,
    private readonly configSubject: string = 'mailto:admin@guildly.local',
    private readonly configPublicKey?: string,
    private readonly configPrivateKey?: string,
    private readonly redis?: Redis,
  ) {}

  /**
   * Claims exclusive push-dispatch ownership for a message across gateway instances.
   */
  async acquireMessageDispatchLock(messageId: string): Promise<boolean> {
    if (this.redis) {
      try {
        const res = await this.redis.set(`guildly:push:msg:${messageId}`, '1', 'EX', 60, 'NX');
        return res === 'OK';
      } catch (err) {
        this.log?.warn({ err, messageId }, 'Redis push deduplication failed; falling back to local cache');
      }
    }
    if (this.dispatchedMessageIds.has(messageId)) return false;
    this.dispatchedMessageIds.add(messageId);
    if (this.dispatchedMessageIds.size > 2000) {
      const oldest = this.dispatchedMessageIds.values().next().value;
      if (oldest) this.dispatchedMessageIds.delete(oldest);
    }
    return true;
  }

  async init(): Promise<void> {
    let pubKey = this.configPublicKey || this.publicKey;
    let privKey = this.configPrivateKey || this.privateKey;

    const guild = await this.prisma.guild.findFirst({
      select: { id: true, vapidPublicKey: true, vapidPrivateKey: true },
    });

    if (guild?.vapidPublicKey && guild.vapidPrivateKey) {
      pubKey = guild.vapidPublicKey;
      privKey = guild.vapidPrivateKey;
    } else if (guild) {
      if (!pubKey || !privKey) {
        const generated = webpush.generateVAPIDKeys();
        pubKey = generated.publicKey;
        privKey = generated.privateKey;
      }
      await this.prisma.guild.update({
        where: { id: guild.id },
        data: { vapidPublicKey: pubKey, vapidPrivateKey: privKey },
      });
      this.log?.info('Persisted sovereign VAPID keypair to Guild');
    } else if (!pubKey || !privKey) {
      const generated = webpush.generateVAPIDKeys();
      pubKey = generated.publicKey;
      privKey = generated.privateKey;
    }

    if (pubKey && privKey) {
      try {
        webpush.setVapidDetails(this.configSubject, pubKey, privKey);
        this.publicKey = pubKey;
        this.privateKey = privKey;
        this.initialized = true;
        this.log?.info('VAPID Web Push notification service initialized');
      } catch (err) {
        this.log?.warn({ err }, 'Failed to set VAPID details for Web Push');
      }
    }
  }

  async getPublicKey(): Promise<string | null> {
    if (!this.publicKey) {
      await this.init();
    }
    return this.publicKey;
  }

  async subscribe(
    userId: string,
    input: { endpoint: string; keys: { p256dh: string; auth: string }; userAgent?: string },
  ): Promise<void> {
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      create: {
        userId,
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: input.userAgent ?? null,
      },
      update: {
        userId,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: input.userAgent ?? null,
      },
    });
  }

  async unsubscribe(userId: string, endpoint?: string): Promise<void> {
    await this.prisma.pushSubscription.deleteMany({
      where: endpoint ? { endpoint, userId } : { userId },
    });
  }

  async sendToUser(userId: string, payload: PushPayload): Promise<void> {
    if (!this.initialized) return;

    // Check if the user has muted the guild
    const member = await this.prisma.guildMember.findFirst({
      where: { userId },
      select: { notificationsMuted: true },
    });
    if (member?.notificationsMuted) return;

    const subscriptions = await this.prisma.pushSubscription.findMany({
      where: { userId },
    });
    if (subscriptions.length === 0) return;

    const payloadString = JSON.stringify({
      title: payload.title,
      body: payload.body,
      icon: payload.icon ?? '/icons/icon-192.png',
      badge: payload.badge ?? '/icons/icon-192.png',
      data: payload.data ?? { url: '/' },
      tag: payload.tag ?? 'guildly-alert',
    });

    await Promise.allSettled(
      subscriptions.map(async (sub) => {
        const safeEndpoint = safeHttpUrl(sub.endpoint, { httpsOnly: true });
        if (!safeEndpoint) {
          this.log?.warn({ userId, subId: sub.id }, 'Skipped Web Push delivery for non-HTTPS endpoint');
          return;
        }
        const endpointHost = new URL(safeEndpoint).hostname;
        if (!(await validateHostSafety(endpointHost))) {
          this.log?.warn({ userId, subId: sub.id }, 'Blocked Web Push delivery to unsafe endpoint host');
          return;
        }

        try {
          await webpush.sendNotification(
            {
              endpoint: safeEndpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payloadString,
          );
        } catch (err: unknown) {
          const status = (err as { statusCode?: number })?.statusCode;
          // If subscription is expired or uninstalled (404/410), delete it
          if (status === 404 || status === 410) {
            await this.prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
          } else {
            this.log?.warn({ err, userId }, 'Failed to deliver Web Push notification');
          }
        }
      }),
    );
  }

  async sendToUsers(userIds: string[], payload: PushPayload): Promise<void> {
    const uniqueIds = Array.from(new Set(userIds));
    await Promise.allSettled(uniqueIds.map((id) => this.sendToUser(id, payload)));
  }
}
