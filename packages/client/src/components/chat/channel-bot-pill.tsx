'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  canManageChannelBot,
  channelSupportsBotResponses,
  resolveChannelBot,
  type ChannelDTO,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';

export function ChannelBotPill({
  channel,
  canSend = false,
}: {
  channel: ChannelDTO;
  canSend?: boolean;
}) {
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const bots = useGuildStore((s) => s.bots);
  const upsertChannel = useGuildStore((s) => s.upsertChannel);

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const supported = channel.allowAiAgents && channelSupportsBotResponses(channel.type);
  const canManage = canManageChannelBot(channel, self?.id, permissions);
  const resolved = resolveChannelBot(channel, bots);
  const requireMention = channel.botRequireMention ?? true;
  const guildDefaultBot = bots.find((b) => b.isDefault && b.isEnabled) ?? bots.find((b) => b.isEnabled) ?? null;

  // Close popover when switching channels or losing permission
  const prevChannelIdRef = useRef(channel.id);
  useEffect(() => {
    if (prevChannelIdRef.current !== channel.id) {
      prevChannelIdRef.current = channel.id;
      setOpen(false);
      setError(null);
    }
  }, [channel.id]);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    function updatePosition() {
      const btn = buttonRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const popoverWidth = 288;
      const margin = 12;
      const left = Math.max(
        margin,
        Math.min(rect.right - popoverWidth, window.innerWidth - popoverWidth - margin),
      );
      setCoords({ top: rect.bottom + 8, left });
    }
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (
        target &&
        !buttonRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!supported) return null;

  async function saveBotConfig(patch: { botId?: string | null; botRequireMention?: boolean }) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.patch<{ channel: ChannelDTO }>(`/api/channels/${channel.id}/bot`, patch);
      upsertChannel(res.channel);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update channel bot');
    } finally {
      setBusy(false);
    }
  }

  function handlePillClick() {
    if (canManage) {
      setError(null);
      setOpen((v) => !v);
      return;
    }
    if (canSend && requireMention && resolved.bot) {
      window.dispatchEvent(
        new CustomEvent('guildly:composer-mention', {
          detail: { username: resolved.bot.username },
        }),
      );
    }
  }

  const botLabel = resolved.bot ? resolved.bot.displayName : 'No active bot';
  const modeLabel = requireMention ? '@mention' : 'Auto-reply';

  const tooltip = canManage
    ? `Channel AI Bot: ${resolved.bot ? `${resolved.bot.displayName} (@${resolved.bot.username})` : 'None active'} · ${requireMention ? 'Requires @mention or reply' : 'Auto-reply enabled'} — click to configure`
    : resolved.bot
      ? requireMention
        ? `Channel AI Bot: ${resolved.bot.displayName} (@${resolved.bot.username}) · @mention or reply to talk${canSend ? ' (click to @mention)' : ''}`
        : `Channel AI Bot: ${resolved.bot.displayName} (@${resolved.bot.username}) · Auto-replies without @mention (skips replies & @mentions to other humans)`
      : 'No enabled AI bots available in this guild';

  const isClickable = canManage || (canSend && requireMention && Boolean(resolved.bot));

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={handlePillClick}
        title={tooltip}
        aria-expanded={canManage ? open : undefined}
        aria-haspopup={canManage ? 'dialog' : undefined}
        className={`rounded-full border px-2.5 sm:px-3 py-1 text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
          !requireMention && resolved.bot
            ? 'border-purple-400/45 bg-purple-500/15 text-purple-100 glow-purple hover:bg-purple-500/25'
            : 'border-purple-500/30 bg-[#0a1322]/90 text-[#c9d6e8] hover:border-purple-400/50 hover:text-white'
        } ${isClickable ? 'cursor-pointer' : 'cursor-default'}`}
      >
        <span className="text-purple-300" aria-hidden="true">
          ✦
        </span>
        <span className="max-w-[110px] sm:max-w-[140px] truncate">{botLabel}</span>
        {resolved.bot && (
          <span
            className={`hidden sm:inline rounded-full px-1.5 py-0.2 text-[9px] font-semibold uppercase tracking-wide ${
              !requireMention
                ? 'bg-purple-400/25 text-purple-100 border border-purple-300/30'
                : 'bg-[#142034] text-[#8ba1bd] border border-[#24324a]'
            }`}
          >
            {modeLabel}
          </span>
        )}
        {canManage && (
          <span className="text-[9px] text-purple-300/80" aria-hidden="true">
            {open ? '▴' : '▾'}
          </span>
        )}
      </button>

      {open &&
        canManage &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={`Configure AI bot for #${channel.name}`}
            style={{ top: coords.top, left: coords.left }}
            className="fixed z-50 w-72 rounded-xl border border-[#25324a] bg-[#0e1420]/95 backdrop-blur-xl p-3.5 shadow-2xl space-y-3 text-left"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  Channel AI Bot
                </div>
                <div className="text-[10px] text-[#8b95a7] truncate">
                  #{channel.name}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close bot settings"
                className="text-[#8b95a7] hover:text-white text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                {error}
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[#9aa8be]">Assigned Bot</div>
              <div className="max-h-44 overflow-y-auto space-y-1 rounded-lg border border-[#1f293d] bg-[#090d16] p-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if ((channel.botId ?? null) !== null) {
                      void saveBotConfig({ botId: null });
                    }
                  }}
                  className={`w-full rounded-md px-2.5 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-50 ${
                    !channel.botId
                      ? 'bg-purple-600/25 text-white border border-purple-400/40'
                      : 'text-[#c6d1e3] hover:bg-[#141c2c] border border-transparent'
                  }`}
                >
                  <span className="min-w-0 truncate">
                    <span className="font-medium">Guild Default</span>
                    {guildDefaultBot && (
                      <span className="text-[10px] text-[#8b95a7] ml-1.5">
                        ({guildDefaultBot.displayName})
                      </span>
                    )}
                  </span>
                  {!channel.botId && (
                    <span className="text-purple-300 text-[11px] shrink-0">✓</span>
                  )}
                </button>

                {bots.map((b) => {
                  const selected = channel.botId === b.id;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (!selected) {
                          void saveBotConfig({ botId: b.id });
                        }
                      }}
                      className={`w-full rounded-md px-2.5 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-50 ${
                        selected
                          ? 'bg-purple-600/25 text-white border border-purple-400/40'
                          : 'text-[#c6d1e3] hover:bg-[#141c2c] border border-transparent'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium">{b.displayName}</span>{' '}
                        <span className="text-[10px] text-[#7a869e]">@{b.username}</span>
                        {!b.isEnabled && (
                          <span className="ml-1.5 rounded bg-amber-500/20 px-1 py-0.2 text-[9px] text-amber-200">
                            Disabled
                          </span>
                        )}
                      </span>
                      {selected && (
                        <span className="text-purple-300 text-[11px] shrink-0">✓</span>
                      )}
                    </button>
                  );
                })}
              </div>

              {resolved.isFallback && resolved.bot && (
                <p className="text-[10px] text-amber-300/90 leading-snug">
                  Assigned bot is disabled — currently falling back to {resolved.bot.displayName} (@{resolved.bot.username}).
                </p>
              )}
            </div>

            <label className="flex items-start justify-between gap-3 rounded-lg border border-[#1f293d] bg-[#090d16] px-3 py-2.5 cursor-pointer">
              <div className="min-w-0">
                <div className="text-xs font-medium text-white">Require @mention</div>
                <p className="text-[10px] text-[#8b95a7] leading-snug mt-0.5">
                  {requireMention
                    ? 'Responds only when @mentioned or directly replied to.'
                    : 'Auto-replies to messages here (skips replies & @mentions to other humans).'}
                </p>
              </div>
              <input
                type="checkbox"
                disabled={busy}
                checked={requireMention}
                onChange={(e) => void saveBotConfig({ botRequireMention: e.target.checked })}
                className="mt-0.5 h-4 w-4 shrink-0 accent-purple-500 cursor-pointer"
              />
            </label>

            <p className="text-[10px] text-[#6e7d96] leading-snug">
              Explicitly @mentioning any other enabled bot still lets that bot reply.
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}
