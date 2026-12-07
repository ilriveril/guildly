import { EventEmitter } from 'node:events';
import type { Redis } from 'ioredis';
import type { ChannelPermissionOverwriteDTO, ServerOp, ServerPayloads } from '@guildly/shared';

/** Who should receive a broadcast event. */
export type Audience =
  | { type: 'all' }
  | { type: 'user'; userId: string }
  | { type: 'users'; userIds: string[] }
  /** Everyone allowed to view the channel or DM. */
  | {
      type: 'channel';
      channelId: string;
      channelType?: string;
      isPrivate: boolean;
      participantIds?: string[];
      managerUserIds?: string[];
      permissionOverwrites?: ChannelPermissionOverwriteDTO[];
      /** When true, VOICE_STAGE recipients must also hold CONNECT_VOICE (for room chat & whiteboard). */
      requireVoiceConnect?: boolean;
    };

export type BusEvent = {
  [K in ServerOp]: { op: K; d: ServerPayloads[K]; audience: Audience };
}[ServerOp];

export type BusHandler = (event: BusEvent) => void;

/**
 * Fan-out bus between the API/AI workers and gateway connections.
 * Redis-backed in production; in-process for single-node dev/test.
 */
export interface EventBus {
  readonly kind: 'memory' | 'redis';
  publish(event: BusEvent): Promise<void>;
  subscribe(handler: BusHandler): () => void;
  close(): Promise<void>;
}

export class MemoryBus implements EventBus {
  readonly kind = 'memory' as const;
  private emitter = new EventEmitter().setMaxListeners(0);

  async publish(event: BusEvent): Promise<void> {
    // Dispatch asynchronously to mirror Redis semantics.
    queueMicrotask(() => this.emitter.emit('event', event));
  }

  subscribe(handler: BusHandler): () => void {
    this.emitter.on('event', handler);
    return () => this.emitter.off('event', handler);
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

const CHANNEL = 'guildly:events';

export class RedisBus implements EventBus {
  readonly kind = 'redis' as const;
  private handlers = new Set<BusHandler>();
  private ready: Promise<unknown>;

  constructor(
    private pub: Redis,
    private sub: Redis,
  ) {
    this.ready = this.sub.subscribe(CHANNEL);
    this.sub.on('message', (channel, raw) => {
      if (channel !== CHANNEL) return;
      let event: BusEvent;
      try {
        event = JSON.parse(raw) as BusEvent;
      } catch {
        return;
      }
      for (const h of this.handlers) h(event);
    });
  }

  async publish(event: BusEvent): Promise<void> {
    await this.ready;
    await this.pub.publish(CHANNEL, JSON.stringify(event));
  }

  subscribe(handler: BusHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async close(): Promise<void> {
    this.handlers.clear();
    await this.sub.unsubscribe(CHANNEL).catch(() => undefined);
  }
}
