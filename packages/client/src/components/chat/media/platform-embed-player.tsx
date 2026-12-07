'use client';

import { useState } from 'react';
import { safeHttpUrl, type LinkPreviewMedia } from '@guildly/shared';

export interface PlatformEmbedPlayerProps {
  media: LinkPreviewMedia;
  title?: string;
  domain?: string;
  url?: string;
}

const PLATFORM_CONFIG: Record<
  LinkPreviewMedia['type'],
  {
    name: string;
    badgeBg: string;
    badgeText: string;
    brandColor: string;
    icon: React.ReactNode;
  }
> = {
  youtube: {
    name: 'YouTube',
    badgeBg: 'bg-red-600/20',
    badgeText: 'text-red-400',
    brandColor: 'bg-red-600 hover:bg-red-500',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
      </svg>
    ),
  },
  spotify: {
    name: 'Spotify',
    badgeBg: 'bg-emerald-600/20',
    badgeText: 'text-emerald-400',
    brandColor: 'bg-[#1DB954] hover:bg-[#1ed760]',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
      </svg>
    ),
  },
  vimeo: {
    name: 'Vimeo',
    badgeBg: 'bg-sky-600/20',
    badgeText: 'text-sky-400',
    brandColor: 'bg-sky-500 hover:bg-sky-400',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M22.396 7.164c-.093 2.026-1.507 4.8-4.245 8.32C15.323 19.161 12.935 21 10.985 21c-1.214 0-2.24-1.12-3.079-3.359-.56-2.053-1.119-4.073-1.68-6.059-.62-2.148-1.288-3.22-2.007-3.22-.155 0-.698.326-1.632.979L1.4 7.898C2.52 6.918 3.639 5.922 4.757 4.908c1.552-1.336 2.703-2.036 3.45-2.099 1.832-.155 2.953.948 3.36 3.312.435 2.551.745 4.148.932 4.788.56 2.364 1.18 3.548 1.866 3.548.528 0 1.243-.807 2.144-2.424.901-1.615 1.384-2.843 1.446-3.682.124-1.368-.404-2.052-1.585-2.052-.56 0-1.15.124-1.772.373 1.15-3.76 3.326-5.548 6.53-5.362 2.392.155 3.518 1.583 3.376 4.283l-.008.071z" />
      </svg>
    ),
  },
  soundcloud: {
    name: 'SoundCloud',
    badgeBg: 'bg-orange-600/20',
    badgeText: 'text-orange-400',
    brandColor: 'bg-[#ff5500] hover:bg-[#ff6a1f]',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M1.175 12.225c-.051 0-.094.045-.102.1l-.299 3.491.299 3.434c.008.055.051.096.102.096.054 0 .097-.041.103-.096l.332-3.434-.332-3.491c-.006-.055-.049-.1-.103-.1zm1.758-1.547c-.066 0-.12.051-.129.117l-.293 5.021.293 4.965c.009.066.063.117.129.117.068 0 .122-.051.13-.117l.328-4.965-.328-5.021c-.008-.066-.062-.117-.13-.117zm1.88-1.076c-.078 0-.143.061-.151.139l-.271 6.102.271 6.045c.008.078.073.139.151.139.08 0 .144-.061.152-.139l.307-6.045-.307-6.102c-.008-.078-.072-.139-.152-.139zm1.94-.52c-.092 0-.166.071-.174.162l-.25 6.621.25 6.565c.008.091.082.162.174.162.093 0 .167-.071.174-.162l.288-6.565-.288-6.621c-.007-.091-.081-.162-.174-.162zm1.94-.092c-.104 0-.188.082-.195.185l-.229 6.713.229 6.657c.007.103.091.185.195.185.105 0 .189-.082.196-.185l.269-6.657-.269-6.713c-.007-.103-.091-.185-.196-.185zm2.348-1.564c-.115 0-.21.092-.218.207l-.207 8.277.207 8.22c.008.115.103.207.218.207.116 0 .211-.092.219-.207l.25-8.22-.25-8.277c-.008-.115-.103-.207-.219-.207zm1.94-.153c-.128 0-.232.102-.239.23l-.186 8.43.186 8.373c.007.128.111.23.239.23.129 0 .233-.102.24-.23l.23-8.373-.23-8.43c-.007-.128-.111-.23-.24-.23zm7.019-4.273c-.452 0-.889.076-1.3.213-.342-1.921-2.015-3.37-4.032-3.37-.585 0-1.139.123-1.642.344-.131.057-.179.16-.179.288v15.35c.023.109.117.189.23.189h6.923c2.761 0 5-2.239 5-5s-2.239-5-5-5z" />
      </svg>
    ),
  },
  tiktok: {
    name: 'TikTok',
    badgeBg: 'bg-pink-600/20',
    badgeText: 'text-pink-400',
    brandColor: 'bg-[#fe2c55] hover:bg-[#ff4669]',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z" />
      </svg>
    ),
  },
  twitch: {
    name: 'Twitch',
    badgeBg: 'bg-purple-600/20',
    badgeText: 'text-purple-400',
    brandColor: 'bg-[#9146ff] hover:bg-[#a970ff]',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0 1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z" />
      </svg>
    ),
  },
  reddit: {
    name: 'Reddit',
    badgeBg: 'bg-orange-600/20',
    badgeText: 'text-orange-400',
    brandColor: 'bg-[#ff4500] hover:bg-[#ff571a]',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0zm5.01 4.744c.688 0 1.25.561 1.25 1.249a1.25 1.25 0 0 1-2.498.056l-2.597-.547-.8 3.747c1.824.07 3.48.632 4.674 1.488.308-.309.73-.491 1.207-.491.968 0 1.754.786 1.754 1.754 0 .716-.435 1.333-1.01 1.614a3.111 3.111 0 0 1 .042.52c0 2.694-3.13 4.87-7.004 4.87-3.874 0-7.004-2.176-7.004-4.87 0-.183.015-.366.043-.534A1.748 1.748 0 0 1 4.028 12c0-.968.786-1.754 1.754-1.754.463 0 .898.196 1.207.49 1.207-.883 2.878-1.43 4.744-1.487l.885-4.182a.342.342 0 0 1 .14-.197.35.35 0 0 1 .238-.042l2.906.617a1.214 1.214 0 0 1 1.108-.701zM9.25 12C8.561 12 8 12.562 8 13.25c0 .687.561 1.248 1.25 1.248.687 0 1.248-.561 1.248-1.249 0-.688-.561-1.249-1.249-1.249zm5.5 0c-.687 0-1.248.561-1.248 1.25 0 .687.561 1.248 1.249 1.248.688 0 1.249-.561 1.249-1.249 0-.687-.562-1.249-1.25-1.249zm-5.466 3.99a.327.327 0 0 0-.231.094.33.33 0 0 0 0 .463c.842.842 2.484.913 2.961.913.477 0 2.105-.056 2.961-.913a.361.361 0 0 0 .029-.463.33.33 0 0 0-.464 0c-.547.533-1.684.73-2.512.73-.828 0-1.979-.196-2.512-.73a.326.326 0 0 0-.232-.095z" />
      </svg>
    ),
  },
  video: {
    name: 'Video',
    badgeBg: 'bg-indigo-600/20',
    badgeText: 'text-indigo-400',
    brandColor: 'bg-indigo-600 hover:bg-indigo-500',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M8 5v14l11-7z" />
      </svg>
    ),
  },
  audio: {
    name: 'Audio',
    badgeBg: 'bg-indigo-600/20',
    badgeText: 'text-indigo-400',
    brandColor: 'bg-indigo-600 hover:bg-indigo-500',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
      </svg>
    ),
  },
  gif: {
    name: 'GIF',
    badgeBg: 'bg-cyan-600/20',
    badgeText: 'text-cyan-300',
    brandColor: 'bg-cyan-600 hover:bg-cyan-500',
    icon: (
      <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
        <path d="M11.5 9H13v6h-1.5V9zM9 9H6c-.6 0-1 .5-1 1v4c0 .5.4 1 1 1h3c.6 0 1-.5 1-1v-2H8.5v1.5h-2v-3H10V10c0-.5-.4-1-1-1zm10 1.5V9h-4.5v6H16v-2h2v-1.5h-2v-1h3z" />
      </svg>
    ),
  },
};

