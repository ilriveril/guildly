'use client';

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  CUSTOM_EMOJI_TOKEN_REGEX,
  isEmojiOnlyMessage,
  type CustomEmojiDTO,
} from '@guildly/shared';
import { useGuildStore } from '@/stores/guild-store';

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = code;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Graceful fallback if clipboard access is denied in insecure contexts
    }
  }

  return (
    <div className="my-1.5 rounded-xl border border-[#232a3b] bg-[#090b10] overflow-hidden">
      <div className="flex items-center justify-between border-b border-[#1c2230] bg-[#11141c] px-3 py-1 text-[10px] font-mono text-[#8b95a7]">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={copy}
          className="text-indigo-400 hover:text-indigo-300 font-sans font-medium cursor-pointer"
        >
          {copied ? 'Copied ✓' : 'Copy'}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto text-xs font-mono text-[#e6e9f0] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function CustomEmojiTooltip({
  emoji,
  anchorRect,
}: {
  emoji: CustomEmojiDTO;
  anchorRect: { top: number; bottom: number; left: number; width: number };
}) {
  const tipRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;
    const pad = 8;
    const rect = el.getBoundingClientRect();
    const rawLeft = anchorRect.left + anchorRect.width / 2 - rect.width / 2;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const left = Math.min(Math.max(pad, rawLeft), maxLeft);
    const aboveTop = anchorRect.top - rect.height - 8;
    const belowTop = anchorRect.bottom + 8;
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    const top = aboveTop >= pad ? aboveTop : Math.min(belowTop, maxTop);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = 'visible';
  }, [anchorRect, emoji.id]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      style={{ top: anchorRect.top, left: anchorRect.left, visibility: 'hidden' }}
      className="pointer-events-none fixed z-50 rounded-xl border border-[#2a3349] bg-[#0e1320]/95 px-3 py-2 shadow-[0_12px_32px_rgba(0,0,0,0.75)] backdrop-blur-md"
    >
      <div className="flex items-center gap-2.5">
        <img
          src={emoji.url}
          alt={`:${emoji.name}:`}
          className="w-11 h-11 object-contain shrink-0"
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-mono font-semibold text-white">:{emoji.name}:</span>
            {emoji.isAnimated && (
              <span className="text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-semibold">
                GIF
              </span>
            )}
          </div>
          {emoji.uploader?.displayName && (
            <div className="text-[10px] text-[#8b95a7] mt-0.5">
              Uploaded by {emoji.uploader.displayName}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function CustomEmojiInline({
  emoji,
  jumbo = false,
}: {
  emoji: CustomEmojiDTO;
  jumbo?: boolean;
}) {
  const [anchor, setAnchor] = useState<{
    top: number;
    bottom: number;
    left: number;
    width: number;
  } | null>(null);

  return (
    <span
      className={`inline-flex items-center justify-center align-middle ${
        jumbo ? 'mx-0.5' : 'mx-[1px]'
      }`}
      onMouseEnter={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setAnchor({
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          width: rect.width,
        });
      }}
      onMouseLeave={() => setAnchor(null)}
    >
      <img
        src={emoji.url}
        alt={`:${emoji.name}:`}
        draggable={false}
        className={
          jumbo
            ? 'w-12 h-12 object-contain select-none'
            : 'w-[22px] h-[22px] object-contain inline-block -mt-0.5 select-none'
        }
      />
      {anchor && <CustomEmojiTooltip emoji={emoji} anchorRect={anchor} />}
    </span>
  );
}

const SINGLE_CUSTOM_EMOJI_REGEX =
  /^<:([a-z0-9_]{2,32}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>$/i;

const INLINE_PATTERN =
  /(<https?:\/\/[^>\s]+>|<:[a-z0-9_]{2,32}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}>|`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|https?:\/\/[^\s<]+[^<.,:;"')\]\s]|@[a-zA-Z0-9_.-]+)/gi;

function renderInline(
  text: string,
  emojisById: ReadonlyMap<string, CustomEmojiDTO>,
  selfUsername?: string,
  selfDisplayName?: string,
  selfNickname?: string,
): ReactNode[] {
  const parts = text.split(INLINE_PATTERN);
  return parts.map((part, i) => {
    if (!part) return null;
    if (part.startsWith('<:') && part.endsWith('>')) {
      const m = SINGLE_CUSTOM_EMOJI_REGEX.exec(part);
      if (m) {
        const fallbackName = m[1]!;
        const id = m[2]!;
        const found = emojisById.get(id);
        if (found) {
          return <CustomEmojiInline key={i} emoji={found} />;
        }
        return <span key={i}>:{fallbackName}:</span>;
      }
    }
    if (part.startsWith('<http') && part.endsWith('>')) {
      const bareUrl = part.slice(1, -1);
      return (
        <a
          key={i}
          href={bareUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-indigo-400 hover:text-indigo-300 underline underline-offset-2 break-all opacity-90"
        >
          {bareUrl}
        </a>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={i}
          className="rounded border border-[#232a3b] bg-[#161a24] px-1.5 py-0.5 font-mono text-[12px] text-indigo-200"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-white">
          {renderInline(
            part.slice(2, -2),
            emojisById,
            selfUsername,
            selfDisplayName,
            selfNickname,
          )}
        </strong>
      );
    }
    if (part.startsWith('~~') && part.endsWith('~~') && part.length > 4) {
      return (
        <del key={i} className="text-[#8b95a7] line-through">
          {renderInline(
            part.slice(2, -2),
            emojisById,
            selfUsername,
            selfDisplayName,
            selfNickname,
          )}
        </del>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={i} className="italic text-[#d5dbe6]">
          {renderInline(
            part.slice(1, -1),
            emojisById,
            selfUsername,
            selfDisplayName,
            selfNickname,
          )}
        </em>
      );
    }
    if (/^https?:\/\//.test(part)) {
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="text-indigo-400 hover:text-indigo-300 underline underline-offset-2 break-all"
        >
          {part}
        </a>
      );
    }
    if (part.startsWith('@') && part.length > 1) {
      const lower = part.slice(1).toLowerCase();
      const isEveryone = lower === 'everyone' || lower === 'here';
      const isSelf =
        Boolean(selfUsername && lower === selfUsername.toLowerCase()) ||
        Boolean(selfDisplayName && lower === selfDisplayName.toLowerCase()) ||
        Boolean(selfNickname && lower === selfNickname.toLowerCase());

      if (isEveryone) {
        return (
          <span
            key={i}
            className="inline-flex items-center rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.2 font-medium text-amber-300 text-[11px] select-none"
          >
            {part}
          </span>
        );
      }
      if (isSelf) {
        return (
          <span
            key={i}
            className="inline-flex items-center rounded-md border border-indigo-400/60 bg-indigo-500/30 px-2 py-0.5 font-semibold text-indigo-100 text-xs shadow-[0_0_8px_rgba(99,102,241,0.3)] select-none"
          >
            {part}
          </span>
        );
      }
      return (
        <span
          key={i}
          className="inline-flex items-center rounded-md border border-indigo-400/35 bg-indigo-600/25 px-2 py-0.5 font-medium text-indigo-200 text-xs select-none"
        >
          {part}
        </span>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

function renderLines(
  block: string,
  blockIdx: number,
  emojisById: ReadonlyMap<string, CustomEmojiDTO>,
  selfUsername?: string,
  selfDisplayName?: string,
  selfNickname?: string,
): ReactNode {
  const lines = block.split('\n');
  return (
    <div key={blockIdx} className="space-y-1">
      {lines.map((line, lIdx) => {
        if (line.startsWith('> ')) {
          return (
            <blockquote
              key={lIdx}
              className="border-l-2 border-indigo-500/60 pl-3 text-[#aab3c4] italic"
            >
              {renderInline(
                line.slice(2),
                emojisById,
                selfUsername,
                selfDisplayName,
                selfNickname,
              )}
            </blockquote>
          );
        }
        return (
          <div key={lIdx} className="min-h-[1.25rem]">
            {renderInline(line, emojisById, selfUsername, selfDisplayName, selfNickname)}
          </div>
        );
      })}
    </div>
  );
}

function renderJumboEmojis(
  content: string,
  emojisById: ReadonlyMap<string, CustomEmojiDTO>,
): ReactNode {
  const tokenSplit = content.trim().split(
    /(<:[a-z0-9_]{2,32}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}>)/gi,
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5 py-0.5">
      {tokenSplit.map((part, idx) => {
        if (!part || !part.trim()) return null;
        const m = SINGLE_CUSTOM_EMOJI_REGEX.exec(part);
        if (m) {
          const fallbackName = m[1]!;
          const id = m[2]!;
          const found = emojisById.get(id);
          if (found) {
            return <CustomEmojiInline key={idx} emoji={found} jumbo />;
          }
          return (
            <span key={idx} className="text-sm font-mono text-[#9aa3b5]">
              :{fallbackName}:
            </span>
          );
        }
        return (
          <span key={idx} className="text-[44px] leading-none tracking-wide select-text">
            {part.trim()}
          </span>
        );
      })}
    </div>
  );
}

/**
 * Safe, zero-XSS Markdown renderer for Guildly chat messages with rich @ tagging
 * and Discord-style inline + jumbo custom emoji support.
 */
export function MarkdownContent({ content }: { content: string }) {
  const self = useGuildStore((s) => s.self);
  const members = useGuildStore((s) => s.members);
  const emojis = useGuildStore((s) => s.emojis);
  const myMember = self ? members[self.id] : undefined;

  const emojisById = useMemo(
    () => new Map(emojis.map((e) => [e.id, e])),
    [emojis],
  );

  // Fast path for emoji-only messages (Discord-style 48px jumbo emojis)
  if (!content.includes('```') && isEmojiOnlyMessage(content, 20)) {
    // Only render jumbo if all custom tokens resolve (or it's pure standard emojis);
    // if a custom emoji was deleted, still gracefully render its :name: fallback.
    CUSTOM_EMOJI_TOKEN_REGEX.lastIndex = 0;
    return renderJumboEmojis(content, emojisById);
  }

  const selfUsername = self?.username;
  const selfDisplayName = self?.displayName;
  const selfNickname = myMember?.nickname ?? undefined;

  const segments: ReactNode[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      segments.push(
        renderLines(
          content.slice(lastIndex, match.index),
          idx++,
          emojisById,
          selfUsername,
          selfDisplayName,
          selfNickname,
        ),
      );
    }
    segments.push(
      <CodeBlock key={idx++} lang={match[1] ?? ''} code={(match[2] ?? '').replace(/\n$/, '')} />,
    );
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < content.length) {
    segments.push(
      renderLines(
        content.slice(lastIndex),
        idx++,
        emojisById,
        selfUsername,
        selfDisplayName,
        selfNickname,
      ),
    );
  }

  return <div className="space-y-1 break-words">{segments}</div>;
}
