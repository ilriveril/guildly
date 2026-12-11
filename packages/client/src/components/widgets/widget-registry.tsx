'use client';

import { useEffect, useState, type ComponentType } from 'react';
import { createPortal } from 'react-dom';
import {
  Permissions,
  decodeHtmlEntities,
  extractMessageWidgets,
  hasPermission,
  safeHttpUrl,
  type AttachmentWidgetPayload,
  type LinkPreviewWidgetPayload,
  type MessageWidget,
  type WebhookCardWidgetPayload,
} from '@guildly/shared';
import { api } from '@/lib/api';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { useGuildStore } from '@/stores/guild-store';
import { CustomAudioPlayer, CustomVideoPlayer, GifPlayer, PlatformEmbedPlayer } from '@/components/chat/media';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';

export interface WidgetRendererProps<W extends MessageWidget = MessageWidget> {
  messageId: string;
  widget: W;
}

/* ------------------------------------------------------------------ */
/* 1. Incoming Webhook Card Widget                                     */
/* ------------------------------------------------------------------ */

const WEBHOOK_STATUS_STYLES: Record<
  WebhookCardWidgetPayload['status'],
  { border: string; badge: string }
> = {
  info: {
    border: 'border-l-4 border-l-indigo-500 border-[#232a3b]',
    badge: 'bg-indigo-500/20 text-indigo-300',
  },
  success: {
    border: 'border-l-4 border-l-emerald-500 border-[#232a3b]',
    badge: 'bg-emerald-500/20 text-emerald-300',
  },
  warning: {
    border: 'border-l-4 border-l-amber-500 border-[#232a3b]',
    badge: 'bg-amber-500/20 text-amber-300',
  },
  error: {
    border: 'border-l-4 border-l-rose-500 border-[#232a3b]',
    badge: 'bg-rose-500/20 text-rose-300',
  },
};

export function isDefaultEmptyWebhookCard(widget: WebhookCardWidgetPayload): boolean {
  return (
    widget.title === 'Webhook Notification' &&
    !widget.body?.trim() &&
    !safeHttpUrl(widget.url) &&
    widget.fields.length === 0
  );
}

