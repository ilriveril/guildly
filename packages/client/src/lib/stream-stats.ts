'use client';

import type { ReceiveQualityTier } from '@guildly/shared';

export type StreamStatsDirection = 'inbound' | 'outbound';
export type QualityLimitationReason = 'none' | 'cpu' | 'bandwidth' | 'other';
export type VideoFeedKind = 'camera' | 'screen';

export interface PeerStreamVideoStat {
  peerId: string;
  direction: StreamStatsDirection;
  kind: VideoFeedKind;
  /** Measured bitrate in bits per second (null until the second sample computes a delta). */
  bitrateBps: number | null;
  /** Active sender maxBitrate cap in bps (outbound only). */
  targetMaxBitrateBps: number | null;
  /** Adaptive receive quality tier active for this peer/feed. */
  tier: ReceiveQualityTier | null;
  /** Actual encoded (outbound) or decoded (inbound) width in pixels. */
  width: number | null;
  height: number | null;
  /** Actual encoded or decoded frames per second. */
  fps: number | null;
  /** Video codec name (e.g. VP8, VP9, H264, AV1). */
  codec: string | null;
  /** Browser encoder/decoder implementation name if available. */
  implementation: string | null;
  /** WebRTC quality limitation reason (outbound only). */
  qualityLimitationReason: QualityLimitationReason | null;
  /** Recent packet loss percentage (0-100). */
  packetLossPct: number | null;
  /** Jitter in milliseconds. */
  jitterMs: number | null;
  /** Round-trip time in milliseconds. */
  rttMs: number | null;
  /** Estimated available outgoing bandwidth in bps on the ICE candidate pair. */
  availableOutgoingBitrateBps: number | null;
  /** Whether this encoding is active (false if paused by adaptive quality). */
  active: boolean;
  /** Timestamp (ms) when sampled. */
  sampledAt: number;
}

export interface FeedStreamStats {
  feedKey: string;
  userId: string;
  kind: VideoFeedKind;
  direction: StreamStatsDirection;
  /** Primary displayed bitrate in bps (inbound: received; outbound: highest active viewer). */
  bitrateBps: number | null;
  /** Total outbound bitrate summed across all active viewers (equals bitrateBps for inbound or 1 viewer). */
  totalBitrateBps: number | null;
  targetMaxBitrateBps: number | null;
  tier: ReceiveQualityTier | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  codec: string | null;
  implementation: string | null;
  qualityLimitationReason: QualityLimitationReason | null;
  packetLossPct: number | null;
  jitterMs: number | null;
  rttMs: number | null;
  availableOutgoingBitrateBps: number | null;
  active: boolean;
  peers: PeerStreamVideoStat[];
  sampledAt: number;
}

export interface StatsDeltaSample {
  bytes: number;
  timestamp: number;
  packets?: number;
  packetsLost?: number;
  retransmittedPackets?: number;
}

export interface PeerTrackMapping {
  inboundCameraMid?: string | null;
  inboundScreenMid?: string | null;
  inboundCameraTrackId?: string | null;
  inboundScreenTrackId?: string | null;
  outboundCameraMid?: string | null;
  outboundScreenMid?: string | null;
  outboundCameraTrackId?: string | null;
  outboundScreenTrackId?: string | null;
  outboundCameraMaxBitrateBps?: number | null;
  outboundScreenMaxBitrateBps?: number | null;
  outboundCameraTier?: ReceiveQualityTier | null;
  outboundScreenTier?: ReceiveQualityTier | null;
  inboundCameraTier?: ReceiveQualityTier | null;
  inboundScreenTier?: ReceiveQualityTier | null;
}

interface RawRtcStat {
  id: string;
  type: string;
  timestamp: number;
  kind?: string;
  mediaType?: string;
  mid?: string;
  trackIdentifier?: string;
  mediaSourceId?: string;
  codecId?: string;
  mimeType?: string;
  bytesReceived?: number;
  bytesSent?: number;
  packetsReceived?: number;
  packetsLost?: number;
  packetsSent?: number;
  retransmittedPacketsSent?: number;
  frameWidth?: number;
  frameHeight?: number;
  framesPerSecond?: number;
  jitter?: number;
  roundTripTime?: number;
  currentRoundTripTime?: number;
  availableOutgoingBitrate?: number;
  fractionLost?: number;
  localId?: string;
  qualityLimitationReason?: string;
  encoderImplementation?: string;
  decoderImplementation?: string;
  active?: boolean;
  state?: string;
  nominated?: boolean;
  selectedCandidatePairId?: string;
}

