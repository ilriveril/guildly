'use client';

import { useEffect } from 'react';
import { useGuildStore } from '@/stores/guild-store';
import { useVoiceMediaStore } from '@/lib/webrtc-manager';
import { ModalBackdrop } from './modal-backdrop';

export function SwitchVoiceModal() {
  const channels = useGuildStore((s) => s.channels);
  const connectedChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const pendingVoiceSwitch = useVoiceMediaStore((s) => s.pendingVoiceSwitch);
  const confirmVoiceSwitch = useVoiceMediaStore((s) => s.confirmVoiceSwitch);
  const cancelVoiceSwitch = useVoiceMediaStore((s) => s.cancelVoiceSwitch);

  const isOpen = pendingVoiceSwitch !== null;
  const currentChannel = channels.find((c) => c.id === connectedChannelId);
  const targetChannel = channels.find((c) => c.id === pendingVoiceSwitch?.targetChannelId);

  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        cancelVoiceSwitch();
      } else if (e.key === 'Enter') {
        confirmVoiceSwitch();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, cancelVoiceSwitch, confirmVoiceSwitch]);

  if (!isOpen) return null;

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 animate-in fade-in duration-150"
      onClose={cancelVoiceSwitch}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 shadow-2xl space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-xl text-amber-300">
            🔄
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">Switch Voice Channel?</h2>
            <p className="text-xs text-[#8b95a7]">You are already connected to a voice channel</p>
          </div>
        </div>

        <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 text-rose-300">
              <span className="h-2 w-2 rounded-full bg-rose-400" />
              <span className="font-medium truncate max-w-[150px]">
                #{currentChannel?.name ?? 'current room'}
              </span>
            </div>
            <span className="text-[#6e778c] font-mono text-[11px]">disconnecting</span>
          </div>

          <div className="flex items-center justify-center text-xs text-[#6e778c]">
            <span>↓</span>
          </div>

          <div className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 text-emerald-300 font-semibold">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="truncate max-w-[150px]">
                #{targetChannel?.name ?? 'new room'}
              </span>
            </div>
            <span className="text-emerald-400 font-mono text-[11px]">joining</span>
          </div>
        </div>

        <p className="text-xs text-[#c2c9d6] leading-relaxed">
          Joining <strong className="text-white">#{targetChannel?.name ?? 'this channel'}</strong> will automatically disconnect you from{' '}
          <strong className="text-white">#{currentChannel?.name ?? 'your current room'}</strong>. Do you want to switch?
        </p>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={cancelVoiceSwitch}
            className="rounded-xl border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-4 py-2 text-xs font-medium text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
          >
            Stay in #{currentChannel?.name ?? 'Current'}
          </button>

          <button
            type="button"
            onClick={confirmVoiceSwitch}
            className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-emerald-600/20 transition-colors cursor-pointer flex items-center gap-1.5"
          >
            <span>🔊 Switch Voice Channel</span>
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
