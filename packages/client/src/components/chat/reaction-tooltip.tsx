'use client';

import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  parseCustomReactionId,
  type CustomEmojiDTO,
  type MemberDTO,
  type PublicUser,
  type SelfUser,
} from '@guildly/shared';

export interface ReactionAnchorRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

const MAX_DISPLAYED_NAMES = 10;

export function resolveReactionUserNames(
  userIds: string[],
  members: Record<string, MemberDTO>,
  self: SelfUser | null,
  fallbackAuthors: Map<string, PublicUser>,
): string[] {
  return userIds.map((uid) => {
    const member = members[uid];
    if (member) {
      return member.nickname ?? member.user.displayName ?? member.user.username;
    }
    if (self && self.id === uid) {
      return self.displayName ?? self.username;
    }
    const author = fallbackAuthors.get(uid);
    if (author) {
      return author.displayName ?? author.username;
    }
    return 'Former Member';
  });
}

export function formatReactionNames(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length <= MAX_DISPLAYED_NAMES) {
    return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
  }
  const remaining = names.length - MAX_DISPLAYED_NAMES;
  return `${names.slice(0, MAX_DISPLAYED_NAMES).join(', ')}, and ${remaining} more`;
}

export function ReactionTooltip({
  emoji,
  customEmoji,
  names,
  anchorRect,
}: {
  emoji: string;
  customEmoji?: CustomEmojiDTO | null;
  names: string[];
  anchorRect: ReactionAnchorRect;
}) {
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const namesText = formatReactionNames(names);
  const isCustomReaction = Boolean(parseCustomReactionId(emoji));

  useLayoutEffect(() => {
    const el = tooltipRef.current;
    if (!el) return;

    const pad = 8;
    const tipRect = el.getBoundingClientRect();
    const rawLeft = anchorRect.left + anchorRect.width / 2 - tipRect.width / 2;
    const maxLeft = Math.max(pad, window.innerWidth - tipRect.width - pad);
    const left = Math.min(Math.max(pad, rawLeft), maxLeft);

    const aboveTop = anchorRect.top - tipRect.height - 6;
    const belowTop = anchorRect.bottom + 6;
    const maxTop = Math.max(pad, window.innerHeight - tipRect.height - pad);
    const top = aboveTop >= pad ? aboveTop : Math.min(belowTop, maxTop);

    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = 'visible';
  }, [anchorRect, emoji, namesText]);

  if (typeof document === 'undefined' || !namesText) return null;

  return createPortal(
    <div
      ref={tooltipRef}
      role="tooltip"
      style={{ top: anchorRect.top, left: anchorRect.left, visibility: 'hidden' }}
      className="pointer-events-none fixed z-50 max-w-[260px] rounded-xl border border-cyan-500/35 bg-[#0b1320]/95 px-2.5 py-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.75)] backdrop-blur-md"
    >
      <div className="flex items-center gap-2">
        {customEmoji ? (
          <img
            src={customEmoji.url}
            alt={`:${customEmoji.name}:`}
            className="w-6 h-6 object-contain shrink-0"
          />
        ) : isCustomReaction ? (
          <span className="text-[11px] font-mono text-[#8b95a7] shrink-0">:deleted:</span>
        ) : (
          <span className="text-base leading-none shrink-0">{emoji}</span>
        )}
        <p className="text-[11px] leading-snug text-[#c8d7ea]">
          <span className="font-semibold text-white">{namesText}</span>{' '}
          <span className="text-[#8ba1bd]">
            reacted{customEmoji ? ` with :${customEmoji.name}:` : ''}
          </span>
        </p>
      </div>
    </div>,
    document.body,
  );
}
