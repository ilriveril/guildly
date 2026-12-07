'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ALLOWED_NOTIFICATION_SOUND_MIME_TYPES,
  BUILTIN_SOUND_PRESETS,
  DEFAULT_GUILD_LIMITS,
  SOUND_EFFECT_METADATA,
  parseCustomSoundId,
  type AllowedNotificationSoundMimeType,
  type SoundEffectType,
  type SoundSelection,
} from '@guildly/shared';
import { ApiError } from '@/lib/api';
import type { GuildlyDesktopBridge } from '@/lib/desktop-bridge';
import { fileToBase64 } from '@/lib/files';
import { subscribeToPush } from '@/lib/pwa';
import { soundFx, useSoundSettingsStore } from '@/lib/sound-fx';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useGuildStore } from '@/stores/guild-store';
import { AudioDevicesSection } from '@/components/voice/audio-devices-panel';
import { CameraDeviceSelector } from '@/components/voice/camera-device-selector';
import { RoomEntrySoundSection } from './room-entry-sound-section';

export interface NotificationSoundsTabProps {
  guildMuted: boolean;
  setGuildMuted: (muted: boolean) => Promise<void>;
  browserPerm: NotificationPermission;
  setBrowserPerm: (perm: NotificationPermission) => void;
  pushSubscribed: boolean;
  pushBusy: boolean;
  setPushBusy: (busy: boolean) => void;
  togglePushSubscription: () => Promise<boolean>;
  isStandalone: boolean;
  canInstall: boolean;
  swActive: boolean;
  installing: boolean;
  setInstalling: (installing: boolean) => void;
  triggerInstall: () => Promise<boolean>;
  desktopBridge: GuildlyDesktopBridge | null;
  onOpenHotkeys: () => void;
  onOpenDesktopPreferences?: () => void;
}

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_NOTIFICATION_SOUND_MIME_TYPES);

const MIME_BY_EXT: Record<string, AllowedNotificationSoundMimeType> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  m4a: 'audio/x-m4a',
  aac: 'audio/aac',
};

function resolveAudioMimeType(file: File): AllowedNotificationSoundMimeType | null {
  const normalizedType = file.type.toLowerCase().split(';')[0]?.trim() ?? '';
  if (ALLOWED_MIME_SET.has(normalizedType)) {
    return normalizedType as AllowedNotificationSoundMimeType;
  }
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext in MIME_BY_EXT) {
    return MIME_BY_EXT[ext]!;
  }
  return null;
}

async function probeAudioDurationSec(file: File): Promise<number> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const htmlDuration = await new Promise<number | null>((resolve) => {
      const audio = new Audio(objectUrl);
      const timer = window.setTimeout(() => resolve(null), 3500);
      audio.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
      };
      audio.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
    });
    if (htmlDuration !== null) return htmlDuration;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  // Fallback for VBR/WebM containers where HTMLAudioElement reports Infinity duration.
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Could not read audio file duration. Check file format.');
  }
  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    if (!Number.isFinite(decoded.duration) || decoded.duration <= 0) {
      throw new Error('Could not determine audio duration.');
    }
    return decoded.duration;
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