function normalizeCodecName(mimeType: string | undefined): string | null {
  if (!mimeType) return null;
  const slashIdx = mimeType.indexOf('/');
  const raw = slashIdx >= 0 ? mimeType.slice(slashIdx + 1) : mimeType;
  return raw ? raw.toUpperCase() : null;
}

function normalizeQualityLimitationReason(
  reason: string | undefined,
): QualityLimitationReason | null {
  if (reason === 'none' || reason === 'cpu' || reason === 'bandwidth' || reason === 'other') {
    return reason;
  }
  return null;
}

function isVideoStat(stat: RawRtcStat): boolean {
  return stat.kind === 'video' || stat.mediaType === 'video';
}

function computeBitrateBps(
  prev: StatsDeltaSample | undefined,
  bytes: number,
  timestamp: number,
): number | null {
  if (!prev) return null;
  const deltaMs = timestamp - prev.timestamp;
  const deltaBytes = bytes - prev.bytes;
  if (deltaMs <= 0 || deltaBytes < 0) return null;
  return Math.round((deltaBytes * 8 * 1000) / deltaMs);
}

/**
 * Extracts per-track inbound and outbound video stats from a single peer's `RTCStatsReport`,
 * updating `deltaCache` in place for accurate interval bitrate & packet-loss calculations.
 */