export function PlatformEmbedPlayer({ media, title, domain, url }: PlatformEmbedPlayerProps) {
  const [isLoaded, setIsLoaded] = useState(false);

  const config = PLATFORM_CONFIG[media.type] ?? PLATFORM_CONFIG.youtube;

  // Compute autoplay URL when clicked
  function getAutoplayUrl(): string | null {
    const safeEmbed = safeHttpUrl(media.embedUrl);
    if (!safeEmbed) return null;
    try {
      const u = new URL(safeEmbed);
      if (media.type === 'youtube') {
        u.searchParams.set('autoplay', '1');
      } else if (media.type === 'vimeo') {
        u.searchParams.set('autoplay', '1');
      } else if (media.type === 'soundcloud') {
        u.searchParams.set('auto_play', 'true');
      } else if (media.type === 'tiktok') {
        u.searchParams.set('autoplay', '1');
        u.searchParams.set('music_info', '1');
        u.searchParams.set('description', '1');
        u.searchParams.set('rel', '0');
      } else if (media.type === 'twitch') {
        const parentHost =
          typeof window !== 'undefined' && window.location.hostname
            ? window.location.hostname
            : 'localhost';
        u.searchParams.set('parent', parentHost);
        u.searchParams.set('autoplay', 'true');
        u.searchParams.set('muted', 'false');
      } else if (media.type === 'reddit') {
        u.searchParams.set('embed', 'true');
        u.searchParams.set('theme', 'dark');
        u.searchParams.set('showmedia', 'true');
      }
      return u.toString();
    } catch {
      return null;
    }
  }

  const safeExternalUrl = safeHttpUrl(url);
  const safeThumbnailUrl = safeHttpUrl(media.thumbnail);

  // Determine iframe height based on platform
  const isSpotifyTrack = media.type === 'spotify' && media.embedUrl?.includes('/track/');
  const isSpotifyGeneral = media.type === 'spotify';
  const isSoundCloud = media.type === 'soundcloud';
  const isTikTok = media.type === 'tiktok';
  const isReddit = media.type === 'reddit';

  const containerClass = isTikTok
    ? 'relative w-full max-w-[325px] overflow-hidden rounded-xl border border-[#232a3b] bg-[#090b10] shadow-md'
    : 'relative w-full max-w-2xl overflow-hidden rounded-xl border border-[#232a3b] bg-[#090b10] shadow-md';
  let iframeHeight = 'aspect-video w-full';

  if (isSpotifyTrack) {
    iframeHeight = 'h-[152px] w-full';
  } else if (isSpotifyGeneral) {
    iframeHeight = 'h-[352px] w-full';
  } else if (isSoundCloud) {
    iframeHeight = 'h-[166px] w-full';
  } else if (isTikTok) {
    iframeHeight = 'aspect-[9/16] w-full max-h-[580px]';
  } else if (isReddit) {
    iframeHeight = 'h-[520px] w-full';
  }

  const autoplayUrl = getAutoplayUrl();

  if (isLoaded && autoplayUrl) {
    return (
      <div className={containerClass}>
        <iframe
          src={autoplayUrl}
          className={iframeHeight}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
          allowFullScreen
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-forms"
          loading="lazy"
          title={title || `${config.name} Embed`}
        />
      </div>
    );
  }

  const facadeAspectClass = isSpotifyTrack || isSoundCloud
    ? 'h-32'
    : isTikTok
      ? 'aspect-[9/16] max-h-[580px]'
      : isReddit && !safeThumbnailUrl
        ? 'h-44'
        : 'aspect-video';

  // Click-to-load Facade
  return (
    <div
      onClick={() => {
        if (autoplayUrl) setIsLoaded(true);
      }}
      className={`${containerClass} group cursor-pointer transition-all hover:border-indigo-500/50 hover:shadow-indigo-500/10`}
    >
      <div className={`relative ${facadeAspectClass} w-full overflow-hidden bg-[#10131c]`}>
        {/* Backdrop thumbnail if available */}
        {safeThumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={safeThumbnailUrl}
            alt={title || config.name}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#121622] to-[#090b10] text-[#424c65]">
            {config.icon}
          </div>
        )}

        {/* Gradient vignette */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/50" />

        {/* Platform Badge (Top Left) */}
        <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 rounded-md border border-white/10 bg-black/60 px-2 py-0.5 backdrop-blur-xs">
          <span className="text-[10px] font-semibold text-white">{config.name}</span>
        </div>

        {/* External Link (Top Right) */}
        {safeExternalUrl && (
          <a
            href={safeExternalUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            title="Open original link"
            className="absolute top-2.5 right-2.5 rounded-md border border-white/10 bg-black/60 p-1 text-slate-300 hover:text-white hover:bg-black/80 backdrop-blur-xs"
          >
            <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 24 24">
              <path d="M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z" />
            </svg>
          </a>
        )}

        {/* Large Play Button (Center) */}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
          <div
            className={`flex h-13 w-13 items-center justify-center rounded-full text-white shadow-xl transition-transform duration-200 group-hover:scale-110 ${config.brandColor}`}
          >
            {config.icon}
          </div>
          <span className="rounded-full bg-black/60 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 backdrop-blur-xs group-hover:text-white">
            Click to load player
          </span>
        </div>

        {/* Title bar (Bottom) */}
        {title && (
          <div className="absolute bottom-2 inset-x-3 truncate text-xs font-semibold text-white drop-shadow-md">
            {title}
            {domain && <span className="ml-1.5 font-normal text-slate-300 text-[11px]">({domain})</span>}
          </div>
        )}
      </div>
    </div>
  );
}
