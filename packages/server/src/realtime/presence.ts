import type { Redis } from 'ioredis';
import type { PresenceStatus } from '@guildly/shared';

export type SettableStatus = Exclude<PresenceStatus, 'offline'>;

/**
 * Tracks live connections per user. A user is "online" while they have at
 * least one gateway connection; their chosen status (online/idle/dnd) is kept
 * separately so it survives reconnects. Individual connections may also be
 * marked idle; when a user's chosen status is 'online' and every active
 * connection is idle, their effective status resolves to 'idle'.
 */
export interface PresenceStore {
  /** Returns true when this connection brought the user online. */
  connect(userId: string, connectionId: string): Promise<boolean>;
  /** Returns true when this was the user's last connection. */
  disconnect(userId: string, connectionId: string): Promise<boolean>;
  setStatus(userId: string, status: SettableStatus): Promise<void>;
  /** Marks a specific connection as idle or active. */
  setConnectionIdle(userId: string, connectionId: string, idle: boolean): Promise<void>;
  getStatuses(userIds: string[]): Promise<Map<string, PresenceStatus>>;
  /** Returns each user's chosen status preference (online/idle/dnd) even when offline. */
  getPreferredStatuses(userIds: string[]): Promise<Map<string, SettableStatus>>;
  /** Clear stale state on boot (single-instance deployment). */
  reset(): Promise<void>;
}

function resolveEffectiveStatus(
  totalConns: number,
  idleConns: number,
  preferred: SettableStatus | null | undefined,
): PresenceStatus {
  if (totalConns <= 0) return 'offline';
  const pref = preferred ?? 'online';
  if (pref !== 'online') return pref;
  return idleConns >= totalConns ? 'idle' : 'online';
}

export class MemoryPresence implements PresenceStore {
  private conns = new Map<string, Set<string>>();
  private idleConns = new Map<string, Set<string>>();
  private status = new Map<string, SettableStatus>();

  async connect(userId: string, connectionId: string) {
    let set = this.conns.get(userId);
    if (!set) this.conns.set(userId, (set = new Set()));
    set.add(connectionId);
    this.idleConns.get(userId)?.delete(connectionId);
    return set.size === 1;
  }

  async disconnect(userId: string, connectionId: string) {
    const idleSet = this.idleConns.get(userId);
    if (idleSet) {
      idleSet.delete(connectionId);
      if (idleSet.size === 0) this.idleConns.delete(userId);
    }

    const set = this.conns.get(userId);
    if (!set) return false;
    set.delete(connectionId);
    if (set.size === 0) {
      this.conns.delete(userId);
      return true;
    }
    return false;
  }

  async setStatus(userId: string, status: SettableStatus) {
    this.status.set(userId, status);
  }

  async setConnectionIdle(userId: string, connectionId: string, idle: boolean) {
    const set = this.conns.get(userId);
    if (!set || !set.has(connectionId)) return;
    if (idle) {
      let idleSet = this.idleConns.get(userId);
      if (!idleSet) this.idleConns.set(userId, (idleSet = new Set()));
      idleSet.add(connectionId);
    } else {
      const idleSet = this.idleConns.get(userId);
      if (idleSet) {
        idleSet.delete(connectionId);
        if (idleSet.size === 0) this.idleConns.delete(userId);
      }
    }
  }

  async getStatuses(userIds: string[]) {
    const out = new Map<string, PresenceStatus>();
    for (const id of userIds) {
      const totalConns = this.conns.get(id)?.size ?? 0;
      const idleCount = this.idleConns.get(id)?.size ?? 0;
      out.set(id, resolveEffectiveStatus(totalConns, idleCount, this.status.get(id)));
    }
    return out;
  }

  async getPreferredStatuses(userIds: string[]) {
    const out = new Map<string, SettableStatus>();
    for (const id of userIds) {
      out.set(id, this.status.get(id) ?? 'online');
    }
    return out;
  }

  async reset() {
    this.conns.clear();
    this.idleConns.clear();
  }
}

const CONN_KEY = (userId: string) => `guildly:presence:conns:${userId}`;
const IDLE_CONN_KEY = (userId: string) => `guildly:presence:idle_conns:${userId}`;
const STATUS_KEY = 'guildly:presence:status';
const ONLINE_KEY = 'guildly:presence:online';

export class RedisPresence implements PresenceStore {
  constructor(private redis: Redis) {}

  async connect(userId: string, connectionId: string) {
    const res = await this.redis
      .multi()
      .sadd(CONN_KEY(userId), connectionId)
      .srem(IDLE_CONN_KEY(userId), connectionId)
      .scard(CONN_KEY(userId))
      .sadd(ONLINE_KEY, userId)
      .exec();
    return res?.[2]?.[1] === 1;
  }

  async disconnect(userId: string, connectionId: string) {
    const res = await this.redis
      .multi()
      .srem(CONN_KEY(userId), connectionId)
      .srem(IDLE_CONN_KEY(userId), connectionId)
      .scard(CONN_KEY(userId))
      .exec();
    const remaining = res?.[2]?.[1];
    if (remaining === 0) {
      await this.redis.multi().srem(ONLINE_KEY, userId).del(IDLE_CONN_KEY(userId)).exec();
      return true;
    }
    return false;
  }

  async setStatus(userId: string, status: SettableStatus) {
    await this.redis.hset(STATUS_KEY, userId, status);
  }

  async setConnectionIdle(userId: string, connectionId: string, idle: boolean) {
    const exists = await this.redis.sismember(CONN_KEY(userId), connectionId);
    if (exists !== 1) return;
    if (idle) {
      await this.redis.sadd(IDLE_CONN_KEY(userId), connectionId);
    } else {
      await this.redis.srem(IDLE_CONN_KEY(userId), connectionId);
    }
  }

  async getStatuses(userIds: string[]) {
    const out = new Map<string, PresenceStatus>();
    if (userIds.length === 0) return out;
    const pipeline = this.redis.pipeline();
    for (const id of userIds) {
      pipeline.sismember(ONLINE_KEY, id);
      pipeline.scard(CONN_KEY(id));
      pipeline.scard(IDLE_CONN_KEY(id));
    }
    pipeline.hmget(STATUS_KEY, ...userIds);
    const results = (await pipeline.exec()) ?? [];
    const statuses = (results[userIds.length * 3]?.[1] as (string | null)[]) ?? [];
    userIds.forEach((id, i) => {
      const online = results[i * 3]?.[1] === 1;
      const totalConns = Number(results[i * 3 + 1]?.[1] ?? 0);
      const idleCount = Number(results[i * 3 + 2]?.[1] ?? 0);
      out.set(
        id,
        online ? resolveEffectiveStatus(totalConns, idleCount, statuses[i] as SettableStatus | null) : 'offline',
      );
    });
    return out;
  }

  async getPreferredStatuses(userIds: string[]) {
    const out = new Map<string, SettableStatus>();
    if (userIds.length === 0) return out;
    const statuses = await this.redis.hmget(STATUS_KEY, ...userIds);
    userIds.forEach((id, i) => {
      out.set(id, (statuses[i] as SettableStatus | null) ?? 'online');
    });
    return out;
  }

  async reset() {
    const online = await this.redis.smembers(ONLINE_KEY);
    const keys = online.flatMap((id) => [CONN_KEY(id), IDLE_CONN_KEY(id)]);
    if (keys.length) await this.redis.del(...keys);
    await this.redis.del(ONLINE_KEY);
  }
}
