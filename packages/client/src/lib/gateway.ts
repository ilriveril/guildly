import {
  GatewayCloseCode,
  type ClientFrame,
  type ServerFrame,
} from '@guildly/shared';

export type ConnectionState = 'idle' | 'connecting' | 'identifying' | 'ready' | 'reconnecting' | 'closed';

type Listener = (frame: ServerFrame) => void;
type StateListener = (state: ConnectionState, detail?: string) => void;

/** Close codes that mean "your session is bad — don't keep retrying". */
const FATAL_CODES = new Set<number>([
  GatewayCloseCode.AUTHENTICATION_FAILED,
  GatewayCloseCode.NOT_AUTHENTICATED,
  GatewayCloseCode.FORBIDDEN_ORIGIN,
]);

export function resolveGatewayUrl(): string {
  if (typeof window === 'undefined') {
    return 'ws://localhost:4000/gateway';
  }

  const { protocol, host, hostname, port } = window.location;
  const configured = (process.env.NEXT_PUBLIC_GATEWAY_URL || '').trim();

  // If explicitly configured in development mode, honor it
  if (configured && process.env.NODE_ENV === 'development') {
    return configured;
  }

  // 1. When running on localhost:3000 (or 127.0.0.1:3000), Next.js dev server does not
  // proxy WebSocket upgrades. Route directly to Fastify's port 4000.
  if (
    process.env.NODE_ENV !== 'production' &&
    (hostname === 'localhost' || hostname === '127.0.0.1') &&
    port === '3000'
  ) {
    return `ws://${hostname}:4000/gateway`;
  }

  // 2. Only rely on same-port proxying (ws://${host}/gateway) when running in production
  // or behind the unified front-door proxy where HTTP upgrade proxying is active.
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/gateway`;
}

/**
 * Resilient gateway connection: HELLO → IDENTIFY → READY, heartbeats,
 * and jittered exponential-backoff reconnects.
 */
export class GatewayClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private stateListeners = new Set<StateListener>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private lastSeq: number | null = null;
  private awaitingAck = false;
  private stopped = false;
  private lastHeartbeatSend = 0;
  private serverTimeOffset = 0;
  state: ConnectionState = 'idle';

  constructor(private url: string) {}

  on(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onState(listener: StateListener) {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  connect() {
    this.stopped = false;
    this.open();
  }

  disconnect() {
    this.stopped = true;
    this.clearTimers();
    this.ws?.close(1000, 'Client disconnect');
    this.ws = null;
    this.setState('closed');
  }

  send(frame: ClientFrame): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    // Never send application frames before identify handshake succeeds to prevent server closing with NOT_AUTHENTICATED
    if (this.state !== 'ready' && frame.op !== 'IDENTIFY') return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private setState(state: ConnectionState, detail?: string) {
    this.state = state;
    for (const l of this.stateListeners) l(state, detail);
  }

  private open() {
    this.clearTimers();
    this.setState(this.attempts === 0 ? 'connecting' : 'reconnecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;

    ws.onmessage = (ev) => {
      let frame: ServerFrame;
      try {
        frame = JSON.parse(ev.data as string) as ServerFrame;
      } catch {
        return;
      }
      if (typeof frame.s === 'number') this.lastSeq = frame.s;

      switch (frame.op) {
        case 'HELLO':
          if (typeof frame.d.serverTime === 'number') {
            this.serverTimeOffset = frame.d.serverTime - Date.now();
          }
          this.startHeartbeat(frame.d.heartbeatInterval);
          this.setState('identifying');
          this.send({ op: 'IDENTIFY', d: {} });
          break;
        case 'READY':
          this.attempts = 0;
          this.setState('ready');
          break;
        case 'HEARTBEAT_ACK': {
          this.awaitingAck = false;
          if (typeof frame.d.serverTime === 'number' && this.lastHeartbeatSend > 0) {
            const now = Date.now();
            const rtt = Math.max(0, now - this.lastHeartbeatSend);
            const estimatedServerTime = frame.d.serverTime + rtt / 2;
            this.serverTimeOffset = Math.round(estimatedServerTime - now);
          }
          break;
        }
      }
      for (const l of this.listeners) l(frame);
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.clearTimers();
      this.ws = null;
      if (this.stopped) return;
      if (FATAL_CODES.has(ev.code)) {
        this.setState('closed', ev.reason || 'Session ended');
        return;
      }
      this.scheduleReconnect();
    };
  }

  getServerTimeOffset(): number {
    return this.serverTimeOffset;
  }

  getEstimatedServerTime(): number {
    return Date.now() + this.serverTimeOffset;
  }

  private startHeartbeat(interval: number) {
    this.awaitingAck = false;
    // First beat is jittered so many clients don't sync up after a restart.
    const beat = () => {
      if (this.awaitingAck) {
        // Zombie connection — force a reconnect.
        this.ws?.close(4000, 'Heartbeat ACK missed');
        return;
      }
      this.awaitingAck = true;
      this.lastHeartbeatSend = Date.now();
      this.send({ op: 'HEARTBEAT', d: { seq: this.lastSeq } });
    };
    this.reconnectTimer = setTimeout(() => {
      beat();
      this.heartbeatTimer = setInterval(beat, interval);
    }, Math.random() * interval * 0.5);
  }

  private scheduleReconnect() {
    this.attempts += 1;
    const base = Math.min(30_000, 500 * 2 ** Math.min(this.attempts, 6));
    const delay = base / 2 + Math.random() * (base / 2);
    this.setState('reconnecting');
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private clearTimers() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
  }
}