function formatSizeKb(bytes: number): string {
  const kb = bytes / 1024;
  return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

export function NotificationSoundsTab({
  guildMuted,
  setGuildMuted,
  browserPerm,
  setBrowserPerm,
  pushSubscribed,
  pushBusy,
  setPushBusy,
  togglePushSubscription,
  isStandalone,
  canInstall,
  swActive,
  installing,
  setInstalling,
  triggerInstall,
  desktopBridge,
  onOpenHotkeys,
  onOpenDesktopPreferences,
}: NotificationSoundsTabProps) {
  const limits = useGuildStore((s) => s.guild?.limits) ?? DEFAULT_GUILD_LIMITS;
  const maxKb = limits.maxNotificationSoundKb;
  const maxBytes = maxKb * 1024;
  const maxDurationSec = limits.maxNotificationSoundDurationSec;
  const maxCount = limits.maxNotificationSoundsPerUser;

  const voiceInputMode = useVoiceMediaStore((s) => s.inputMode);

  const soundEnabled = useSoundSettingsStore((s) => s.enabled);
  const soundVolume = useSoundSettingsStore((s) => s.volume);
  const voiceSounds = useSoundSettingsStore((s) => s.voiceSounds);
  const mentionSounds = useSoundSettingsStore((s) => s.mentionSounds);
  const customSounds = useSoundSettingsStore((s) => s.customSounds);
  const preferences = useSoundSettingsStore((s) => s.preferences);
  const soundsLoaded = useSoundSettingsStore((s) => s.soundsLoaded);

  const setSoundEnabled = useSoundSettingsStore((s) => s.setEnabled);
  const setSoundVolume = useSoundSettingsStore((s) => s.setVolume);
  const setVoiceSounds = useSoundSettingsStore((s) => s.setVoiceSounds);
  const setMentionSounds = useSoundSettingsStore((s) => s.setMentionSounds);
  const fetchServerSounds = useSoundSettingsStore((s) => s.fetchServerSounds);
  const setEventSound = useSoundSettingsStore((s) => s.setEventSound);
  const resetAllEventSounds = useSoundSettingsStore((s) => s.resetAllEventSounds);
  const uploadCustomSound = useSoundSettingsStore((s) => s.uploadCustomSound);
  const renameCustomSound = useSoundSettingsStore((s) => s.renameCustomSound);
  const deleteCustomSound = useSoundSettingsStore((s) => s.deleteCustomSound);

  const [soundError, setSoundError] = useState<string | null>(null);
  const [previewingKey, setPreviewingKey] = useState<string | null>(null);
  const [resettingAll, setResettingAll] = useState(false);

  // Inline upload panel state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadMime, setUploadMime] = useState<AllowedNotificationSoundMimeType | null>(null);
  const [uploadDuration, setUploadDuration] = useState<number | null>(null);
  const [uploadBase64, setUploadBase64] = useState<string | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [assignAfterUpload, setAssignAfterUpload] = useState<SoundEffectType | ''>('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [localPreviewPlaying, setLocalPreviewPlaying] = useState(false);

  // Inline rename & delete state
  const [editingSoundId, setEditingSoundId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [renameBusyId, setRenameBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);

  // Desktop tray preference & notification feedback state
  const [closeToTray, setCloseToTray] = useState<boolean>(true);
  const [trayPrefBusy, setTrayPrefBusy] = useState(false);
  const [testNotifSent, setTestNotifSent] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const localAudioRef = useRef<HTMLAudioElement | null>(null);
  const localPreviewUrlRef = useRef<string | null>(null);
  const testNotifTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!soundsLoaded) {
      void fetchServerSounds().catch(() => undefined);
    }
  }, [soundsLoaded, fetchServerSounds]);

  useEffect(() => {
    if (!desktopBridge) return;
    let cancelled = false;
    void desktopBridge
      .getPreferences()
      .then((prefs) => {
        if (!cancelled) {
          setCloseToTray(prefs.closeToTray);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [desktopBridge]);

  useEffect(() => {
    return () => {
      soundFx.stopPreview();
      if (testNotifTimerRef.current !== null) {
        window.clearTimeout(testNotifTimerRef.current);
      }
      if (localAudioRef.current) {
        localAudioRef.current.pause();
        localAudioRef.current = null;
      }
      if (localPreviewUrlRef.current) {
        URL.revokeObjectURL(localPreviewUrlRef.current);
        localPreviewUrlRef.current = null;
      }
    };
  }, []);

  const stopLocalPreview = () => {
    if (localAudioRef.current) {
      localAudioRef.current.pause();
      localAudioRef.current.currentTime = 0;
      localAudioRef.current = null;
    }
    if (localPreviewUrlRef.current) {
      URL.revokeObjectURL(localPreviewUrlRef.current);
      localPreviewUrlRef.current = null;
    }
    setLocalPreviewPlaying(false);
  };

  const resetUploadForm = (closeAfter = false) => {
    stopLocalPreview();
    setUploadFile(null);
    setUploadMime(null);
    setUploadDuration(null);
    setUploadBase64(null);
    setUploadName('');
    setAssignAfterUpload('');
    setUploadError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (closeAfter) {
      setUploadOpen(false);
    }
  };

  const togglePreview = (
    key: string,
    selection: SoundSelection,
    fallbackEvent: SoundEffectType = 'mention',
  ) => {
    stopLocalPreview();
    if (previewingKey === key) {
      soundFx.stopPreview();
      setPreviewingKey(null);
      return;
    }
    setPreviewingKey(key);
    soundFx.previewSelection(selection, fallbackEvent, () => {
      setPreviewingKey((cur) => (cur === key ? null : cur));
    });
  };

  const handleSelectEventSound = async (event: SoundEffectType, selection: SoundSelection) => {
    setSoundError(null);
    if (selection !== 'none') {
      stopLocalPreview();
      const key = `event:${event}`;
      setPreviewingKey(key);
      soundFx.previewSelection(selection, event, () => {
        setPreviewingKey((cur) => (cur === key ? null : cur));
      });
    } else if (previewingKey === `event:${event}`) {
      soundFx.stopPreview();
      setPreviewingKey(null);
    }

    try {
      await setEventSound(event, selection);
    } catch (err) {
      setSoundError(err instanceof ApiError ? err.message : 'Failed to save sound preference');
    }
  };

  const handleResetAll = async () => {
    setSoundError(null);
    setResettingAll(true);
    try {
      await resetAllEventSounds();
    } catch (err) {
      setSoundError(err instanceof ApiError ? err.message : 'Failed to reset sound preferences');
    } finally {
      setResettingAll(false);
    }
  };

  const processSelectedFile = async (file: File) => {
    stopLocalPreview();
    setUploadError(null);
    setUploadFile(null);
    setUploadMime(null);
    setUploadDuration(null);
    setUploadBase64(null);

    const mime = resolveAudioMimeType(file);
    if (!mime) {
      setUploadError('Unsupported audio format. Please select MP3, WAV, OGG, WebM, M4A, or AAC.');
      return;
    }

    if (file.size === 0) {
      setUploadError('Selected audio file is empty.');
      return;
    }

    if (file.size > maxBytes) {
      setUploadError(
        `File is too large (${formatSizeKb(file.size)}). Maximum allowed is ${maxKb} KB.`,
      );
      return;
    }

    try {
      const dur = await probeAudioDurationSec(file);
      if (dur > maxDurationSec) {
        setUploadError(
          `Clip duration (${dur.toFixed(1)}s) exceeds the ${maxDurationSec.toFixed(1)}s limit.`,
        );
        return;
      }

      const b64 = await fileToBase64(file);
      setUploadFile(file);
      setUploadMime(mime);
      setUploadDuration(dur);
      setUploadBase64(b64);
      setUploadName((prev) =>
        prev.trim() ? prev : file.name.replace(/\.[^/.]+$/, '').trim().slice(0, 40),
      );
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? err.message
          : 'Could not read audio file. Please verify it is a valid MP3, WAV, OGG, WebM, M4A, or AAC clip.',
      );
    }
  };

  const toggleLocalUploadPreview = () => {
    if (!uploadFile) return;
    if (localPreviewPlaying) {
      stopLocalPreview();
      return;
    }
    soundFx.stopPreview();
    setPreviewingKey(null);
    stopLocalPreview();

    const url = URL.createObjectURL(uploadFile);
    localPreviewUrlRef.current = url;
    const audio = new Audio(url);
    audio.volume = Math.max(0, Math.min(1, soundVolume));
    localAudioRef.current = audio;
    audio.onended = () => setLocalPreviewPlaying(false);
    audio.onerror = () => setLocalPreviewPlaying(false);
    void audio
      .play()
      .then(() => setLocalPreviewPlaying(true))
      .catch(() => setLocalPreviewPlaying(false));
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile || !uploadMime || uploadDuration === null || !uploadBase64) {
      setUploadError('Select a valid audio clip before uploading.');
      return;
    }
    const cleanName = uploadName.trim().slice(0, 40);
    if (!cleanName) {
      setUploadError('Please enter a name for this notification sound.');
      return;
    }

    setUploading(true);
    setUploadError(null);
    setSoundError(null);

    try {
      const created = await uploadCustomSound({
        name: cleanName,
        durationSec: Number(Math.max(0.05, uploadDuration).toFixed(2)),
        mimeType: uploadMime,
        dataBase64: uploadBase64,
      });

      if (assignAfterUpload) {
        await setEventSound(assignAfterUpload, `custom:${created.id}`);
      }

      resetUploadForm(true);
    } catch (err) {
      setUploadError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'Failed to upload notification sound.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleRenameSubmit = async (soundId: string) => {
    const trimmed = editingName.trim().slice(0, 40);
    if (!trimmed) return;
    setRenameBusyId(soundId);
    setSoundError(null);
    try {
      await renameCustomSound(soundId, trimmed);
      setEditingSoundId(null);
      setEditingName('');
    } catch (err) {
      setSoundError(err instanceof ApiError ? err.message : 'Failed to rename sound');
    } finally {
      setRenameBusyId(null);
    }
  };

  const handleDeleteSound = async (soundId: string, assignedCount: number) => {
    if (assignedCount > 0 && confirmDeleteId !== soundId) {
      setConfirmDeleteId(soundId);
      return;
    }
    setDeleteBusyId(soundId);
    setSoundError(null);
    try {
      if (previewingKey === `sound:${soundId}`) {
        soundFx.stopPreview();
        setPreviewingKey(null);
      }
      await deleteCustomSound(soundId);
      setConfirmDeleteId(null);
    } catch (err) {
      setSoundError(err instanceof ApiError ? err.message : 'Failed to delete sound');
    } finally {
      setDeleteBusyId(null);
    }
  };

  const hasCustomAssignments = Object.values(preferences).some((v) => v && v !== 'default');
  const notificationEvents = SOUND_EFFECT_METADATA.filter((m) => m.category === 'notifications');
  const voiceEvents = SOUND_EFFECT_METADATA.filter((m) => m.category === 'voice');
  const atLibraryLimit = customSounds.length >= maxCount;

  const assignedEventsBySoundId = new Map<string, typeof SOUND_EFFECT_METADATA[number][]>();
  for (const meta of SOUND_EFFECT_METADATA) {
    const sel = preferences[meta.id];
    if (!sel) continue;
    const cid = parseCustomSoundId(sel);
    if (!cid) continue;
    const list = assignedEventsBySoundId.get(cid) ?? [];
    list.push(meta);
    assignedEventsBySoundId.set(cid, list);
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-5">
      <div>
        <h3 className="text-sm font-semibold text-white">Audio, Video &amp; Notifications</h3>
        <p className="text-xs text-[#8b95a7] mt-0.5">
          Configure microphone, speakers, webcam, sound effects, and desktop notification preferences.
        </p>
      </div>

      {/* Audio Input & Multi-Output Devices */}
      <AudioDevicesSection />

      {/* Camera Input Device */}
      <CameraDeviceSelector variant="section" />

      {/* Guild-Wide Mute Card */}
      <div
        className={`rounded-xl border p-4 space-y-3 transition-colors ${
          guildMuted
            ? 'border-amber-500/40 bg-amber-500/10'
            : 'border-[#232a3b] bg-[#0b0d12]'
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-2">
              <span>Mute All Notifications from Guild</span>
              {guildMuted && (
                <span className="rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase">
                  Muted
                </span>
              )}
            </div>
            <div className="text-[11px] text-[#8b95a7] mt-0.5">
              Silences all sound effects, in-app banner alerts, and background Web Push notifications across this entire guild.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void setGuildMuted(!guildMuted)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              guildMuted
                ? 'bg-amber-500 text-black hover:bg-amber-400 font-bold'
                : 'border border-[#232a3b] bg-[#161a24] text-[#8b95a7] hover:text-white'
            }`}
          >
            {guildMuted ? 'Unmute Guild' : 'Mute Guild'}
          </button>
        </div>
      </div>

      {/* Master Sound Controls Card */}
      <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-white">Sound Effects (Web Audio API)</div>
            <div className="text-[11px] text-[#8b95a7]">
              Master playback volume and category toggles for this device. Per-event sounds sync across your devices.
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {hasCustomAssignments && (
              <button
                type="button"
                disabled={resettingAll}
                onClick={() => void handleResetAll()}
                className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1 text-[11px] font-medium text-[#c2c9d6] hover:text-white cursor-pointer disabled:opacity-50"
                title="Reset all event sound assignments back to Guildly defaults"
              >
                {resettingAll ? 'Resetting…' : '↺ Reset All Sounds'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                if (next) soundFx.play('mention', true);
              }}
              className={`rounded-lg px-3 py-1 text-xs font-medium cursor-pointer transition-colors ${
                soundEnabled
                  ? 'bg-indigo-600 text-white'
                  : 'border border-[#232a3b] bg-[#161a24] text-[#8b95a7]'
              }`}
            >
              {soundEnabled ? 'Enabled' : 'Muted'}
            </button>
          </div>
        </div>

        {soundEnabled && (
          <>
            <div className="pt-2 border-t border-[#1c2230] space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#c2c9d6]">Master Volume</span>
                <span className="font-mono text-indigo-300">{Math.round(soundVolume * 100)}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={soundVolume}
                onChange={(e) => setSoundVolume(parseFloat(e.target.value))}
                className="w-full accent-indigo-500 h-1.5 rounded bg-[#232a3b] cursor-pointer"
              />
            </div>

            <div className="pt-2 border-t border-[#1c2230] space-y-2.5">
              <label className="flex items-center justify-between text-xs cursor-pointer">
                <div>
                  <div className="font-medium text-white">Voice Room Join, Leave &amp; Mute Cues</div>
                  <div className="text-[11px] text-[#8b95a7]">
                    Plays audio cues for voice stage joins, leaves, mute/unmute, and deafen/undeafen.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={voiceSounds}
                  onChange={(e) => setVoiceSounds(e.target.checked)}
                  className="h-4 w-4 rounded accent-indigo-500 cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between text-xs cursor-pointer">
                <div>
                  <div className="font-medium text-white">Notification &amp; Chat Alerts</div>
                  <div className="text-[11px] text-[#8b95a7]">
                    Plays audio cues for @mentions, Direct Messages, incoming channel messages, and sent messages.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={mentionSounds}
                  onChange={(e) => setMentionSounds(e.target.checked)}
                  className="h-4 w-4 rounded accent-indigo-500 cursor-pointer"
                />
              </label>
            </div>
          </>
        )}
      </div>

      {soundError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{soundError}</span>
          <button
            type="button"
            onClick={() => setSoundError(null)}
            className="text-rose-300 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Custom Event Sound Assignments Card */}
      <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-4">
        <div>
          <div className="text-xs font-semibold text-white">Event Sound Assignments</div>
          <div className="text-[11px] text-[#8b95a7] mt-0.5">
            Choose a built-in chime, silence an event, or pick one of your uploaded clips. Changes save and sync automatically.
          </div>
        </div>

        {(
          [
            { title: 'Notifications & Chat', items: notificationEvents },
            { title: 'Voice Stage Cues', items: voiceEvents },
          ] as const
        ).map((group) => (
          <div key={group.title} className="space-y-2 pt-2 border-t border-[#1c2230]">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
              {group.title}
            </div>
            <div className="space-y-1.5">
              {group.items.map((meta) => {
                const currentSelection: SoundSelection = preferences[meta.id] ?? 'default';
                const previewKey = `event:${meta.id}`;
                const isPlaying = previewingKey === previewKey;
                const isSilent = currentSelection === 'none';

                return (
                  <div
                    key={meta.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-[#1a2030] bg-[#10141e] px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white flex items-center gap-1.5">
                        <span>{meta.icon}</span>
                        <span>{meta.label}</span>
                      </div>
                      <div className="text-[10px] text-[#7f8aa0] truncate">{meta.description}</div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <select
                        aria-label={`Sound for ${meta.label}`}
                        value={currentSelection}
                        onChange={(e) =>
                          void handleSelectEventSound(meta.id, e.target.value as SoundSelection)
                        }
                        className="w-48 sm:w-52 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1 text-xs text-white focus:border-indigo-500 focus:outline-none cursor-pointer"
                      >
                        <optgroup label="Default & Silent">
                          <option value="default">Default ({meta.defaultLabel})</option>
                          <option value="none">🔇 Silent (Off)</option>
                        </optgroup>
                        <optgroup label="Built-in Presets">
                          {BUILTIN_SOUND_PRESETS.map((preset) => (
                            <option key={preset.id} value={`preset:${preset.id}`}>
                              ✨ {preset.label}
                            </option>
                          ))}
                        </optgroup>
                        {customSounds.length > 0 && (
                          <optgroup label="My Custom Sounds">
                            {customSounds.map((sound) => (
                              <option key={sound.id} value={`custom:${sound.id}`}>
                                🎵 {sound.name}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>

                      <button
                        type="button"
                        disabled={isSilent}
                        onClick={() => togglePreview(previewKey, currentSelection, meta.id)}
                        title={
                          isSilent
                            ? 'Event is silenced'
                            : isPlaying
                              ? 'Stop preview'
                              : `Preview ${meta.label}`
                        }
                        className={`h-7 w-8 rounded-lg border flex items-center justify-center text-xs transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                          isPlaying
                            ? 'border-indigo-400 bg-indigo-600/30 text-indigo-200'
                            : 'border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] text-[#c2c9d6] hover:text-white'
                        }`}
                      >
                        {isPlaying ? '⏹' : '▶'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* My Custom Notification Sounds Library Card */}
      <RoomEntrySoundSection />

      <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-2">
              <span>My Custom Notification Sounds</span>
              <span className="rounded-full border border-indigo-500/30 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-mono text-indigo-300">
                {customSounds.length} / {maxCount}
              </span>
            </div>
            <div className="text-[11px] text-[#8b95a7] mt-0.5">
              Private to your account &amp; synced across devices. Max {maxDurationSec}s, {maxKb} KB per clip (MP3, WAV, OGG, WebM, M4A, AAC).
            </div>
          </div>

          <button
            type="button"
            disabled={atLibraryLimit && !uploadOpen}
            onClick={() => {
              if (uploadOpen) {
                resetUploadForm(true);
              } else {
                setUploadError(null);
                setUploadOpen(true);
              }
            }}
            className="shrink-0 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-3 py-1.5 text-xs font-semibold text-white transition-colors cursor-pointer"
            title={
              atLibraryLimit
                ? `Library limit reached (${maxCount} sounds). Delete a sound to upload another.`
                : 'Upload a custom notification sound'
            }
          >
            {uploadOpen ? 'Close Uploader' : '+ Upload Sound'}
          </button>
        </div>

        {/* Inline Collapsible Uploader */}
        {uploadOpen && (
          <form
            onSubmit={(e) => void handleUploadSubmit(e)}
            className="rounded-xl border border-indigo-500/30 bg-[#101420] p-3.5 space-y-3"
          >
            {uploadError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {uploadError}
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="audio/mpeg,audio/mp3,audio/wav,audio/ogg,audio/webm,audio/mp4,audio/x-m4a,audio/aac,.mp3,.wav,.ogg,.webm,.m4a,.aac"
              onChange={(e) => {
                const selected = e.target.files?.[0];
                if (selected) void processSelectedFile(selected);
              }}
              className="hidden"
            />

            <div
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void processSelectedFile(dropped);
              }}
              className={`rounded-xl border border-dashed p-3.5 text-center transition-colors cursor-pointer ${
                dragActive
                  ? 'border-indigo-400 bg-indigo-500/15'
                  : 'border-[#33405c] hover:border-indigo-400/60 bg-[#0b0e17]'
              }`}
            >
              {uploadFile ? (
                <div className="flex items-center justify-between gap-2 text-xs text-white">
                  <div className="flex items-center gap-2 truncate">
                    <span>🎵</span>
                    <span className="truncate font-medium">{uploadFile.name}</span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-indigo-300">
                    {uploadDuration !== null ? `${uploadDuration.toFixed(2)}s · ` : ''}
                    {formatSizeKb(uploadFile.size)}
                  </span>
                </div>
              ) : (
                <div className="space-y-1 text-xs text-[#9aa3b5]">
                  <div className="font-medium text-indigo-300">
                    Click to select or drag &amp; drop an audio file
                  </div>
                  <div className="text-[11px] text-[#6e778c]">
                    MP3, WAV, OGG, WebM, M4A, AAC · up to {maxDurationSec}s &amp; {maxKb} KB
                  </div>
                </div>
              )}
            </div>

            {uploadFile && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7] mb-1">
                    Sound Name
                  </label>
                  <input
                    type="text"
                    value={uploadName}
                    onChange={(e) => setUploadName(e.target.value)}
                    maxLength={40}
                    placeholder="e.g. Cozy Bell, Ping"
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7] mb-1">
                    Assign Immediately (Optional)
                  </label>
                  <select
                    value={assignAfterUpload}
                    onChange={(e) => setAssignAfterUpload(e.target.value as SoundEffectType | '')}
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none cursor-pointer"
                  >
                    <option value="">Keep in library only</option>
                    {SOUND_EFFECT_METADATA.map((m) => (
                      <option key={m.id} value={m.id}>
                        Assign to {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              <div>
                {uploadFile && (
                  <button
                    type="button"
                    onClick={toggleLocalUploadPreview}
                    className="rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 px-3 py-1 text-xs font-medium text-indigo-200 cursor-pointer"
                  >
                    {localPreviewPlaying ? '⏹ Stop Audition' : '▶ Audition Clip'}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => resetUploadForm(true)}
                  className="rounded-lg border border-[#232a3b] bg-[#161a24] px-3 py-1 text-xs text-[#9aa3b5] hover:text-white cursor-pointer disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploading || !uploadFile || !uploadBase64 || !uploadName.trim()}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-3.5 py-1 text-xs font-semibold text-white cursor-pointer"
                >
                  {uploading ? 'Uploading…' : 'Save Sound'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Uploaded Sounds List */}
        {customSounds.length === 0 ? (
          <div className="rounded-lg border border-[#1a2030] bg-[#0f131d] px-4 py-5 text-center text-xs text-[#6e778c]">
            No custom notification sounds uploaded yet. Click <strong className="text-indigo-300">+ Upload Sound</strong> to add your own chimes or alerts.
          </div>
        ) : (
          <div className="space-y-1.5">
            {customSounds.map((sound) => {
              const previewKey = `sound:${sound.id}`;
              const isPlaying = previewingKey === previewKey;
              const isEditing = editingSoundId === sound.id;
              const assignedEvents = assignedEventsBySoundId.get(sound.id) ?? [];
              const isConfirmingDelete = confirmDeleteId === sound.id;
              const isBusy = renameBusyId === sound.id || deleteBusyId === sound.id;

              return (
                <div
                  key={sound.id}
                  className="rounded-lg border border-[#1a2030] bg-[#10141e] px-3 py-2 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => togglePreview(previewKey, `custom:${sound.id}`)}
                        title={isPlaying ? 'Stop preview' : `Preview ${sound.name}`}
                        className={`h-7 w-7 rounded-lg border flex items-center justify-center text-xs shrink-0 transition-colors cursor-pointer ${
                          isPlaying
                            ? 'border-indigo-400 bg-indigo-600/30 text-indigo-200'
                            : 'border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] text-[#c2c9d6] hover:text-white'
                        }`}
                      >
                        {isPlaying ? '⏹' : '▶'}
                      </button>

                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={editingName}
                              onChange={(e) => setEditingName(e.target.value)}
                              maxLength={40}
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleRenameSubmit(sound.id);
                                } else if (e.key === 'Escape') {
                                  setEditingSoundId(null);
                                  setEditingName('');
                                }
                              }}
                              className="w-44 rounded border border-indigo-500/60 bg-[#0b0d12] px-2 py-0.5 text-xs text-white focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={isBusy || !editingName.trim()}
                              onClick={() => void handleRenameSubmit(sound.id)}
                              className="rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-2 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSoundId(null);
                                setEditingName('');
                              }}
                              className="rounded border border-[#232a3b] bg-[#161a24] px-2 py-0.5 text-[10px] text-[#9aa3b5] hover:text-white cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-medium text-white truncate">
                              {sound.name}
                            </span>
                            <span className="text-[10px] font-mono text-[#6e778c]">
                              {sound.durationSec.toFixed(1)}s · {formatSizeKb(sound.sizeBytes)}
                            </span>
                            {assignedEvents.map((ev) => (
                              <span
                                key={ev.id}
                                className="rounded-full border border-indigo-500/30 bg-indigo-500/15 px-1.5 py-0.2 text-[9px] font-medium text-indigo-200"
                              >
                                {ev.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setEditingSoundId(sound.id);
                            setEditingName(sound.name);
                          }}
                          title="Rename sound"
                          className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2 py-1 text-[11px] text-[#9aa3b5] hover:text-white cursor-pointer disabled:opacity-40"
                        >
                          ✏️
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteSound(sound.id, assignedEvents.length)}
                          title="Delete sound"
                          className="rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2 py-1 text-[11px] text-rose-300 cursor-pointer disabled:opacity-40"
                        >
                          🗑️
                        </button>
                      </div>
                    )}
                  </div>

                  {isConfirmingDelete && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px]">
                      <span className="text-amber-200">
                        Assigned to {assignedEvents.map((e) => e.label).join(', ')} — deleting reverts{' '}
                        {assignedEvents.length === 1 ? 'this event' : 'these events'} to Default.
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={deleteBusyId === sound.id}
                          onClick={() => void handleDeleteSound(sound.id, assignedEvents.length)}
                          className="rounded bg-rose-600 hover:bg-rose-500 px-2 py-0.5 text-[10px] font-semibold text-white cursor-pointer disabled:opacity-50"
                        >
                          {deleteBusyId === sound.id ? 'Deleting…' : 'Delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded border border-[#232a3b] bg-[#161a24] px-2 py-0.5 text-[10px] text-[#9aa3b5] hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* OS / Background Notifications Card (Desktop App vs Browser/PWA) */}
      {desktopBridge ? (
        <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-white flex items-center gap-2">
                <span>Windows Notifications</span>
                <span className="rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase">
                  Desktop App
                </span>
              </div>
              <div className="text-[11px] text-[#8b95a7] mt-0.5">
                Native Windows alerts appear automatically for @mentions and direct messages while
                Guildly is minimized, unfocused, or running in the system tray.
              </div>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider shrink-0 ${
                closeToTray
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
              }`}
            >
              {closeToTray ? 'Active' : 'Tray Off'}
            </span>
          </div>

          <label className="pt-2.5 border-t border-[#1c2230] flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-white">
                Keep running in system tray when closed
              </div>
              <div className="text-[11px] text-[#8b95a7]">
                {closeToTray
                  ? 'Clicking ✕ hides Guildly to the Windows system tray so you keep receiving notifications. Fully quitting the app stops alerts.'
                  : 'Clicking ✕ currently quits Guildly completely, which stops notifications. Turn this on to keep receiving alerts in the background.'}
              </div>
            </div>
            <input
              type="checkbox"
              checked={closeToTray}
              disabled={trayPrefBusy}
              onChange={async (e) => {
                const next = e.target.checked;
                setTrayPrefBusy(true);
                try {
                  const updated = await desktopBridge.updatePreferences({ closeToTray: next });
                  setCloseToTray(updated.closeToTray);
                } finally {
                  setTrayPrefBusy(false);
                }
              }}
              className="h-4 w-4 rounded accent-cyan-500 cursor-pointer shrink-0 disabled:opacity-50"
            />
          </label>

          <div className="pt-2.5 border-t border-[#1c2230] flex items-center justify-between gap-3">
            <span className="text-[11px] text-[#8b95a7]">
              {testNotifSent
                ? 'Test notification sent to Windows.'
                : 'Send a quick test alert to verify Windows notifications are showing.'}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {onOpenDesktopPreferences && (
                <button
                  type="button"
                  onClick={onOpenDesktopPreferences}
                  className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1 text-xs font-medium text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
                >
                  Desktop Settings
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  desktopBridge.showNativeNotification({
                    title: 'Guildly',
                    body: 'Windows notifications are working!',
                    channelId: '',
                    messageId: '',
                    silent: false,
                  });
                  setTestNotifSent(true);
                  if (testNotifTimerRef.current !== null) {
                    window.clearTimeout(testNotifTimerRef.current);
                  }
                  testNotifTimerRef.current = window.setTimeout(() => {
                    setTestNotifSent(false);
                    testNotifTimerRef.current = null;
                  }, 4000);
                }}
                className="rounded-lg bg-cyan-600 hover:bg-cyan-500 px-3 py-1 text-xs font-medium text-white transition-colors cursor-pointer"
              >
                Send Test Alert
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Browser / PWA Background Notifications Card */}
          <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white">
                  Desktop &amp; Background Notifications
                </div>
                <div className="text-[11px] text-[#8b95a7] mt-0.5">
                  Get OS notification banners for @mentions and direct messages even when Guildly is
                  closed. While Guildly is open, you&apos;ll see in-app notifications instead.
                </div>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider shrink-0 ${
                  browserPerm === 'denied'
                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                    : pushSubscribed
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                }`}
              >
                {browserPerm === 'denied' ? 'Blocked' : pushSubscribed ? 'Enabled' : 'Off'}
              </span>
            </div>

            <div className="pt-2.5 border-t border-[#1c2230] flex items-center justify-between gap-3">
              <span className="text-xs text-[#8b95a7]">
                {browserPerm === 'denied'
                  ? 'Notifications are blocked in your browser site permissions. Allow them in your browser settings to turn them on.'
                  : pushSubscribed
                    ? 'Enabled on this device — you will get alerts even when Guildly is closed.'
                    : 'Turn on to receive alerts when Guildly is closed.'}
              </span>
              {browserPerm !== 'denied' &&
                (pushSubscribed ? (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={async () => {
                      setPushError(null);
                      setPushBusy(true);
                      try {
                        await togglePushSubscription();
                      } finally {
                        setPushBusy(false);
                      }
                    }}
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1 text-xs font-medium text-rose-300 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {pushBusy ? 'Updating…' : 'Turn Off'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={async () => {
                      setPushError(null);
                      if (
                        typeof window === 'undefined' ||
                        !('Notification' in window) ||
                        !('serviceWorker' in navigator)
                      ) {
                        setPushError('This browser does not support background notifications.');
                        return;
                      }
                      setPushBusy(true);
                      try {
                        const res =
                          Notification.permission === 'granted'
                            ? 'granted'
                            : await Notification.requestPermission();
                        setBrowserPerm(res);
                        if (res === 'granted') {
                          const ok = await subscribeToPush();
                          if (ok) {
                            soundFx.play('mention', true);
                          } else {
                            setPushError(
                              'Could not enable background notifications in this browser. Make sure you are on HTTPS or localhost and notifications are allowed.',
                            );
                          }
                        } else if (res === 'denied') {
                          setPushError('Notification permission was blocked by your browser.');
                        }
                      } finally {
                        setPushBusy(false);
                      }
                    }}
                    className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1 text-xs font-medium text-white transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {pushBusy ? 'Enabling…' : 'Turn On'}
                  </button>
                ))}
            </div>

            {pushError && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                {pushError}
              </div>
            )}
          </div>

          {/* Install Web App (PWA) Card */}
          <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white flex items-center gap-2">
                  <span>Install Guildly Web App</span>
                  {isStandalone ? (
                    <span className="rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase">
                      Installed
                    </span>
                  ) : (
                    <span className="rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase">
                      Web Browser
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[#8b95a7] mt-0.5">
                  {isStandalone
                    ? 'Guildly is running in its own app window with taskbar/home screen unread badges.'
                    : 'Install Guildly as a standalone app window for quick access, offline support, and unread badges.'}
                </div>
              </div>

              {canInstall ? (
                <button
                  type="button"
                  disabled={installing}
                  onClick={async () => {
                    setInstalling(true);
                    try {
                      await triggerInstall();
                    } finally {
                      setInstalling(false);
                    }
                  }}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/30 transition-all cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {installing ? 'Installing…' : 'Install App'}
                </button>
              ) : !isStandalone ? (
                <span className="text-[11px] text-[#6e778c] text-right shrink-0">
                  Use your browser&apos;s address bar ⤓ or menu to install
                </span>
              ) : null}
            </div>

            <div className="pt-2 border-t border-[#1c2230] grid grid-cols-2 gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 text-[#8b95a7]">
                <span
                  className={`h-2 w-2 rounded-full ${swActive ? 'bg-emerald-400' : 'bg-amber-400'}`}
                />
                <span>
                  Offline Support:{' '}
                  <strong className="text-white">{swActive ? 'Ready' : 'Starting…'}</strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[#8b95a7]">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span>
                  Unread Badge: <strong className="text-white">Mentions &amp; DMs</strong>
                </span>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Voice Input Mode & Hotkeys Card */}
      <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-2">
              <span>Voice Input Mode &amp; Hotkeys</span>
              {desktopBridge && (
                <span className="rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase">
                  Windows App
                </span>
              )}
            </div>
            <div className="text-[11px] text-[#8b95a7] mt-0.5">
              Switch between automatic Voice Activity and Push-to-Talk microphone gating.
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenHotkeys}
            className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:text-white cursor-pointer"
          >
            ⌨ Open Hotkeys Settings
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => {
              voiceController.setInputMode('voice-activity');
              void desktopBridge?.setShortcuts({ inputMode: 'voice-activity' });
            }}
            className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
              voiceInputMode === 'voice-activity'
                ? 'border-cyan-400 bg-cyan-950/30 ring-1 ring-cyan-400/40'
                : 'border-[#232a3b] bg-[#10141e] hover:border-cyan-500/40'
            }`}
          >
            <div className="text-xs font-semibold text-white">Voice Activity</div>
            <div className="text-[10px] text-[#8b95a7] mt-0.5">
              Auto-detect speech whenever unmuted.
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              voiceController.setInputMode('push-to-talk');
              void desktopBridge?.setShortcuts({ inputMode: 'push-to-talk' });
            }}
            className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
              voiceInputMode === 'push-to-talk'
                ? 'border-cyan-400 bg-cyan-950/30 ring-1 ring-cyan-400/40'
                : 'border-[#232a3b] bg-[#10141e] hover:border-cyan-500/40'
            }`}
          >
            <div className="text-xs font-semibold text-white">Push-to-Talk</div>
            <div className="text-[10px] text-[#8b95a7] mt-0.5">
              Hold your PTT key to transmit voice audio.
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
