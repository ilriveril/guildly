'use client';

export const COMPOSER_FOCUS_EVENT = 'guildly:focus-composer';

export interface FocusComposerOptions {
  /** Reveal chat pane if active Canvas/Voice channel is currently in Full Board/Stage mode. */
  revealChat?: boolean;
  /** Focus even on touch / narrow viewports (use for explicit reply/compose actions). */
  allowTouch?: boolean;
}

export function isDesktopPointerViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth < 768) return false;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  ) {
    return false;
  }
  return true;
}

export function requestComposerFocus(options: FocusComposerOptions = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<FocusComposerOptions>(COMPOSER_FOCUS_EVENT, { detail: options }));
}
