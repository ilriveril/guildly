'use client';

import { useEffect, useRef, useState } from 'react';
import { soundFx } from '@/lib/sound-fx';
import {
  COMMUNICATIONS_AUDIO_DEVICE_ID,
  DEFAULT_AUDIO_DEVICE_ID,
  MAX_OUTPUT_DEVICES,
  useAudioDevicesStore,
} from '@/stores/audio-devices-store';

function useOutputDeviceSummary() {
  const outputDeviceIds = useAudioDevicesStore((s) => s.outputDeviceIds);
  const outputDevices = useAudioDevicesStore((s) => s.outputDevices);
  const hasCommunicationsOutput = useAudioDevicesStore((s) => s.hasCommunicationsOutput);

  const knownIds = new Set(outputDevices.map((d) => d.deviceId));
  const disconnectedIds = outputDeviceIds.filter(
    (id) =>
      id !== DEFAULT_AUDIO_DEVICE_ID &&
      (id === COMMUNICATIONS_AUDIO_DEVICE_ID ? !hasCommunicationsOutput : !knownIds.has(id)),
  );

  const isSystemDefault =
    outputDeviceIds.length === 1 && outputDeviceIds[0] === DEFAULT_AUDIO_DEVICE_ID;
  const isCommunications =
    outputDeviceIds.length === 1 && outputDeviceIds[0] === COMMUNICATIONS_AUDIO_DEVICE_ID;
  const isMultiOutput = outputDeviceIds.length > 1;

  const badgeLabel = isSystemDefault
    ? 'System Default'
    : isCommunications
      ? 'Communications'
      : isMultiOutput
        ? `Multi-Output · ${outputDeviceIds.length} Devices`
        : '1 Device';

  return {
    outputDeviceIds,
    outputDevices,
    hasCommunicationsOutput,
    disconnectedIds,
    isSystemDefault,
    isCommunications,
    isMultiOutput,
    badgeLabel,
  };
}

