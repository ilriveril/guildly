'use client';

import { useEffect } from 'react';
import { requestComposerFocus } from '@/lib/composer-focus';
import { useGuildStore } from '@/stores/guild-store';

export function NotificationToast() {
  const toast = useGuildStore((s) => s.toastNotification);
  const dismissToast = useGuildStore((s) => s.dismissToast);
  const setActiveChannel = useGuildStore((s) => s.setActiveChannel);
  const setHighlightedMessage = useGuildStore((s) => s.setHighlightedMessage);
  const markNotificationRead = useGuildStore((s) => s.markNotificationRead);

  // Auto-dismiss after 6 seconds
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => {
      dismissToast();
    }, 6000);
    return () => clearTimeout(timer);
  }, [toast, dismissToast]);

  if (!toast) return null;

  const isEveryone = toast.type === 'everyone';
  const isDm = toast.type === 'dm';
  const isMessage = toast.type === 'message';

  function handleClick() {
    if (!toast) return;
    markNotificationRead(toast.id);
    setActiveChannel(toast.channelId);
    setHighlightedMessage(toast.messageId);
    dismissToast();
    requestComposerFocus({ revealChat: true });
  }

  return (
    <div className="fixed bottom-5 right-5 z-50 max-w-sm w-full animate-in fade-in slide-in-from-bottom-3 duration-200">
      <div
        onClick={handleClick}
        className="rounded-2xl border border-indigo-500/40 bg-[#161a24]/95 backdrop-blur-md p-3.5 shadow-2xl flex items-start gap-3 cursor-pointer hover:bg-[#1d2230] transition-colors"
      >
        <div className="relative shrink-0 mt-0.5">
          <div className="h-9 w-9 rounded-full bg-indigo-600/30 border border-indigo-400/40 flex items-center justify-center text-sm font-semibold text-indigo-200 select-none">
            {toast.author.displayName.slice(0, 2).toUpperCase()}
          </div>
          <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-[#161a24]" />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-1 mb-1">
            <div className="flex items-center gap-1.5 truncate">
              <span className="text-xs font-semibold text-white truncate">
                {toast.author.displayName}
              </span>
              <span
                className={`rounded px-1.5 py-0.2 text-[9px] font-semibold ${
                  isEveryone
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : isDm
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : isMessage
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                }`}
              >
                {isEveryone ? '@everyone' : isDm ? 'DM' : isMessage ? 'Message' : '@mention'}
              </span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast();
              }}
              className="text-[#8b95a7] hover:text-white text-xs px-1 cursor-pointer"
            >
              ✕
            </button>
          </div>

          <div className="text-[11px] text-indigo-300 mb-1 font-medium truncate">
            {isDm ? 'Direct Message' : `in #${toast.channelName}`}
          </div>

          <p className="text-xs text-[#e6e9f0] line-clamp-2 break-words leading-relaxed">
            {toast.content}
          </p>
        </div>
      </div>
    </div>
  );
}