export function extractPeerVideoStats(
  peerId: string,
  report: RTCStatsReport,
  mapping: PeerTrackMapping,
  deltaCache: Map<string, StatsDeltaSample>,
  sampledAt: number,
): PeerStreamVideoStat[] {
  const codecs = new Map<string, string>();
  const mediaSources = new Map<string, string>();
  const remoteInboundByLocalId = new Map<string, RawRtcStat>();
  const inboundVideoStats: RawRtcStat[] = [];
  const outboundVideoStats: RawRtcStat[] = [];
  const candidatePairs = new Map<string, RawRtcStat>();
  let selectedPairId: string | null = null;

  report.forEach((raw) => {
    const stat = raw as unknown as RawRtcStat;
    if (!stat || typeof stat.type !== 'string') return;
    switch (stat.type) {
      case 'codec': {
        const name = normalizeCodecName(stat.mimeType);
        if (name) codecs.set(stat.id, name);
        break;
      }
      case 'media-source': {
        if (stat.trackIdentifier) {
          mediaSources.set(stat.id, stat.trackIdentifier);
        }
        break;
      }
      case 'remote-inbound-rtp': {
        if (stat.localId && isVideoStat(stat)) {
          remoteInboundByLocalId.set(stat.localId, stat);
        }
        break;
      }
      case 'inbound-rtp': {
        if (isVideoStat(stat)) inboundVideoStats.push(stat);
        break;
      }
      case 'outbound-rtp': {
        if (isVideoStat(stat)) outboundVideoStats.push(stat);
        break;
      }
      case 'transport': {
        if (stat.selectedCandidatePairId) {
          selectedPairId = stat.selectedCandidatePairId;
        }
        break;
      }
      case 'candidate-pair': {
        candidatePairs.set(stat.id, stat);
        break;
      }
    }
  });

  // Resolve active ICE candidate pair for RTT & available outgoing bandwidth
  let activePair: RawRtcStat | undefined = selectedPairId
    ? candidatePairs.get(selectedPairId)
    : undefined;
  if (!activePair) {
    for (const pair of candidatePairs.values()) {
      if (pair.state === 'succeeded' && pair.nominated) {
        activePair = pair;
        break;
      }
    }
  }
  if (!activePair) {
    for (const pair of candidatePairs.values()) {
      if (pair.state === 'succeeded') {
        activePair = pair;
        break;
      }
    }
  }

  const pairRttMs =
    typeof activePair?.currentRoundTripTime === 'number' &&
    Number.isFinite(activePair.currentRoundTripTime)
      ? Math.round(activePair.currentRoundTripTime * 1000)
      : null;
  const availableOutgoingBitrateBps =
    typeof activePair?.availableOutgoingBitrate === 'number' &&
    Number.isFinite(activePair.availableOutgoingBitrate)
      ? Math.round(activePair.availableOutgoingBitrate)
      : null;

  const results: PeerStreamVideoStat[] = [];

  const resolveInboundKind = (stat: RawRtcStat): VideoFeedKind | null => {
    if (mapping.inboundScreenTrackId && stat.trackIdentifier === mapping.inboundScreenTrackId) {
      return 'screen';
    }
    if (mapping.inboundCameraTrackId && stat.trackIdentifier === mapping.inboundCameraTrackId) {
      return 'camera';
    }
    if (mapping.inboundScreenMid && stat.mid === mapping.inboundScreenMid) {
      return 'screen';
    }
    if (mapping.inboundCameraMid && stat.mid === mapping.inboundCameraMid) {
      return 'camera';
    }
    return null;
  };

  const resolveOutboundKind = (stat: RawRtcStat): VideoFeedKind | null => {
    if (mapping.outboundScreenMid && stat.mid === mapping.outboundScreenMid) {
      return 'screen';
    }
    if (mapping.outboundCameraMid && stat.mid === mapping.outboundCameraMid) {
      return 'camera';
    }
    const sourceTrackId = stat.mediaSourceId ? mediaSources.get(stat.mediaSourceId) : undefined;
    if (mapping.outboundScreenTrackId && sourceTrackId === mapping.outboundScreenTrackId) {
      return 'screen';
    }
    if (mapping.outboundCameraTrackId && sourceTrackId === mapping.outboundCameraTrackId) {
      return 'camera';
    }
    return null;
  };

  for (const stat of inboundVideoStats) {
    const kind = resolveInboundKind(stat);
    if (!kind) continue;

    const cacheKey = `${peerId}:in:${kind}:${stat.id}`;
    const prev = deltaCache.get(cacheKey);
    const bytes = typeof stat.bytesReceived === 'number' ? stat.bytesReceived : 0;
    const packetsReceived = typeof stat.packetsReceived === 'number' ? stat.packetsReceived : 0;
    const packetsLost = typeof stat.packetsLost === 'number' ? stat.packetsLost : 0;

    const bitrateBps = computeBitrateBps(prev, bytes, stat.timestamp);

    let packetLossPct: number | null = null;
    if (prev && typeof prev.packets === 'number' && typeof prev.packetsLost === 'number') {
      const deltaRecv = packetsReceived - prev.packets;
      const deltaLost = Math.max(0, packetsLost - prev.packetsLost);
      if (deltaRecv >= 0) {
        const total = deltaRecv + deltaLost;
        packetLossPct = total > 0 ? Math.round((deltaLost / total) * 1000) / 10 : 0;
      }
    }

    deltaCache.set(cacheKey, {
      bytes,
      timestamp: stat.timestamp,
      packets: packetsReceived,
      packetsLost,
    });

    results.push({
      peerId,
      direction: 'inbound',
      kind,
      bitrateBps,
      targetMaxBitrateBps: null,
      tier: kind === 'screen' ? (mapping.inboundScreenTier ?? null) : (mapping.inboundCameraTier ?? null),
      width: typeof stat.frameWidth === 'number' && stat.frameWidth > 0 ? stat.frameWidth : null,
      height: typeof stat.frameHeight === 'number' && stat.frameHeight > 0 ? stat.frameHeight : null,
      fps:
        typeof stat.framesPerSecond === 'number' && Number.isFinite(stat.framesPerSecond)
          ? Math.round(stat.framesPerSecond)
          : null,
      codec: stat.codecId ? (codecs.get(stat.codecId) ?? null) : null,
      implementation: stat.decoderImplementation ?? null,
      qualityLimitationReason: null,
      packetLossPct,
      jitterMs:
        typeof stat.jitter === 'number' && Number.isFinite(stat.jitter)
          ? Math.round(stat.jitter * 1000 * 10) / 10
          : null,
      rttMs: pairRttMs,
      availableOutgoingBitrateBps,
      active: true,
      sampledAt,
    });
  }

  for (const stat of outboundVideoStats) {
    const kind = resolveOutboundKind(stat);
    if (!kind) continue;

    const cacheKey = `${peerId}:out:${kind}:${stat.id}`;
    const prev = deltaCache.get(cacheKey);
    const bytes = typeof stat.bytesSent === 'number' ? stat.bytesSent : 0;
    const packetsSent = typeof stat.packetsSent === 'number' ? stat.packetsSent : 0;
    const retransmitted =
      typeof stat.retransmittedPacketsSent === 'number' ? stat.retransmittedPacketsSent : 0;

    const bitrateBps = computeBitrateBps(prev, bytes, stat.timestamp);

    const remoteInbound = remoteInboundByLocalId.get(stat.id);
    let packetLossPct: number | null = null;
    if (typeof remoteInbound?.fractionLost === 'number' && Number.isFinite(remoteInbound.fractionLost)) {
      packetLossPct = Math.round(Math.max(0, remoteInbound.fractionLost) * 1000) / 10;
    } else if (
      prev &&
      typeof prev.packets === 'number' &&
      typeof prev.retransmittedPackets === 'number'
    ) {
      const deltaSent = packetsSent - prev.packets;
      const deltaRetx = Math.max(0, retransmitted - prev.retransmittedPackets);
      if (deltaSent > 0) {
        packetLossPct = Math.round(Math.min(100, (deltaRetx / deltaSent) * 100) * 10) / 10;
      } else if (deltaSent === 0) {
        packetLossPct = 0;
      }
    }

    deltaCache.set(cacheKey, {
      bytes,
      timestamp: stat.timestamp,
      packets: packetsSent,
      retransmittedPackets: retransmitted,
    });

    const remoteRttMs =
      typeof remoteInbound?.roundTripTime === 'number' && Number.isFinite(remoteInbound.roundTripTime)
        ? Math.round(remoteInbound.roundTripTime * 1000)
        : pairRttMs;

    const jitterMs =
      typeof remoteInbound?.jitter === 'number' && Number.isFinite(remoteInbound.jitter)
        ? Math.round(remoteInbound.jitter * 1000 * 10) / 10
        : null;

    results.push({
      peerId,
      direction: 'outbound',
      kind,
      bitrateBps,
      targetMaxBitrateBps:
        kind === 'screen'
          ? (mapping.outboundScreenMaxBitrateBps ?? null)
          : (mapping.outboundCameraMaxBitrateBps ?? null),
      tier:
        kind === 'screen'
          ? (mapping.outboundScreenTier ?? null)
          : (mapping.outboundCameraTier ?? null),
      width: typeof stat.frameWidth === 'number' && stat.frameWidth > 0 ? stat.frameWidth : null,
      height: typeof stat.frameHeight === 'number' && stat.frameHeight > 0 ? stat.frameHeight : null,
      fps:
        typeof stat.framesPerSecond === 'number' && Number.isFinite(stat.framesPerSecond)
          ? Math.round(stat.framesPerSecond)
          : null,
      codec: stat.codecId ? (codecs.get(stat.codecId) ?? null) : null,
      implementation: stat.encoderImplementation ?? null,
      qualityLimitationReason: normalizeQualityLimitationReason(stat.qualityLimitationReason),
      packetLossPct,
      jitterMs,
      rttMs: remoteRttMs,
      availableOutgoingBitrateBps,
      active: stat.active !== false,
      sampledAt,
    });
  }

  return results;
}