function MicLevelTester({ inputDeviceId }: { inputDeviceId: string }) {
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    if (!testing) return;
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;

    const start = async () => {
      try {
        const audioConstraint: boolean | MediaTrackConstraints =
          inputDeviceId && inputDeviceId !== DEFAULT_AUDIO_DEVICE_ID
            ? { deviceId: { exact: inputDeviceId } }
            : true;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: false,
        });
        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        void useAudioDevicesStore.getState().refreshDevices();

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          setTestError('Web Audio API unavailable in this browser.');
          setTesting(false);
          return;
        }

        ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => undefined);
        }
        source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);

        const buf = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (cancelled) return;
          analyser.getByteTimeDomainData(buf);
          let sumSq = 0;
          for (let i = 0; i < buf.length; i++) {
            const norm = (buf[i]! - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / buf.length);
          const pct = Math.min(100, Math.round(rms * 360));
          setLevel(pct);
          rafId = window.requestAnimationFrame(tick);
        };
        rafId = window.requestAnimationFrame(tick);
      } catch (err) {
        if (!cancelled) {
          const msg =
            err instanceof Error ? err.message : 'Unable to access selected microphone.';
          setTestError(msg);
          setTesting(false);
        }
      }
    };

    void start();

    return () => {
      cancelled = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      if (source) {
        try {
          source.disconnect();
        } catch {}
      }
      if (ctx) {
        void ctx.close().catch(() => undefined);
      }
      if (stream) {
        for (const t of stream.getTracks()) {
          t.stop();
        }
      }
    };
  }, [testing, inputDeviceId]);

  const displayedLevel = testing ? level : 0;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={() => {
            setTestError(null);
            if (testing) {
              setLevel(0);
            }
            setTesting((v) => !v);
          }}
          className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
            testing
              ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
              : 'border-[#232a3b] bg-[#161a24] text-[#c2c9d6] hover:bg-[#1e2433] hover:text-white'
          }`}
        >
          {testing ? '⏹ Stop Mic Test' : '🎤 Test Mic'}
        </button>

        <div className="flex-1 h-2 rounded-full bg-[#161b28] border border-[#232a3b] overflow-hidden">
          <div
            className={`h-full transition-[width] duration-75 rounded-full ${
              displayedLevel > 75
                ? 'bg-amber-400'
                : displayedLevel > 12
                  ? 'bg-emerald-400'
                  : 'bg-cyan-500/70'
            }`}
            style={{ width: `${displayedLevel}%` }}
          />
        </div>

        <span className="w-8 text-right font-mono text-[10px] text-[#8b95a7] shrink-0">
          {testing ? `${displayedLevel}%` : 'Idle'}
        </span>
      </div>

      {testError && <div className="text-[10px] text-rose-400">{testError}</div>}
    </div>
  );
}

export function AudioDevicesSection() {
  const inputDeviceId = useAudioDevicesStore((s) => s.inputDeviceId);
  const inputDevices = useAudioDevicesStore((s) => s.inputDevices);
  const defaultInputLabel = useAudioDevicesStore((s) => s.defaultInputLabel);
  const defaultOutputLabel = useAudioDevicesStore((s) => s.defaultOutputLabel);
  const communicationsInputLabel = useAudioDevicesStore((s) => s.communicationsInputLabel);
  const communicationsOutputLabel = useAudioDevicesStore((s) => s.communicationsOutputLabel);
  const hasCommunicationsInput = useAudioDevicesStore((s) => s.hasCommunicationsInput);
  const devicesLoaded = useAudioDevicesStore((s) => s.devicesLoaded);
  const labelsUnlocked = useAudioDevicesStore((s) => s.labelsUnlocked);
  const sinkSelectionSupported = useAudioDevicesStore((s) => s.sinkSelectionSupported);
  const refreshing = useAudioDevicesStore((s) => s.refreshing);
  const deviceError = useAudioDevicesStore((s) => s.deviceError);

  const refreshDevices = useAudioDevicesStore((s) => s.refreshDevices);
  const setInputDevice = useAudioDevicesStore((s) => s.setInputDevice);
  const selectSystemDefaultOutput = useAudioDevicesStore((s) => s.selectSystemDefaultOutput);
  const selectCommunicationsOutput = useAudioDevicesStore((s) => s.selectCommunicationsOutput);
  const toggleOutputDevice = useAudioDevicesStore((s) => s.toggleOutputDevice);
  const removeOutputDevice = useAudioDevicesStore((s) => s.removeOutputDevice);
  const resetDefaults = useAudioDevicesStore((s) => s.resetDefaults);

  const {
    outputDeviceIds,
    outputDevices,
    hasCommunicationsOutput,
    disconnectedIds,
    isSystemDefault,
    isCommunications,
    isMultiOutput,
    badgeLabel,
  } = useOutputDeviceSummary();

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  const inputKnown =
    inputDeviceId === DEFAULT_AUDIO_DEVICE_ID ||
    (inputDeviceId === COMMUNICATIONS_AUDIO_DEVICE_ID && hasCommunicationsInput) ||
    inputDevices.some((d) => d.deviceId === inputDeviceId);

  const isNonDefault =
    inputDeviceId !== DEFAULT_AUDIO_DEVICE_ID || !isSystemDefault;

  return (
    <section className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-white">
            Audio Input &amp; Output Devices
          </div>
          <div className="text-[11px] text-[#8b95a7] mt-0.5">
            Choose your microphone and one or multiple simultaneous output speakers or headsets.
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refreshDevices()}
            className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:opacity-50 px-2.5 py-1 text-[11px] text-[#c2c9d6] hover:text-white cursor-pointer"
          >
            {refreshing ? 'Scanning…' : '↻ Refresh'}
          </button>
          {isNonDefault && (
            <button
              type="button"
              onClick={() => void resetDefaults()}
              className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1 text-[11px] text-[#8b95a7] hover:text-white cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {devicesLoaded && !labelsUnlocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          <span>
            Device names are hidden until microphone access is granted in this session.
          </span>
          <button
            type="button"
            onClick={() => void refreshDevices({ requestPermission: true })}
            className="shrink-0 rounded-md border border-amber-400/45 bg-amber-500/20 hover:bg-amber-500/30 px-2.5 py-1 text-[11px] font-medium text-amber-100 cursor-pointer"
          >
            Grant Mic Permission to Show Device Names
          </button>
        </div>
      )}

      {deviceError && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
          {deviceError}
        </div>
      )}

      {/* Microphone / Input Selection */}
      <div className="rounded-lg border border-[#1c2230] bg-[#10141e] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="guildly-audio-input-select"
            className="text-xs font-medium text-white"
          >
            Input Device (Microphone)
          </label>
          <span className="text-[10px] text-[#8b95a7]">
            {inputDevices.length} {inputDevices.length === 1 ? 'device' : 'devices'} detected
          </span>
        </div>

        <select
          id="guildly-audio-input-select"
          value={inputDeviceId}
          onChange={(e) => void setInputDevice(e.target.value)}
          className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none cursor-pointer"
        >
          <option value={DEFAULT_AUDIO_DEVICE_ID}>
            System Default{defaultInputLabel ? ` (${defaultInputLabel})` : ''}
          </option>
          {hasCommunicationsInput && (
            <option value={COMMUNICATIONS_AUDIO_DEVICE_ID}>
              Windows Communications Default
              {communicationsInputLabel ? ` (${communicationsInputLabel})` : ''}
            </option>
          )}
          {inputDevices.map((dev) => (
            <option key={dev.deviceId} value={dev.deviceId}>
              {dev.label}
            </option>
          ))}
          {!inputKnown && (
            <option value={inputDeviceId}>Saved Device (Disconnected)</option>
          )}
        </select>

        <MicLevelTester inputDeviceId={inputDeviceId} />
      </div>

      {/* Speakers / Output Selection (Single or Multi-Device) */}
      <div className="rounded-lg border border-[#1c2230] bg-[#10141e] p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-white">
              Output Device(s) (Speakers / Headphones)
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                isMultiOutput
                  ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                  : isSystemDefault
                    ? 'border-[#232a3b] bg-[#161a24] text-[#9aa3b5]'
                    : 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
              }`}
            >
              {badgeLabel}
            </span>
          </div>

          <button
            type="button"
            onClick={() => soundFx.playOutputTestTone()}
            className="rounded-lg border border-cyan-500/35 bg-cyan-500/15 hover:bg-cyan-500/25 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:text-white cursor-pointer"
          >
            🔊 Test Output
          </button>
        </div>

        {!sinkSelectionSupported ? (
          <div className="rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2.5 text-[11px] text-[#8b95a7]">
            Audio output device switching requires the Guildly Desktop app or a Chromium-based
            browser with <code className="text-cyan-300">setSinkId</code> support. Audio will play
            through your system default output.
          </div>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void selectSystemDefaultOutput()}
                className={`rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                  isSystemDefault
                    ? 'border-cyan-400/60 bg-cyan-500/15 text-white'
                    : 'border-[#232a3b] bg-[#0b0d12] text-[#c2c9d6] hover:bg-[#161a24]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium">
                  <span>System Default</span>
                  {isSystemDefault && (
                    <span className="text-[10px] font-semibold text-cyan-300">Active</span>
                  )}
                </div>
                {defaultOutputLabel && (
                  <div className="text-[10px] text-[#8b95a7] truncate mt-0.5">
                    {defaultOutputLabel}
                  </div>
                )}
              </button>

              {hasCommunicationsOutput && (
                <button
                  type="button"
                  onClick={() => void selectCommunicationsOutput()}
                  className={`rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                    isCommunications
                      ? 'border-cyan-400/60 bg-cyan-500/15 text-white'
                      : 'border-[#232a3b] bg-[#0b0d12] text-[#c2c9d6] hover:bg-[#161a24]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-medium">
                    <span>Windows Communications</span>
                    {isCommunications && (
                      <span className="text-[10px] font-semibold text-cyan-300">Active</span>
                    )}
                  </div>
                  {communicationsOutputLabel && (
                    <div className="text-[10px] text-[#8b95a7] truncate mt-0.5">
                      {communicationsOutputLabel}
                    </div>
                  )}
                </button>
              )}
            </div>

            <div className="pt-1 border-t border-[#1c2230] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
                <span>Hardware Output Devices — check multiple to output simultaneously</span>
                <span>
                  {outputDeviceIds.filter((id) => id !== DEFAULT_AUDIO_DEVICE_ID).length}/
                  {MAX_OUTPUT_DEVICES}
                </span>
              </div>

              {outputDevices.length === 0 ? (
                <div className="rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-[11px] text-[#8b95a7]">
                  {devicesLoaded
                    ? 'No separate hardware output devices detected. Using System Default.'
                    : 'Scanning audio output devices…'}
                </div>
              ) : (
                <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
                  {outputDevices.map((dev) => {
                    const checked = outputDeviceIds.includes(dev.deviceId);
                    return (
                      <label
                        key={dev.deviceId}
                        className={`flex items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'border-emerald-500/45 bg-emerald-500/12 text-white'
                            : 'border-[#1c2230] bg-[#0b0d12] text-[#c2c9d6] hover:bg-[#141925]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => void toggleOutputDevice(dev.deviceId)}
                            className="h-3.5 w-3.5 rounded accent-emerald-400 cursor-pointer shrink-0"
                          />
                          <span className="truncate">{dev.label}</span>
                        </div>
                        {checked && (
                          <span className="shrink-0 rounded bg-emerald-500/20 border border-emerald-500/35 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                            Active
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}

              {disconnectedIds.map((id) => (
                <div
                  key={id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="truncate font-mono text-[11px]">{id}</span>
                    <span className="shrink-0 rounded bg-amber-500/20 border border-amber-500/35 px-1.5 py-0.5 text-[9px] font-semibold">
                      Disconnected
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeOutputDevice(id)}
                    title="Remove disconnected device"
                    className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-amber-200 hover:bg-amber-500/20 hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <p className="text-[10px] text-[#8b95a7] leading-relaxed">
          Voice chat, screen-share audio, local music, soundboard, chat media, and sound cues
          output to all selected devices simultaneously. Cross-origin embeds (such as YouTube) play
          through your system default output.
        </p>
      </div>
    </section>
  );
}

export function AudioDevicesPopover({
  open,
  onClose,
  focus = 'both',
  className = '',
  onOpenFullSettings,
}: {
  open: boolean;
  onClose: () => void;
  focus?: 'both' | 'input' | 'output';
  className?: string;
  onOpenFullSettings?: () => void;
}) {
  const inputDeviceId = useAudioDevicesStore((s) => s.inputDeviceId);
  const inputDevices = useAudioDevicesStore((s) => s.inputDevices);
  const defaultInputLabel = useAudioDevicesStore((s) => s.defaultInputLabel);
  const defaultOutputLabel = useAudioDevicesStore((s) => s.defaultOutputLabel);
  const hasCommunicationsInput = useAudioDevicesStore((s) => s.hasCommunicationsInput);
  const labelsUnlocked = useAudioDevicesStore((s) => s.labelsUnlocked);
  const devicesLoaded = useAudioDevicesStore((s) => s.devicesLoaded);
  const sinkSelectionSupported = useAudioDevicesStore((s) => s.sinkSelectionSupported);

  const refreshDevices = useAudioDevicesStore((s) => s.refreshDevices);
  const setInputDevice = useAudioDevicesStore((s) => s.setInputDevice);
  const selectSystemDefaultOutput = useAudioDevicesStore((s) => s.selectSystemDefaultOutput);
  const selectCommunicationsOutput = useAudioDevicesStore((s) => s.selectCommunicationsOutput);
  const toggleOutputDevice = useAudioDevicesStore((s) => s.toggleOutputDevice);
  const removeOutputDevice = useAudioDevicesStore((s) => s.removeOutputDevice);

  const {
    outputDeviceIds,
    outputDevices,
    hasCommunicationsOutput,
    disconnectedIds,
    isSystemDefault,
    isCommunications,
    isMultiOutput,
    badgeLabel,
  } = useOutputDeviceSummary();

  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    void refreshDevices();

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('[data-audio-popover-toggle="true"]')) {
        return;
      }
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose, refreshDevices]);

  if (!open) return null;

  const inputKnown =
    inputDeviceId === DEFAULT_AUDIO_DEVICE_ID ||
    (inputDeviceId === COMMUNICATIONS_AUDIO_DEVICE_ID && hasCommunicationsInput) ||
    inputDevices.some((d) => d.deviceId === inputDeviceId);

  const title =
    focus === 'input'
      ? 'Microphone Input'
      : focus === 'output'
        ? 'Audio Output Devices'
        : 'Audio Input & Output';

  return (
    <div
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      className={`modal-panel w-80 max-w-[calc(100vw-24px)] rounded-2xl border border-cyan-500/35 bg-[#0f1420]/95 p-3.5 shadow-2xl backdrop-blur-xl text-white z-50 space-y-3 ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-sm">{focus === 'input' ? '🎤' : '🔊'}</span>
          <span className="text-xs font-semibold truncate">{title}</span>
          {focus !== 'input' && (
            <span
              className={`rounded-md border px-1.5 py-0.5 text-[9px] font-semibold shrink-0 ${
                isMultiOutput
                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                  : 'border-cyan-500/30 bg-cyan-500/15 text-cyan-200'
              }`}
            >
              {badgeLabel}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="h-5 w-5 rounded-md text-[#8b95a7] hover:text-white hover:bg-white/10 text-xs flex items-center justify-center cursor-pointer"
          aria-label="Close audio devices menu"
        >
          ✕
        </button>
      </div>

      {devicesLoaded && !labelsUnlocked && (
        <button
          type="button"
          onClick={() => void refreshDevices({ requestPermission: true })}
          className="w-full rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 text-center cursor-pointer"
        >
          Unlock Device Names (Grant Mic Permission)
        </button>
      )}

      {/* Microphone Selector */}
      {focus !== 'output' && (
        <div className="space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
            Microphone
          </div>
          <select
            aria-label="Select microphone input device"
            value={inputDeviceId}
            onChange={(e) => void setInputDevice(e.target.value)}
            className="w-full rounded-xl border border-white/15 bg-[#0b0e16] px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none cursor-pointer"
          >
            <option value={DEFAULT_AUDIO_DEVICE_ID}>
              System Default{defaultInputLabel ? ` (${defaultInputLabel})` : ''}
            </option>
            {hasCommunicationsInput && (
              <option value={COMMUNICATIONS_AUDIO_DEVICE_ID}>Windows Communications</option>
            )}
            {inputDevices.map((dev) => (
              <option key={dev.deviceId} value={dev.deviceId}>
                {dev.label}
              </option>
            ))}
            {!inputKnown && (
              <option value={inputDeviceId}>Saved Device (Disconnected)</option>
            )}
          </select>
        </div>
      )}

      {/* Output Selector */}
      {focus !== 'input' && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
            <span>Output(s) · Check multiple</span>
            {sinkSelectionSupported && (
              <span>
                {outputDeviceIds.filter((id) => id !== DEFAULT_AUDIO_DEVICE_ID).length}/
                {MAX_OUTPUT_DEVICES}
              </span>
            )}
          </div>

          {!sinkSelectionSupported ? (
            <div className="rounded-xl border border-white/10 bg-[#161b28] px-2.5 py-2 text-[11px] text-[#8b95a7]">
              Output switching is unavailable in this browser; using System Default.
            </div>
          ) : (
            <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
              <button
                type="button"
                onClick={() => void selectSystemDefaultOutput()}
                className={`w-full flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                  isSystemDefault
                    ? 'border-cyan-400/60 bg-cyan-500/20 text-white'
                    : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
                }`}
              >
                <span className="truncate">
                  System Default{defaultOutputLabel ? ` (${defaultOutputLabel})` : ''}
                </span>
                {isSystemDefault && (
                  <span className="text-[9px] font-semibold text-cyan-300 shrink-0">Active</span>
                )}
              </button>

              {hasCommunicationsOutput && (
                <button
                  type="button"
                  onClick={() => void selectCommunicationsOutput()}
                  className={`w-full flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                    isCommunications
                      ? 'border-cyan-400/60 bg-cyan-500/20 text-white'
                      : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
                  }`}
                >
                  <span className="truncate">Windows Communications</span>
                  {isCommunications && (
                    <span className="text-[9px] font-semibold text-cyan-300 shrink-0">Active</span>
                  )}
                </button>
              )}

              {outputDevices.map((dev) => {
                const checked = outputDeviceIds.includes(dev.deviceId);
                return (
                  <label
                    key={dev.deviceId}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[11px] cursor-pointer transition-colors ${
                      checked
                        ? 'border-emerald-400/50 bg-emerald-500/20 text-white'
                        : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => void toggleOutputDevice(dev.deviceId)}
                        className="h-3.5 w-3.5 rounded accent-emerald-400 cursor-pointer shrink-0"
                      />
                      <span className="truncate">{dev.label}</span>
                    </span>
                  </label>
                );
              })}

              {disconnectedIds.map((id) => (
                <div
                  key={id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/15 px-2.5 py-1 text-[10px] text-amber-200"
                >
                  <span className="truncate">Disconnected ({id})</span>
                  <button
                    type="button"
                    onClick={() => void removeOutputDevice(id)}
                    className="shrink-0 hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
        <button
          type="button"
          onClick={() => soundFx.playOutputTestTone()}
          className="rounded-lg border border-cyan-500/35 bg-cyan-500/15 hover:bg-cyan-500/25 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:text-white cursor-pointer"
        >
          🔊 Test
        </button>

        {onOpenFullSettings && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenFullSettings();
            }}
            className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 hover:underline cursor-pointer"
          >
            All Audio Settings…
          </button>
        )}
      </div>
    </div>
  );
}
