'use client';

import { useEffect, useState } from 'react';
import { useDesktopBridge } from '@/lib/desktop-bridge';
import {
  HOTKEY_DEFINITIONS,
  formatAcceleratorForDisplay,
  keyEventToAccelerator,
  type HotkeyActionId,
  type HotkeyDefinition,
} from '@/lib/hotkeys';
import {
  MAX_PTT_RELEASE_DELAY_MS,
  MIN_PTT_RELEASE_DELAY_MS,
  useVoiceMediaStore,
} from '@/lib/webrtc-manager';
import { useHotkeysStore } from '@/stores/hotkeys-store';

export function HotkeysSettingsTab({
  embeddedInDesktopModal = false,
  onOpenDesktopPreferences,
}: {
  embeddedInDesktopModal?: boolean;
  onOpenDesktopPreferences?: () => void;
}) {
  const desktopBridge = useDesktopBridge();

  const bindings = useHotkeysStore((s) => s.bindings);
  const desktopStatus = useHotkeysStore((s) => s.desktopStatus);
  const hydrateFromDesktop = useHotkeysStore((s) => s.hydrateFromDesktop);
  const setBinding = useHotkeysStore((s) => s.setBinding);
  const clearBinding = useHotkeysStore((s) => s.clearBinding);
  const setInputMode = useHotkeysStore((s) => s.setInputMode);
  const setPttReleaseDelayMs = useHotkeysStore((s) => s.setPttReleaseDelayMs);
  const commitPttReleaseDelayMs = useHotkeysStore((s) => s.commitPttReleaseDelayMs);
  const resetDefaults = useHotkeysStore((s) => s.resetDefaults);
  const setStoreRecording = useHotkeysStore((s) => s.setRecording);

  const inputMode = useVoiceMediaStore((s) => s.inputMode);
  const pttReleaseDelayMs = useVoiceMediaStore((s) => s.pttReleaseDelayMs);

  const [recordingId, setRecordingId] = useState<HotkeyActionId | null>(null);
  const [notice, setNotice] = useState<{ tone: 'amber' | 'cyan'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (desktopBridge) {
      void hydrateFromDesktop();
    }
  }, [desktopBridge, hydrateFromDesktop]);

  useEffect(() => {
    if (!recordingId) {
      setStoreRecording(false);
      return;
    }

    const activeDef = HOTKEY_DEFINITIONS.find((d) => d.id === recordingId);
    const allowSingleKey = Boolean(activeDef?.allowSingleKey);
    setStoreRecording(true);

    function onKeyDown(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecordingId(null);
        setNotice(null);
        return;
      }

      const accel = keyEventToAccelerator(e, allowSingleKey);
      if (!accel) {
        setNotice({
          tone: 'amber',
          text: allowSingleKey
            ? 'Press any key or combination (Esc to cancel).'
            : 'Use Ctrl/Alt/Shift + a key, an F1–F24 key, or a Media key (Esc to cancel).',
        });
        return;
      }

      const targetId = recordingId!;
      setRecordingId(null);
      setNotice(null);

      void setBinding(targetId, accel).then(({ reassignedFrom }) => {
        if (reassignedFrom) {
          const prevLabel =
            HOTKEY_DEFINITIONS.find((d) => d.id === reassignedFrom)?.label ?? reassignedFrom;
          setNotice({
            tone: 'cyan',
            text: `Moved shortcut ${formatAcceleratorForDisplay(accel)} from "${prevLabel}".`,
          });
        }
      });
    }

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      setStoreRecording(false);
    };
  }, [recordingId, setBinding, setStoreRecording]);

  async function handleResetDefaults() {
    setBusy(true);
    setRecordingId(null);
    setNotice(null);
    try {
      await resetDefaults();
      setNotice({ tone: 'cyan', text: 'All hotkeys and voice input settings reset to defaults.' });
    } finally {
      setBusy(false);
    }
  }

  const voiceDefs = HOTKEY_DEFINITIONS.filter((d) => d.category === 'voice');
  const musicDefs = HOTKEY_DEFINITIONS.filter((d) => d.category === 'music');

  const renderHotkeyRow = (def: HotkeyDefinition) => {
    const isRecording = recordingId === def.id;
    const value = bindings[def.id] ?? '';
    const isBound = value.trim().length > 0;
    const isRegisteredOnDesktop =
      def.id === 'pushToTalk'
        ? desktopStatus?.pushToTalkMode !== 'disabled'
        : (desktopStatus?.registered?.[def.id] ?? true);
    const showConflict = Boolean(desktopBridge && desktopStatus && isBound && !isRegisteredOnDesktop);

    return (
      <div
        key={def.id}
        className="flex items-center justify-between gap-3 rounded-lg border border-[#1c2230] bg-[#10141e] px-3 py-2"
      >
        <div className="min-w-0">
          <div className="text-xs font-medium text-white flex flex-wrap items-center gap-2">
            <span>{def.label}</span>
            {def.scopeBadge && (
              <span
                className={`rounded-full border px-1.5 py-0.2 text-[9px] font-semibold uppercase tracking-wide ${
                  def.scopeBadge === 'Voice Room'
                    ? 'border-indigo-500/35 bg-indigo-500/15 text-indigo-200'
                    : 'border-cyan-500/35 bg-cyan-500/15 text-cyan-200'
                }`}
              >
                {def.scopeBadge}
              </span>
            )}
            {showConflict && (
              <span className="text-[10px] text-rose-400 font-mono">(In use by another app)</span>
            )}
          </div>
          <div className="text-[10px] text-[#8b95a7] mt-0.5">{def.description}</div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setNotice(
                isRecording
                  ? null
                  : {
                      tone: 'amber',
                      text: def.allowSingleKey
                        ? `Recording "${def.label}": press any key or combination (Esc to cancel).`
                        : `Recording "${def.label}": press Ctrl/Alt/Shift + key, F1–F24, or a Media key (Esc to cancel).`,
                    },
              );
              setRecordingId(isRecording ? null : def.id);
            }}
            className={`rounded-lg px-3 py-1.5 text-xs font-mono border transition-all cursor-pointer ${
              isRecording
                ? 'border-rose-400 bg-rose-500/20 text-rose-200 animate-pulse'
                : isBound
                  ? 'border-[#2a3347] bg-[#161c2b] hover:border-cyan-400/50 text-cyan-200'
                  : 'border-[#232a3b] bg-[#141824] hover:border-cyan-400/40 text-[#7d889c]'
            }`}
          >
            {isRecording ? 'Press Keys… (Esc)' : formatAcceleratorForDisplay(value)}
          </button>

          {isBound && (
            <button
              type="button"
              onClick={() => {
                if (isRecording) setRecordingId(null);
                setNotice(null);
                void clearBinding(def.id);
              }}
              title="Unbind hotkey"
              aria-label={`Unbind ${def.label}`}
              className="h-7 w-7 rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] hover:border-rose-500/40 text-[#8b95a7] hover:text-rose-300 flex items-center justify-center text-xs cursor-pointer transition-colors"
            >
              ✕
            </button>
          )}
        </div>
      </div>
    );
  };

  const containerClass = embeddedInDesktopModal
    ? 'space-y-4'
    : 'flex-1 overflow-y-auto p-5 space-y-5';

  return (
    <div className={containerClass}>
      {/* Header / Environment Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                desktopBridge
                  ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                  : 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200'
              }`}
            >
              {desktopBridge ? 'System-Wide Global Hotkeys' : 'In-App Browser Hotkeys'}
            </span>
            {desktopBridge && desktopStatus && (
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-mono border ${
                  desktopStatus.pushToTalkMode === 'win32-helper'
                    ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                    : 'border-amber-500/35 bg-amber-500/15 text-amber-300'
                }`}
              >
                {desktopStatus.pushToTalkMode === 'win32-helper'
                  ? 'Win32 Hold Hook'
                  : 'Shortcut Debounce'}
              </span>
            )}
          </div>
          <p className="text-[11px] text-[#8b95a7]">
            {desktopBridge
              ? 'Active everywhere on Windows — even while Guildly is minimized or behind a game.'
              : 'Active whenever Guildly is focused in your browser. Install the Guildly Desktop app for system-wide global hotkeys.'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {desktopBridge && !embeddedInDesktopModal && onOpenDesktopPreferences && (
            <button
              type="button"
              onClick={onOpenDesktopPreferences}
              className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-1.5 text-[11px] font-medium text-cyan-200 hover:text-white cursor-pointer transition-colors"
            >
              Desktop App &amp; Tray…
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleResetDefaults()}
            className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1f2533] px-2.5 py-1.5 text-[11px] text-[#c2c9d6] hover:text-white cursor-pointer disabled:opacity-50 transition-colors"
          >
            Reset Defaults
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-lg border px-3 py-2 text-[11px] ${
            notice.tone === 'amber'
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
              : 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Voice & Push-to-Talk Section */}
      <section className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
        <div>
          <div className="text-xs font-semibold text-white">Voice &amp; Push-to-Talk</div>
          <p className="text-[11px] text-[#8b95a7] mt-0.5">
            Choose automatic voice detection or hold-to-transmit Push-to-Talk, and customize voice hotkeys.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void setInputMode('voice-activity')}
            className={`rounded-xl border p-3 text-left transition-all cursor-pointer ${
              inputMode === 'voice-activity'
                ? 'border-cyan-400 bg-cyan-950/30 ring-1 ring-cyan-400/40'
                : 'border-[#232a3b] bg-[#10141e] hover:border-cyan-500/40'
            }`}
          >
            <div className="text-xs font-semibold text-white">Voice Activity</div>
            <div className="text-[10px] text-[#8b95a7] mt-0.5">
              Automatically transmits when speaking unless muted.
            </div>
          </button>

          <button
            type="button"
            onClick={() => void setInputMode('push-to-talk')}
            className={`rounded-xl border p-3 text-left transition-all cursor-pointer ${
              inputMode === 'push-to-talk'
                ? 'border-cyan-400 bg-cyan-950/30 ring-1 ring-cyan-400/40'
                : 'border-[#232a3b] bg-[#10141e] hover:border-cyan-500/40'
            }`}
          >
            <div className="text-xs font-semibold text-white">Push-to-Talk</div>
            <div className="text-[10px] text-[#8b95a7] mt-0.5">
              Mic stays gated until your PTT hotkey is held down.
            </div>
          </button>
        </div>

        <div className="pt-2 border-t border-[#1c2230] space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#c2c9d6]">Push-to-Talk Release Delay</span>
            <span className="font-mono text-cyan-300">{pttReleaseDelayMs} ms</span>
          </div>
          <input
            type="range"
            min={MIN_PTT_RELEASE_DELAY_MS}
            max={MAX_PTT_RELEASE_DELAY_MS}
            step={25}
            value={pttReleaseDelayMs}
            onChange={(e) => setPttReleaseDelayMs(Number(e.target.value))}
            onMouseUp={(e) =>
              void commitPttReleaseDelayMs(Number((e.target as HTMLInputElement).value))
            }
            onKeyUp={(e) =>
              void commitPttReleaseDelayMs(Number((e.target as HTMLInputElement).value))
            }
            className="w-full accent-cyan-400 h-1.5 rounded bg-[#232a3b] cursor-pointer"
          />
        </div>

        <div className="pt-2 border-t border-[#1c2230] space-y-2">
          {voiceDefs.map(renderHotkeyRow)}
        </div>
      </section>

      {/* Music Player Shortcuts Section */}
      <section className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
        <div>
          <div className="text-xs font-semibold text-white">Music Player</div>
          <p className="text-[11px] text-[#8b95a7] mt-0.5">
            Voice Room controls require Music DJ or Stage Host permission; Personal mute &amp; volume work for everyone in voice. Supports hardware Media keys too.
          </p>
        </div>

        <div className="space-y-2">{musicDefs.map(renderHotkeyRow)}</div>
      </section>
    </div>
  );
}