const LIMITATION_SEVERITY: Record<QualityLimitationReason, number> = {
  none: 0,
  other: 1,
  cpu: 2,
  bandwidth: 3,
};

/**
 * Aggregates per-peer outbound video stats for a local feed (`${selfUserId}:camera` or `:screen`)
 * into a single `FeedStreamStats` summary while preserving the full per-viewer breakdown.
 */
export function aggregateOutboundFeedStats(
  selfUserId: string,
  kind: VideoFeedKind,
  peers: PeerStreamVideoStat[],
  fallbackTargetMaxBitrateBps: number | null,
  sampledAt: number,
): FeedStreamStats {
  const activePeers = peers.filter((p) => p.active);
  const measuredPeers = activePeers.filter((p) => p.bitrateBps !== null);

  let maxBitrate: number | null = null;
  let totalBitrate: number | null = null;
  if (measuredPeers.length > 0) {
    totalBitrate = 0;
    for (const p of measuredPeers) {
      const b = p.bitrateBps!;
      totalBitrate += b;
      if (maxBitrate === null || b > maxBitrate) maxBitrate = b;
    }
  }

  // Pick the highest-bitrate active peer (or first active peer) for headline resolution/fps/codec
  const primary =
    measuredPeers.slice().sort((a, b) => (b.bitrateBps ?? 0) - (a.bitrateBps ?? 0))[0] ??
    activePeers[0] ??
    peers[0];

  let worstLimitation: QualityLimitationReason | null = null;
  for (const p of activePeers) {
    if (!p.qualityLimitationReason) continue;
    if (
      !worstLimitation ||
      LIMITATION_SEVERITY[p.qualityLimitationReason] > LIMITATION_SEVERITY[worstLimitation]
    ) {
      worstLimitation = p.qualityLimitationReason;
    }
  }

  let worstLoss: number | null = null;
  let maxRtt: number | null = null;
  let minAvailBw: number | null = null;
  for (const p of activePeers) {
    if (p.packetLossPct !== null && (worstLoss === null || p.packetLossPct > worstLoss)) {
      worstLoss = p.packetLossPct;
    }
    if (p.rttMs !== null && (maxRtt === null || p.rttMs > maxRtt)) {
      maxRtt = p.rttMs;
    }
    if (
      p.availableOutgoingBitrateBps !== null &&
      (minAvailBw === null || p.availableOutgoingBitrateBps < minAvailBw)
    ) {
      minAvailBw = p.availableOutgoingBitrateBps;
    }
  }

  return {
    feedKey: `${selfUserId}:${kind}`,
    userId: selfUserId,
    kind,
    direction: 'outbound',
    bitrateBps: maxBitrate,
    totalBitrateBps: totalBitrate,
    targetMaxBitrateBps: primary?.targetMaxBitrateBps ?? fallbackTargetMaxBitrateBps,
    tier: primary?.tier ?? null,
    width: primary?.width ?? null,
    height: primary?.height ?? null,
    fps: primary?.fps ?? null,
    codec: primary?.codec ?? null,
    implementation: primary?.implementation ?? null,
    qualityLimitationReason: worstLimitation,
    packetLossPct: worstLoss,
    jitterMs: primary?.jitterMs ?? null,
    rttMs: maxRtt,
    availableOutgoingBitrateBps: minAvailBw,
    active: activePeers.length > 0,
    peers,
    sampledAt,
  };
}

export function formatBitrate(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '—';
  if (bps < 1000) return `${Math.round(bps)} bps`;
  if (bps < 1_000_000) return `${Math.round(bps / 1000)} kbps`;
  return `${(bps / 1_000_000).toFixed(bps >= 10_000_000 ? 1 : 2)} Mbps`;
}

export function formatResolutionShort(
  width: number | null | undefined,
  height: number | null | undefined,
): string | null {
  if (!width || !height) return null;
  return `${height}p`;
}

export function formatResolutionExact(
  width: number | null | undefined,
  height: number | null | undefined,
): string {
  if (!width || !height) return '—';
  return `${width}×${height}`;
}

export function formatQualityLimitation(reason: QualityLimitationReason | null | undefined): {
  label: string;
  severity: 'ok' | 'warn' | 'bad';
} {
  switch (reason) {
    case 'bandwidth':
      return { label: 'Bandwidth limited', severity: 'bad' };
    case 'cpu':
      return { label: 'CPU limited', severity: 'warn' };
    case 'other':
      return { label: 'Other limit', severity: 'warn' };
    case 'none':
      return { label: 'Unconstrained', severity: 'ok' };
    default:
      return { label: '—', severity: 'ok' };
  }
}