function WebhookCardWidget({ widget }: WidgetRendererProps<WebhookCardWidgetPayload>) {
  if (isDefaultEmptyWebhookCard(widget)) return null;

  const style = WEBHOOK_STATUS_STYLES[widget.status] ?? WEBHOOK_STATUS_STYLES.info;
  const safeWebhookUrl = safeHttpUrl(widget.url);

  return (
    <div className={`mt-2 w-full max-w-xl min-w-0 rounded-xl border bg-[#0d1017] p-3.5 shadow-md space-y-2 ${style.border}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8b95a7]">
          ⚡ {widget.source}
        </span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${style.badge}`}>
          {widget.status}
        </span>
      </div>

      <div className="text-sm font-semibold text-white">
        {safeWebhookUrl ? (
          <a
            href={safeWebhookUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-300 hover:underline"
          >
            {widget.title} ↗
          </a>
        ) : (
          widget.title
        )}
      </div>

      {widget.body && <p className="text-xs text-[#cfd6e6] leading-relaxed">{widget.body}</p>}

      {widget.fields.length > 0 && (
        <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-[#1e2433]">
          {widget.fields.map((f, idx) => (
            <div key={idx} className="min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-[#6e778c]">{f.label}</div>
              <div className="text-xs font-medium text-white truncate">{f.value}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 2. Safe Web Link Preview & Rich Media Widget                        */
/* ------------------------------------------------------------------ */

function LinkPreviewWidget({ messageId, widget }: WidgetRendererProps<LinkPreviewWidgetPayload>) {
  const self = useGuildStore((s) => s.self);
  const selfId = self?.id;
  const permissions = useGuildStore((s) => s.permissions);
  const channels = useGuildStore((s) => s.channels);
  const activeChannelId = useGuildStore((s) => s.activeChannelId);
  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const [dismissing, setDismissing] = useState(false);

  const activeChannel = channels.find((c) => c.id === activeChannelId);
  const channelPerms = resolveChannelPermissions(
    permissions,
    activeChannel,
    buildSelfViewer(self, members, roles),
  );

  const canDismiss =
    (widget.authorId && widget.authorId === selfId) ||
    hasPermission(channelPerms, Permissions.MANAGE_MESSAGES);

  async function handleDismiss(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (dismissing) return;
    setDismissing(true);
    try {
      await api.post(`/api/messages/${messageId}/widget-action`, {
        widgetId: widget.id,
        action: 'dismiss',
      });
    } catch (err) {
      console.error('Failed to dismiss link preview', err);
      setDismissing(false);
    }
  }

  const hasPlatformEmbed =
    widget.media &&
    (widget.media.type === 'youtube' ||
      widget.media.type === 'spotify' ||
      widget.media.type === 'vimeo' ||
      widget.media.type === 'soundcloud' ||
      widget.media.type === 'tiktok' ||
      widget.media.type === 'twitch' ||
      widget.media.type === 'reddit');

  const isGif = widget.media?.type === 'gif';
  const isDirectVideo = widget.media?.type === 'video';
  const isDirectAudio = widget.media?.type === 'audio';
  const displayTitle = decodeHtmlEntities(widget.title);
  const displayDescription = widget.description ? decodeHtmlEntities(widget.description) : undefined;
  const displaySiteName = widget.siteName ? decodeHtmlEntities(widget.siteName) : undefined;

  if (isGif) {
    const gifSrc = safeHttpUrl(widget.media?.streamUrl || widget.image?.url || widget.url);
    const mp4Src = safeHttpUrl(widget.media?.mp4Url) ?? undefined;
    const posterSrc = safeHttpUrl(widget.media?.posterUrl) ?? undefined;
    const externalHref = safeHttpUrl(widget.url);
    if (!gifSrc) return null;

    return (
      <div className="mt-1.5 inline-flex max-w-md min-w-0 flex-col">
        <div className="group relative inline-block overflow-hidden rounded-xl border border-[#232a3b] bg-[#080b11] shadow-md hover:border-cyan-500/40 transition-colors">
          <GifPlayer
            src={gifSrc}
            mp4Url={mp4Src}
            posterUrl={posterSrc}
            alt={displayTitle || 'GIF'}
            width={widget.media?.width ?? widget.image?.width}
            height={widget.media?.height ?? widget.image?.height}
            mediaClassName="block max-h-72 w-auto max-w-full object-contain"
          />

          {/* Subtle source badge on hover */}
          <div className="pointer-events-none absolute top-2 left-2 rounded-md border border-white/10 bg-black/65 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white/90 opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100">
            {displaySiteName || 'GIF'}
          </div>

          {/* Hover actions: open source & dismiss */}
          <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {externalHref && (
              <a
                href={externalHref}
                target="_blank"
                rel="noopener noreferrer"
                title={displayTitle ? `Open "${displayTitle}"` : 'Open original GIF'}
                className="flex h-6 w-6 items-center justify-center rounded-md border border-white/15 bg-black/70 text-[11px] text-slate-200 hover:bg-black/90 hover:text-white backdrop-blur-xs transition-colors"
              >
                ↗
              </a>
            )}
            {canDismiss && (
              <button
                type="button"
                onClick={handleDismiss}
                disabled={dismissing}
                title="Dismiss GIF"
                className="flex h-6 w-6 items-center justify-center rounded-md border border-white/15 bg-black/70 text-xs text-slate-200 hover:bg-rose-600/80 hover:text-white backdrop-blur-xs transition-colors cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2 w-full max-w-xl min-w-0 space-y-2">
      {/* Platform Embed Player (YouTube, Spotify, Vimeo, SoundCloud, TikTok, Twitch, Reddit) */}
      {hasPlatformEmbed && (
        <PlatformEmbedPlayer
          media={widget.media!}
          title={displayTitle}
          domain={widget.domain}
          url={widget.url}
        />
      )}

      {/* Direct Video Stream Player */}
      {isDirectVideo && (
        <CustomVideoPlayer
          src={widget.media?.streamUrl || widget.url}
          poster={widget.media?.thumbnail || widget.image?.url}
          filename={displayTitle}
          aspectRatio={widget.media?.aspectRatio || '16/9'}
        />
      )}

      {/* Direct Audio Stream Player */}
      {isDirectAudio && (
        <CustomAudioPlayer
          src={widget.media?.streamUrl || widget.url}
          title={displayTitle}
          subtitle={displaySiteName || widget.domain}
        />
      )}

      {/* OpenGraph Rich Summary Card (for articles, websites, or non-platform links) */}
      {!hasPlatformEmbed && !isDirectVideo && (
        <div className="relative rounded-xl border border-[#232a3b] bg-[#0d1017] p-3 shadow-md hover:border-indigo-500/40 transition-colors">
          {/* Header: Favicon, Domain, Dismiss */}
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2 min-w-0">
              {safeHttpUrl(widget.favicon) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={safeHttpUrl(widget.favicon)!}
                  alt=""
                  className="h-4 w-4 rounded-xs shrink-0 object-contain"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = 'none';
                  }}
                />
              ) : (
                <span className="text-[10px]">🌐</span>
              )}
              <span className="truncate text-[10px] font-mono uppercase tracking-wider text-[#8b95a7]">
                {displaySiteName || widget.domain}
              </span>
            </div>

            {canDismiss && (
              <button
                type="button"
                onClick={handleDismiss}
                disabled={dismissing}
                title="Dismiss preview"
                className="h-5 w-5 flex items-center justify-center rounded text-[#6e778c] hover:bg-white/10 hover:text-white cursor-pointer transition-colors"
              >
                ×
              </button>
            )}
          </div>

          {safeHttpUrl(widget.url) ? (
            <a
              href={safeHttpUrl(widget.url)!}
              target="_blank"
              rel="noopener noreferrer"
              className="block group"
            >
              <div className="text-xs font-semibold text-indigo-300 group-hover:underline">
                {displayTitle} ↗
              </div>
              {displayDescription && (
                <div className="text-[11px] text-[#9aa3b5] mt-1 line-clamp-3 leading-relaxed">
                  {displayDescription}
                </div>
              )}
            </a>
          ) : (
            <div className="block">
              <div className="text-xs font-semibold text-white">{displayTitle}</div>
              {displayDescription && (
                <div className="text-[11px] text-[#9aa3b5] mt-1 line-clamp-3 leading-relaxed">
                  {displayDescription}
                </div>
              )}
            </div>
          )}

          {/* Lead hero image (when not video/audio) */}
          {safeHttpUrl(widget.image?.url) && !isDirectAudio && (
            <div className="mt-2.5 overflow-hidden rounded-lg border border-[#1e2433]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={safeHttpUrl(widget.image?.url)!}
                alt={displayTitle}
                className="max-h-64 w-full object-cover"
                loading="lazy"
              />
            </div>
          )}
        </div>
      )}

      {/* Dismiss button for platform/video embeds */}
      {(hasPlatformEmbed || isDirectVideo) && canDismiss && (
        <div className="flex justify-end pr-1">
          <button
            type="button"
            onClick={handleDismiss}
            disabled={dismissing}
            className="text-[10px] text-[#6e778c] hover:text-rose-400 cursor-pointer"
          >
            Dismiss preview
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 6. Sovereign File, Video, Audio & Image Attachment Widget           */
/* ------------------------------------------------------------------ */

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function AttachmentWidget({ widget }: WidgetRendererProps<AttachmentWidgetPayload>) {
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    if (!lightboxOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lightboxOpen]);

  // 1. Direct Video Attachment
  if (widget.isVideo || widget.mimeType.startsWith('video/')) {
    return (
      <div className="mt-2 w-full max-w-xl min-w-0">
        <CustomVideoPlayer src={widget.url} filename={widget.filename} />
      </div>
    );
  }

  // 2. Direct Audio Attachment
  if (widget.isAudio || widget.mimeType.startsWith('audio/')) {
    return (
      <div className="mt-2 w-full max-w-xl min-w-0">
        <CustomAudioPlayer
          src={widget.url}
          filename={widget.filename}
          subtitle={`${formatFileSize(widget.sizeBytes)} · ${widget.mimeType}`}
        />
      </div>
    );
  }

  // 3. Image Attachment (with lightbox)
  if (widget.isImage) {
    const isAnimatedGif =
      widget.mimeType.toLowerCase() === 'image/gif' || /\.gif(\?.*)?$/i.test(widget.filename);

    return (
      <div className="mt-2 w-full max-w-md min-w-0">
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          className="group relative flex w-full max-w-full flex-col overflow-hidden rounded-xl border border-[#232a3b] bg-[#0d1017] hover:border-indigo-500/50 transition-colors cursor-pointer text-left"
        >
          <div className="flex w-full items-center justify-center bg-[#080b11]">
            {isAnimatedGif ? (
              <GifPlayer
                src={widget.url}
                alt={widget.filename}
                mediaClassName="max-h-72 w-auto max-w-full object-contain"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={widget.url}
                alt={widget.filename}
                className="max-h-72 w-auto max-w-full object-contain"
              />
            )}
          </div>
          <div className="flex w-full items-center justify-between gap-3 border-t border-[#1e2433] bg-[#0d1017]/95 px-3 py-1.5 text-[11px] text-[#9aa3b5]">
            <span className="truncate font-medium text-white">{widget.filename}</span>
            <span className="font-mono text-[10px] text-[#6e778c] shrink-0">
              {formatFileSize(widget.sizeBytes)} · SHA256:{widget.sha256.slice(0, 8)}
            </span>
          </div>
        </button>

        {lightboxOpen &&
          typeof document !== 'undefined' &&
          createPortal(
            // Portal to body so message bubble backdrop-blur doesn't trap fixed positioning
            <ModalBackdrop
              role="dialog"
              aria-modal="true"
              aria-label={`Image preview: ${widget.filename}`}
              className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm p-6 sm:p-10"
              onClose={() => setLightboxOpen(false)}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxOpen(false);
                }}
                aria-label="Close image preview"
                title="Close (Esc)"
                className="fixed top-4 right-4 z-10 h-9 w-9 rounded-full border border-white/15 bg-black/60 hover:bg-black/85 text-white/80 hover:text-white flex items-center justify-center text-base transition-colors cursor-pointer"
              >
                ✕
              </button>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={widget.url}
                alt={widget.filename}
                className="max-h-[78vh] max-w-[85vw] rounded-xl border border-[#232a3b] shadow-2xl object-contain"
                onClick={(e) => e.stopPropagation()}
              />
              <div
                className="mt-3 flex flex-wrap items-center justify-center gap-3 text-xs text-white"
                onClick={(e) => e.stopPropagation()}
              >
                <span>{widget.filename}</span>
                <span className="font-mono text-[#8b95a7]">{formatFileSize(widget.sizeBytes)}</span>
                <a
                  href={widget.url}
                  download={widget.filename}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1 text-xs font-medium text-white"
                >
                  Download Original
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1 text-xs font-medium text-[#c5cde0] hover:text-white cursor-pointer"
                >
                  Close
                </button>
              </div>
            </ModalBackdrop>,
            document.body,
          )}
      </div>
    );
  }

  // 4. Generic File Download Box
  return (
    <div className="mt-2 max-w-md flex items-center justify-between gap-3 rounded-xl border border-[#232a3b] bg-[#0d1017] px-3.5 py-2.5 shadow-sm">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="h-9 w-9 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-sm shrink-0">
          📄
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white truncate">{widget.filename}</div>
          <div className="text-[10px] font-mono text-[#6e778c]">
            {formatFileSize(widget.sizeBytes)} · {widget.mimeType} · sha256:{widget.sha256.slice(0, 8)}
          </div>
        </div>
      </div>
      <a
        href={widget.url}
        download={widget.filename}
        className="rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 px-2.5 py-1 text-xs font-medium text-indigo-200 shrink-0"
      >
        Download
      </a>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Central Client Widget Registry Map                                  */
/* ------------------------------------------------------------------ */

export const WIDGET_RENDERERS: {
  [K in MessageWidget['type']]: ComponentType<WidgetRendererProps<Extract<MessageWidget, { type: K }>>>;
} = {
  'webhook-card': WebhookCardWidget,
  'link-preview': LinkPreviewWidget,
  attachment: AttachmentWidget,
};

export function MessageWidgetsRenderer({
  messageId,
  metadata,
}: {
  messageId: string;
  metadata: unknown;
}) {
  const widgets = extractMessageWidgets(metadata).filter(
    (widget) => widget.type !== 'webhook-card' || !isDefaultEmptyWebhookCard(widget),
  );
  if (widgets.length === 0) return null;

  return (
    <div className="space-y-2">
      {widgets.map((widget) => {
        const Renderer = WIDGET_RENDERERS[widget.type] as ComponentType<WidgetRendererProps> | undefined;
        if (!Renderer) return null;
        return <Renderer key={widget.id} messageId={messageId} widget={widget} />;
      })}
    </div>
  );
}
