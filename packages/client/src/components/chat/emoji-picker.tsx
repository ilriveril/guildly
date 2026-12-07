'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatCustomReactionKey,
  parseCustomReactionId,
  type CustomEmojiDTO,
} from '@guildly/shared';
import {
  getRecentEmojis,
  recordRecentEmoji,
  STANDARD_EMOJI_CATEGORIES,
  STANDARD_EMOJIS,
  type StandardEmojiCategoryId,
  type StandardEmojiEntry,
} from '@/lib/standard-emojis';

export type EmojiSelection =
  | { kind: 'standard'; emoji: string; name: string }
  | { kind: 'custom'; emoji: CustomEmojiDTO };

export interface EmojiPickerProps {
  open: boolean;
  customEmojis: CustomEmojiDTO[];
  onClose: () => void;
  onSelect: (selection: EmojiSelection) => void;
  canManageEmojis?: boolean;
  onManageEmojis?: () => void;
  /** Optional wrapper positioning class (defaults to composer popover above-right). */
  className?: string;
}

type SectionKey = 'recent' | 'custom' | StandardEmojiCategoryId;

export function EmojiPicker({
  open,
  customEmojis,
  onClose,
  onSelect,
  canManageEmojis = false,
  onManageEmojis,
  className,
}: EmojiPickerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Partial<Record<SectionKey, HTMLDivElement | null>>>({});

  const [query, setQuery] = useState('');
  const [activeSection, setActiveSection] = useState<SectionKey>('custom');
  const [recentKeys, setRecentKeys] = useState<string[]>([]);
  const [hovered, setHovered] = useState<
    | { kind: 'custom'; emoji: CustomEmojiDTO }
    | { kind: 'standard'; emoji: string; name: string }
    | null
  >(null);

  const customById = useMemo(
    () => new Map(customEmojis.map((e) => [e.id, e])),
    [customEmojis],
  );
  const standardByEmoji = useMemo(
    () => new Map(STANDARD_EMOJIS.map((e) => [e.emoji, e])),
    [],
  );

  // Refresh recents and focus search when opened
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setHovered(null);
    const recents = getRecentEmojis();
    setRecentKeys(recents);
    setActiveSection(customEmojis.length > 0 ? 'custom' : recents.length > 0 ? 'recent' : 'smileys');
    requestAnimationFrame(() => searchRef.current?.focus());
  }, [open, customEmojis.length]);

  // Close on Escape or outside click
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    function handlePointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [open, onClose]);

  const resolvedRecents = useMemo(() => {
    const list: EmojiSelection[] = [];
    for (const key of recentKeys) {
      const customId = parseCustomReactionId(key);
      if (customId) {
        const found = customById.get(customId);
        if (found) list.push({ kind: 'custom', emoji: found });
      } else {
        const std = standardByEmoji.get(key);
        list.push({ kind: 'standard', emoji: key, name: std?.name ?? key });
      }
    }
    return list;
  }, [recentKeys, customById, standardByEmoji]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredCustom = useMemo(() => {
    if (!normalizedQuery) return customEmojis;
    return customEmojis.filter((e) => e.name.toLowerCase().includes(normalizedQuery));
  }, [customEmojis, normalizedQuery]);

  const filteredStandard = useMemo(() => {
    if (!normalizedQuery) return STANDARD_EMOJIS;
    return STANDARD_EMOJIS.filter(
      (e) =>
        e.name.includes(normalizedQuery) ||
        e.keywords.some((kw) => kw.includes(normalizedQuery)) ||
        e.emoji === normalizedQuery,
    );
  }, [normalizedQuery]);

  const standardByCategory = useMemo(() => {
    const grouped: Record<StandardEmojiCategoryId, StandardEmojiEntry[]> = {
      smileys: [],
      gestures: [],
      hearts: [],
      animals: [],
      food: [],
      activities: [],
      objects: [],
      symbols: [],
    };
    for (const item of STANDARD_EMOJIS) {
      grouped[item.category].push(item);
    }
    return grouped;
  }, []);

  function pickCustom(emoji: CustomEmojiDTO) {
    setRecentKeys(recordRecentEmoji(formatCustomReactionKey(emoji.id)));
    onSelect({ kind: 'custom', emoji });
  }

  function pickStandard(emoji: string, name: string) {
    setRecentKeys(recordRecentEmoji(emoji));
    onSelect({ kind: 'standard', emoji, name });
  }

  function jumpToSection(key: SectionKey) {
    setActiveSection(key);
    const el = sectionRefs.current[key];
    if (el && scrollRef.current) {
      scrollRef.current.scrollTo({
        top: Math.max(0, el.offsetTop - 8),
        behavior: 'smooth',
      });
    }
  }

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Emoji picker"
      className={
        className ??
        'absolute bottom-full right-0 mb-2 z-50 w-[356px] max-w-[calc(100vw-24px)] h-[410px] flex flex-col rounded-xl border border-[#232a3b] bg-[#121621]/95 shadow-2xl backdrop-blur-xl overflow-hidden'
      }
    >
      {/* Search Bar */}
      <div className="p-2.5 border-b border-[#1c2130] shrink-0">
        <div className="relative flex items-center">
          <svg
            className="w-3.5 h-3.5 text-[#6e778b] absolute left-2.5 pointer-events-none"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search emojis (e.g. fire, party)..."
            className="w-full rounded-lg border border-[#232a3b] bg-[#0b0e15] pl-8 pr-7 py-1.5 text-xs text-white placeholder-[#5e6778] focus:border-indigo-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 text-[#6e778b] hover:text-white text-xs cursor-pointer"
              aria-label="Clear search"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Category Jump Bar (hidden while searching) */}
      {!normalizedQuery && (
        <div className="flex items-center gap-0.5 px-2 py-1.5 border-b border-[#1c2130] bg-[#0e111a]/70 shrink-0 overflow-x-auto">
          {resolvedRecents.length > 0 && (
            <button
              type="button"
              onClick={() => jumpToSection('recent')}
              title="Frequently Used"
              className={`shrink-0 h-7 w-7 rounded-md flex items-center justify-center text-sm transition cursor-pointer ${
                activeSection === 'recent'
                  ? 'bg-indigo-600/25 text-indigo-300 ring-1 ring-indigo-500/40'
                  : 'text-[#8b95a7] hover:bg-[#1a1f2e] hover:text-white'
              }`}
            >
              🕒
            </button>
          )}
          <button
            type="button"
            onClick={() => jumpToSection('custom')}
            title="Guild Custom Emojis"
            className={`shrink-0 h-7 w-7 rounded-md flex items-center justify-center text-sm transition cursor-pointer ${
              activeSection === 'custom'
                ? 'bg-indigo-600/25 text-indigo-300 ring-1 ring-indigo-500/40'
                : 'text-[#8b95a7] hover:bg-[#1a1f2e] hover:text-white'
            }`}
          >
            {customEmojis[0] ? (
              <img
                src={customEmojis[0].url}
                alt=""
                className="w-4 h-4 object-contain"
              />
            ) : (
              '✨'
            )}
          </button>
          <div className="w-px h-4 bg-[#232a3b] mx-0.5 shrink-0" />
          {STANDARD_EMOJI_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => jumpToSection(cat.id)}
              title={cat.label}
              className={`shrink-0 h-7 w-7 rounded-md flex items-center justify-center text-sm transition cursor-pointer ${
                activeSection === cat.id
                  ? 'bg-indigo-600/25 text-white ring-1 ring-indigo-500/40'
                  : 'text-[#8b95a7] hover:bg-[#1a1f2e] hover:text-white'
              }`}
            >
              {cat.icon}
            </button>
          ))}
        </div>
      )}

      {/* Scrollable Grid */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 space-y-3 relative"
      >
        {normalizedQuery ? (
          <>
            {filteredCustom.length > 0 && (
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778b] mb-1.5 px-0.5">
                  Guild Custom ({filteredCustom.length})
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {filteredCustom.map((em) => (
                    <button
                      key={em.id}
                      type="button"
                      onClick={() => pickCustom(em)}
                      onMouseEnter={() => setHovered({ kind: 'custom', emoji: em })}
                      title={`:${em.name}:`}
                      className="h-9 w-9 rounded-lg flex items-center justify-center hover:bg-[#1e2436] transition cursor-pointer"
                    >
                      <img
                        src={em.url}
                        alt={`:${em.name}:`}
                        loading="lazy"
                        className="w-6 h-6 object-contain"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
            {filteredStandard.length > 0 && (
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778b] mb-1.5 px-0.5">
                  Standard Emojis ({filteredStandard.length})
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {filteredStandard.map((em) => (
                    <button
                      key={em.emoji}
                      type="button"
                      onClick={() => pickStandard(em.emoji, em.name)}
                      onMouseEnter={() =>
                        setHovered({ kind: 'standard', emoji: em.emoji, name: em.name })
                      }
                      title={`:${em.name}:`}
                      className="h-9 w-9 rounded-lg flex items-center justify-center text-xl hover:bg-[#1e2436] transition cursor-pointer"
                    >
                      {em.emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {filteredCustom.length === 0 && filteredStandard.length === 0 && (
              <div className="py-12 text-center text-xs text-[#6e778b]">
                No emojis matching &ldquo;{query.trim()}&rdquo;
              </div>
            )}
          </>
        ) : (
          <>
            {resolvedRecents.length > 0 && (
              <div
                ref={(el) => {
                  sectionRefs.current.recent = el;
                }}
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778b] mb-1.5 px-0.5">
                  Frequently Used
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {resolvedRecents.map((item) =>
                    item.kind === 'custom' ? (
                      <button
                        key={`rec-${item.emoji.id}`}
                        type="button"
                        onClick={() => pickCustom(item.emoji)}
                        onMouseEnter={() =>
                          setHovered({ kind: 'custom', emoji: item.emoji })
                        }
                        title={`:${item.emoji.name}:`}
                        className="h-9 w-9 rounded-lg flex items-center justify-center hover:bg-[#1e2436] transition cursor-pointer"
                      >
                        <img
                          src={item.emoji.url}
                          alt={`:${item.emoji.name}:`}
                          loading="lazy"
                          className="w-6 h-6 object-contain"
                        />
                      </button>
                    ) : (
                      <button
                        key={`rec-${item.emoji}`}
                        type="button"
                        onClick={() => pickStandard(item.emoji, item.name)}
                        onMouseEnter={() =>
                          setHovered({
                            kind: 'standard',
                            emoji: item.emoji,
                            name: item.name,
                          })
                        }
                        title={`:${item.name}:`}
                        className="h-9 w-9 rounded-lg flex items-center justify-center text-xl hover:bg-[#1e2436] transition cursor-pointer"
                      >
                        {item.emoji}
                      </button>
                    ),
                  )}
                </div>
              </div>
            )}

            <div
              ref={(el) => {
                sectionRefs.current.custom = el;
              }}
            >
              <div className="flex items-center justify-between mb-1.5 px-0.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778b]">
                  Guild Custom ({customEmojis.length})
                </span>
                {canManageEmojis && onManageEmojis && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onManageEmojis();
                    }}
                    className="text-[10px] font-medium text-indigo-400 hover:text-indigo-300 cursor-pointer"
                  >
                    + Manage Emojis
                  </button>
                )}
              </div>
              {customEmojis.length > 0 ? (
                <div className="grid grid-cols-8 gap-1">
                  {customEmojis.map((em) => (
                    <button
                      key={em.id}
                      type="button"
                      onClick={() => pickCustom(em)}
                      onMouseEnter={() => setHovered({ kind: 'custom', emoji: em })}
                      title={`:${em.name}:`}
                      className="h-9 w-9 rounded-lg flex items-center justify-center hover:bg-[#1e2436] transition cursor-pointer"
                    >
                      <img
                        src={em.url}
                        alt={`:${em.name}:`}
                        loading="lazy"
                        className="w-6 h-6 object-contain"
                      />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-[#232a3b] bg-[#0d1018]/60 px-3 py-3 text-center text-[11px] text-[#6e778b]">
                  No custom emojis yet.
                  {canManageEmojis && onManageEmojis && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onManageEmojis();
                      }}
                      className="ml-1.5 text-indigo-400 hover:text-indigo-300 underline cursor-pointer"
                    >
                      Upload one
                    </button>
                  )}
                </div>
              )}
            </div>

            {STANDARD_EMOJI_CATEGORIES.map((cat) => (
              <div
                key={cat.id}
                ref={(el) => {
                  sectionRefs.current[cat.id] = el;
                }}
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778b] mb-1.5 px-0.5">
                  {cat.label}
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {standardByCategory[cat.id].map((em) => (
                    <button
                      key={em.emoji}
                      type="button"
                      onClick={() => pickStandard(em.emoji, em.name)}
                      onMouseEnter={() =>
                        setHovered({ kind: 'standard', emoji: em.emoji, name: em.name })
                      }
                      title={`:${em.name}:`}
                      className="h-9 w-9 rounded-lg flex items-center justify-center text-xl hover:bg-[#1e2436] transition cursor-pointer"
                    >
                      {em.emoji}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      {/* Footer Preview Bar */}
      <div className="h-10 px-3 border-t border-[#1c2130] bg-[#0e111a]/90 flex items-center justify-between gap-2 shrink-0">
        {hovered ? (
          <div className="flex items-center gap-2 min-w-0">
            {hovered.kind === 'custom' ? (
              <img
                src={hovered.emoji.url}
                alt={`:${hovered.emoji.name}:`}
                className="w-6 h-6 object-contain shrink-0"
              />
            ) : (
              <span className="text-xl leading-none shrink-0">{hovered.emoji}</span>
            )}
            <span className="text-xs font-mono text-[#c5ccd9] truncate">
              :{hovered.kind === 'custom' ? hovered.emoji.name : hovered.name}:
            </span>
            {hovered.kind === 'custom' && hovered.emoji.isAnimated && (
              <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-semibold shrink-0">
                GIF
              </span>
            )}
          </div>
        ) : (
          <span className="text-[11px] text-[#5e6778]">Pick an emoji</span>
        )}
        {canManageEmojis && onManageEmojis && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onManageEmojis();
            }}
            className="text-[11px] font-medium text-[#8b95a7] hover:text-indigo-300 transition shrink-0 cursor-pointer"
          >
            Manage
          </button>
        )}
      </div>
    </div>
  );
}
