'use client';

import { useEffect, useRef, useState } from 'react';
import {
  formatBitrate,
  formatQualityLimitation,
  formatResolutionExact,
  formatResolutionShort,
  type FeedStreamStats,
} from '@/lib/stream-stats';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useGuildStore } from '@/stores/guild-store';

function getHealthTone(stats: FeedStreamStats | undefined): {
  dot: string;
  border: string;
  text: string;
} {
  if (!stats) {
    return {
      dot: 'bg-slate-400',
      border: 'border-white/15',
      text: 'text-[#c2c9d6]',
    };
  }
  const hasHighLoss = stats.packetLossPct !== null && stats.packetLossPct >= 5;
  const hasModLoss = stats.packetLossPct !== null && stats.packetLossPct >= 1.5;
  const isBwLimited = stats.qualityLimitationReason === 'bandwidth';
  const isCpuLimited = stats.qualityLimitationReason === 'cpu';

  if (hasHighLoss || isBwLimited) {
    return {
      dot: 'bg-rose-400',
      border: 'border-rose-400/45',
      text: 'text-rose-200',
    };
  }
  if (hasModLoss || isCpuLimited || stats.tier === 'low' || stats.tier === 'paused') {
    return {
      dot: 'bg-amber-400',
      border: 'border-amber-400/45',
      text: 'text-amber-200',
    };
  }
  if (stats.bitrateBps !== null) {
    return {
      dot: 'bg-emerald-400',
      border: 'border-emerald-400/35',
      text: 'text-emerald-200',
    };
  }
  return {
    dot: 'bg-cyan-400 animate-pulse',
    border: 'border-cyan-400/30',
    text: 'text-cyan-200',
  };
}

function formatTierLabel(tier: FeedStreamStats['tier']): string {
  switch (tier) {
    case 'high':
      return 'HIGH';
    case 'medium':
      return 'MED';
    case 'low':
      return 'LOW';
    case 'paused':
      return 'PAUSED';
    default:
      return '—';
  }
}

export function StreamStatsBadge({
  feedKey,
  displayName,
  kind,
  isMe,
  align = 'left',
  compact = false,
}: {
  feedKey: string;
  displayName: string;
  kind: 'camera' | 'screen';
  isMe: boolean;
  align?: 'left' | 'right';
  compact?: boolean;
}) {
  const stats = useVoiceMediaStore((s) => s.streamStats[feedKey]);
  const members = useGuildStore((s) => s.members);
  const [open, setOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  // Keep stats polling alive while the detail popover is open
  useEffect(() => {
    if (!open) return;
    return voiceController.acquireStatsPolling();
  }, [open]);

  const computePopoverPos = (): { top: number; left: number } | null => {
    const btn = buttonRef.current;
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    const popoverWidth = 288;
    const estimatedHeight = 290;
    const pad = 12;
    const preferredLeft = align === 'right' ? rect.right - popoverWidth : rect.left;
    const left = Math.max(pad, Math.min(window.innerWidth - popoverWidth - pad, preferredLeft));
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const top =
      spaceBelow >= estimatedHeight || rect.top < estimatedHeight
        ? Math.min(window.innerHeight - estimatedHeight - pad, rect.bottom + 8)
        : Math.max(pad, rect.top - estimatedHeight - 8);
    return { top: Math.max(pad, top), left };
  };

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const next = computePopoverPos();
      if (next) setPopoverPos(next);
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const tone = getHealthTone(stats);
  const activeViewers = stats?.direction === 'outbound' ? stats.peers.filter((p) => p.active).length : 0;
  const resShort = formatResolutionShort(stats?.width, stats?.height);
  const resFpsLabel =
    resShort && stats?.fps !== null && stats?.fps !== undefined
      ? `${resShort}${stats.fps}`
      : resShort
        ? resShort
        : stats?.fps !== null && stats?.fps !== undefined
          ? `${stats.fps}fps`
          : null;

  const headlineBitrate = (() => {
    if (!stats) return 'Measuring…';
    if (stats.direction === 'outbound' && stats.peers.length === 0) {
      return '0 viewers';
    }
    if (stats.direction === 'outbound' && activeViewers === 0) {
      return 'Paused';
    }
    if (stats.bitrateBps === null) return 'Measuring…';
    return formatBitrate(stats.bitrateBps);
  })();

  const limitation = formatQualityLimitation(stats?.qualityLimitationReason);

  const resolvePeerName = (peerId: string): string => {
    const member = members[peerId];
    return member?.nickname || member?.user?.displayName || member?.user?.username || peerId.slice(0, 8);
  };

  return (
    <div
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      className="relative inline-flex items-center pointer-events-auto"
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => {
            const next = !prev;
            if (next) {
              setPopoverPos(computePopoverPos());
            }
            return next;
          });
        }}
        title="Click to inspect live WebRTC stream bitrate & diagnostics"
        className={`inline-flex items-center gap-1.5 rounded-lg bg-black/80 hover:bg-[#121c2e]/95 backdrop-blur-md border px-2 py-0.5 text-[10px] font-mono shadow-lg transition-colors cursor-pointer ${tone.border} ${tone.text}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${tone.dot}`} />
        <span className="font-semibold whitespace-nowrap">
          {isMe ? '↑ ' : '↓ '}
          {headlineBitrate}
        </span>
        {!compact && resFpsLabel && (
          <>
            <span className="text-white/30">·</span>
            <span className="text-[#c2c9d6] whitespace-nowrap">{resFpsLabel}</span>
          </>
        )}
        {!compact && stats?.codec && (
          <>
            <span className="text-white/30">·</span>
            <span className="text-[#9aa8be] whitespace-nowrap">{stats.codec}</span>
          </>
        )}
        {stats?.qualityLimitationReason && stats.qualityLimitationReason !== 'none' && (
          <span
            className={`rounded px-1 text-[9px] font-sans font-semibold uppercase ${
              stats.qualityLimitationReason === 'bandwidth'
                ? 'bg-rose-500/25 text-rose-200'
                : 'bg-amber-500/25 text-amber-200'
            }`}
          >
            {stats.qualityLimitationReason === 'bandwidth' ? 'BW' : stats.qualityLimitationReason.toUpperCase()}
          </span>
        )}
      </button>

      {open && popoverPos && (
        <div
          role="dialog"
          aria-label="Stream Bitrate Diagnostics"
          style={{ top: popoverPos.top, left: popoverPos.left }}
          className="fixed z-[70] w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-cyan-500/35 bg-[#0b1320]/96 backdrop-blur-xl shadow-2xl p-3 text-left text-xs text-white space-y-2.5"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-semibold text-white truncate">
                <span>{kind === 'screen' ? '🖥️' : '📹'}</span>
                <span className="truncate">
                  {displayName}
                  {isMe ? ' (You)' : ''}
                </span>
              </div>
              <div className="text-[10px] text-[#8b95a7]">
                {isMe ? 'Outbound (Sending)' : 'Inbound (Receiving)'} ·{' '}
                {kind === 'screen' ? 'Screen Share' : 'Camera'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close stream stats"
              className="h-5 w-5 rounded-md text-[#8b95a7] hover:text-white hover:bg-white/10 text-xs flex items-center justify-center cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>

          {!stats ? (
            <div className="text-[11px] text-[#9aa8be] py-2 text-center">
              Collecting WebRTC telemetry…
            </div>
          ) : (
            <>
              {/* Key Metrics Grid */}
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                <div className="rounded-xl border border-white/10 bg-[#101a2b]/80 px-2.5 py-1.5">
                  <div className="text-[9px] font-sans uppercase tracking-wider text-[#8b95a7]">
                    {isMe ? 'Stream Bitrate' : 'Receive Bitrate'}
                  </div>
                  <div className={`font-bold text-sm mt-0.5 ${tone.text}`}>
                    {headlineBitrate}
                  </div>
                  {isMe &&
                    activeViewers > 1 &&
                    stats.totalBitrateBps !== null && (
                      <div className="text-[9px] text-[#8b95a7]">
                        Total: {formatBitrate(stats.totalBitrateBps)} ({activeViewers} viewers)
                      </div>
                    )}
                </div>

                <div className="rounded-xl border border-white/10 bg-[#101a2b]/80 px-2.5 py-1.5">
                  <div className="text-[9px] font-sans uppercase tracking-wider text-[#8b95a7]">
                    Resolution &amp; FPS
                  </div>
                  <div className="font-bold text-sm text-white mt-0.5">
                    {formatResolutionExact(stats.width, stats.height)}
                  </div>
                  <div className="text-[9px] text-[#8b95a7]">
                    {stats.fps !== null ? `${stats.fps} fps` : '—'}
                    {stats.codec ? ` · ${stats.codec}` : ''}
                  </div>
                </div>
              </div>

              {/* Detailed Rows */}
              <div className="space-y-1 text-[11px]">
                {stats.targetMaxBitrateBps !== null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8b95a7]">Configured Cap</span>
                    <span className="font-mono text-[#e6e9f0]">
                      {formatBitrate(stats.targetMaxBitrateBps)}
                    </span>
                  </div>
                )}

                {stats.availableOutgoingBitrateBps !== null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8b95a7]">Est. Available Upload</span>
                    <span className="font-mono text-[#e6e9f0]">
                      {formatBitrate(stats.availableOutgoingBitrateBps)}
                    </span>
                  </div>
                )}

                {stats.tier && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8b95a7]">Adaptive Tier</span>
                    <span className="font-mono text-cyan-200 font-semibold">
                      {formatTierLabel(stats.tier)}
                    </span>
                  </div>
                )}

                {isMe && stats.qualityLimitationReason && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8b95a7]">Encoder Limiter</span>
                    <span
                      className={`font-semibold ${
                        limitation.severity === 'bad'
                          ? 'text-rose-300'
                          : limitation.severity === 'warn'
                            ? 'text-amber-300'
                            : 'text-emerald-300'
                      }`}
                    >
                      {limitation.label}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#8b95a7]">Packet Loss / RTT</span>
                  <span className="font-mono text-[#e6e9f0]">
                    {stats.packetLossPct !== null ? `${stats.packetLossPct.toFixed(1)}%` : '—'}
                    {' · '}
                    {stats.rttMs !== null ? `${stats.rttMs} ms` : '—'}
                  </span>
                </div>

                {stats.jitterMs !== null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8b95a7]">Jitter</span>
                    <span className="font-mono text-[#e6e9f0]">{stats.jitterMs.toFixed(1)} ms</span>
                  </div>
                )}

                {stats.implementation && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8b95a7]">{isMe ? 'Encoder' : 'Decoder'}</span>
                    <span className="font-mono text-[10px] text-[#9aa8be] truncate max-w-[155px]">
                      {stats.implementation}
                    </span>
                  </div>
                )}
              </div>

              {/* Per-Viewer Breakdown for Outbound Streams */}
              {isMe && stats.peers.length > 0 && (
                <div className="border-t border-white/10 pt-2 space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
                    Per-Viewer ({stats.peers.length})
                  </div>
                  <div className="max-h-32 overflow-y-auto space-y-1 pr-0.5">
                    {stats.peers.map((p) => {
                      const peerRes = formatResolutionShort(p.width, p.height);
                      return (
                        <div
                          key={p.peerId}
                          className="flex items-center justify-between gap-2 rounded-lg bg-white/5 px-2 py-1 text-[10px]"
                        >
                          <span className="truncate font-medium text-[#e6e9f0]">
                            {resolvePeerName(p.peerId)}
                          </span>
                          <span className="font-mono text-cyan-200 shrink-0">
                            {!p.active
                              ? 'PAUSED'
                              : `${formatBitrate(p.bitrateBps)}${peerRes ? ` · ${peerRes}` : ''}${
                                  p.fps !== null ? `${p.fps}` : ''
                                }`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {isMe && stats.peers.length === 0 && (
                <p className="text-[10px] text-[#8b95a7] leading-snug border-t border-white/10 pt-2">
                  No one is currently watching your stream. Outbound bitrate will measure once a
                  viewer clicks Watch.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
