'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ALLOWED_ENTRY_SOUND_MIME_TYPES,
  DEFAULT_GUILD_LIMITS,
  Permissions,
  hasPermission,
  type AllowedEntrySoundMimeType,
} from '@guildly/shared';
import { ApiError } from '@/lib/api';
import { fileToBase64 } from '@/lib/files';
import { useEntrySoundStore } from '@/stores/entry-sound-store';
import { useGuildStore } from '@/stores/guild-store';

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_ENTRY_SOUND_MIME_TYPES);

const MIME_BY_EXT: Record<string, AllowedEntrySoundMimeType> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  m4a: 'audio/x-m4a',
  aac: 'audio/aac',
};

function resolveAudioMimeType(file: File): AllowedEntrySoundMimeType | null {
  const normalizedType = file.type.toLowerCase().split(';')[0]?.trim() ?? '';
  if (ALLOWED_MIME_SET.has(normalizedType)) {
    return normalizedType as AllowedEntrySoundMimeType;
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

export function RoomEntrySoundSection() {
  const guildLimits = useGuildStore((s) => s.guild?.limits ?? DEFAULT_GUILD_LIMITS);
  const permissions = useGuildStore((s) => s.permissions);
  const canUseSoundboard = hasPermission(permissions, Permissions.USE_SOUNDBOARD);

  const entrySound = useEntrySoundStore((s) => s.entrySound);
  const loaded = useEntrySoundStore((s) => s.loaded);
  const playOthersEntryClips = useEntrySoundStore((s) => s.playOthersEntryClips);
  const previewing = useEntrySoundStore((s) => s.previewing);
  const setPlayOthersEntryClips = useEntrySoundStore((s) => s.setPlayOthersEntryClips);
  const fetchMyEntrySound = useEntrySoundStore((s) => s.fetchMyEntrySound);
  const uploadEntrySound = useEntrySoundStore((s) => s.uploadEntrySound);
  const setEntrySoundEnabled = useEntrySoundStore((s) => s.setEntrySoundEnabled);
  const deleteMyEntrySound = useEntrySoundStore((s) => s.deleteMyEntrySound);
  const previewEntrySound = useEntrySoundStore((s) => s.previewEntrySound);
  const stopPreview = useEntrySoundStore((s) => s.stopPreview);

  const maxKb = guildLimits.maxEntrySoundKb ?? DEFAULT_GUILD_LIMITS.maxEntrySoundKb;
  const maxBytes = maxKb * 1024;
  const maxDurationSec =
    guildLimits.maxEntrySoundDurationSec ?? DEFAULT_GUILD_LIMITS.maxEntrySoundDurationSec;

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadMime, setUploadMime] = useState<AllowedEntrySoundMimeType | null>(null);
  const [uploadDuration, setUploadDuration] = useState<number | null>(null);
  const [uploadBase64, setUploadBase64] = useState<string | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!loaded) {
      void fetchMyEntrySound().catch(() => undefined);
    }
    return () => {
      stopPreview();
    };
  }, [loaded, fetchMyEntrySound, stopPreview]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2600);
  };

  const resetUploadForm = (closeAfter = false) => {
    setUploadFile(null);
    setUploadMime(null);
    setUploadDuration(null);
    setUploadBase64(null);
    setUploadName('');
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (closeAfter) setUploadOpen(false);
  };

  const processSelectedFile = async (file: File) => {
    setError(null);
    setUploadFile(null);
    setUploadMime(null);
    setUploadDuration(null);
    setUploadBase64(null);

    const mime = resolveAudioMimeType(file);
    if (!mime) {
      setError('Unsupported audio format. Use MP3, WAV, OGG, WebM, M4A, or AAC.');
      return;
    }
    if (file.size === 0) {
      setError('Selected audio file is empty.');
      return;
    }
    if (file.size > maxBytes) {
      setError(
        `Clip is too large (${Math.round(file.size / 1024)} KB). Maximum size is ${maxKb} KB.`,
      );
      return;
    }

    try {
      const durationSec = await probeAudioDurationSec(file);
      if (durationSec > maxDurationSec + 0.05) {
        setError(
          `Clip is too long (${durationSec.toFixed(1)}s). Maximum duration is ${maxDurationSec}s.`,
        );
        return;
      }
      const base64 = await fileToBase64(file);
      const cleanName = file.name
        .replace(/\.[^/.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .slice(0, 40);

      setUploadFile(file);
      setUploadMime(mime);
      setUploadDuration(Math.min(Math.max(durationSec, 0.05), maxDurationSec));
      setUploadBase64(base64);
      setUploadName(cleanName || 'Entry Clip');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect selected audio file.');
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile || !uploadMime || !uploadDuration || !uploadBase64) {
      setError('Choose an audio file first.');
      return;
    }
    const trimmedName = uploadName.trim();
    if (!trimmedName) {
      setError('Enter a name for your room entry clip.');
      return;
    }

    setUploading(true);
    setError(null);
    try {
      await uploadEntrySound({
        name: trimmedName,
        mimeType: uploadMime,
        durationSec: uploadDuration,
        dataBase64: uploadBase64,
        enabled: true,
      });
      resetUploadForm(true);
      showNotice('Room entry clip saved ✓');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload entry clip');
    } finally {
      setUploading(false);
    }
  };

  const handleToggleEnabled = async () => {
    if (!entrySound || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await setEntrySoundEnabled(!entrySound.enabled);
      showNotice(updated.enabled ? 'Room entry clip enabled' : 'Room entry clip disabled');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update entry clip');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!entrySound || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteMyEntrySound();
      setConfirmDelete(false);
      showNotice('Room entry clip removed');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove entry clip');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-white flex items-center gap-2">
            <span>Custom Room Entry Clip</span>
            {entrySound && (
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  entrySound.enabled && canUseSoundboard
                    ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                    : 'border-[#2b3347] bg-[#161a24] text-[#8b95a7]'
                }`}
              >
                {entrySound.enabled && canUseSoundboard ? 'Active' : 'Disabled'}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#8b95a7] mt-0.5">
            Plays aloud to everyone in a voice room when you join, replacing the default join chime.
            Max {maxDurationSec}s, {maxKb} KB (MP3, WAV, OGG, WebM, M4A, AAC).
          </div>
        </div>

        <button
          type="button"
          disabled={!canUseSoundboard && !uploadOpen}
          onClick={() => {
            if (uploadOpen) {
              resetUploadForm(true);
            } else {
              setError(null);
              setConfirmDelete(false);
              setUploadOpen(true);
            }
          }}
          className="shrink-0 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-3 py-1.5 text-xs font-semibold text-white transition-colors cursor-pointer"
          title={
            !canUseSoundboard
              ? 'Requires the Use Soundboard permission'
              : entrySound
                ? 'Replace your room entry clip'
                : 'Upload a personal room entry clip'
          }
        >
          {uploadOpen ? 'Close Uploader' : entrySound ? 'Replace Clip' : '+ Upload Clip'}
        </button>
      </div>

      {!canUseSoundboard && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          Your role does not currently have the <strong>Use Soundboard</strong> permission, so your
          personal room entry clip cannot be uploaded or played on join.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {/* Inline Uploader */}
      {uploadOpen && (
        <form
          onSubmit={(e) => void handleUploadSubmit(e)}
          className="rounded-xl border border-indigo-500/30 bg-[#101420] p-3.5 space-y-3"
        >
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
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOver(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) void processSelectedFile(dropped);
            }}
            className={`rounded-lg border border-dashed px-4 py-4 text-center transition-colors cursor-pointer ${
              isDragOver
                ? 'border-indigo-400 bg-indigo-500/15'
                : 'border-[#2d364d] bg-[#0b0e16] hover:border-indigo-500/50'
            }`}
          >
            {uploadFile ? (
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-white">
                <span className="font-medium truncate max-w-[260px]">{uploadFile.name}</span>
                <span className="text-[11px] text-[#8b95a7] font-mono">
                  {uploadDuration?.toFixed(1)}s · {formatSizeKb(uploadFile.size)}
                </span>
              </div>
            ) : (
              <div className="space-y-1 text-xs text-[#9aa3b5]">
                <div className="font-medium text-indigo-300">
                  Click to select or drag &amp; drop an audio clip
                </div>
                <div className="text-[11px] text-[#6e778c]">
                  MP3, WAV, OGG, WebM, M4A, AAC · up to {maxDurationSec}s &amp; {maxKb} KB
                </div>
              </div>
            )}
          </div>

          {uploadFile && (
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7] mb-1">
                Clip Name
              </label>
              <input
                type="text"
                value={uploadName}
                onChange={(e) => setUploadName(e.target.value)}
                maxLength={40}
                placeholder="e.g. Airhorn Entrance, Fanfare"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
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
              {uploading ? 'Uploading…' : 'Save Entry Clip'}
            </button>
          </div>
        </form>
      )}

      {/* Current Entry Clip Card */}
      {entrySound ? (
        <div className="rounded-lg border border-[#1e2433] bg-[#0f131d] px-3 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => (previewing ? stopPreview() : previewEntrySound())}
              className="h-7 w-7 shrink-0 rounded-lg border border-indigo-500/35 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 flex items-center justify-center text-xs cursor-pointer"
              title={previewing ? 'Stop preview' : 'Preview entry clip'}
            >
              {previewing ? '⏹' : '▶'}
            </button>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">{entrySound.name}</div>
              <div className="text-[11px] text-[#7c8599] font-mono">
                {entrySound.durationSec.toFixed(1)}s · {formatSizeKb(entrySound.sizeBytes)}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-[#c7cfdf] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={entrySound.enabled}
                disabled={busy || (!entrySound.enabled && !canUseSoundboard)}
                onChange={() => void handleToggleEnabled()}
                className="accent-indigo-500 cursor-pointer"
              />
              <span>Enabled</span>
            </label>

            {confirmDelete ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                  className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-lg border border-[#232a3b] bg-[#161a24] px-2 py-1 text-[11px] text-[#9aa3b5] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] text-rose-300 cursor-pointer"
              >
                Remove
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-[#1a2030] bg-[#0f131d] px-4 py-4 text-center text-xs text-[#6e778c]">
          No room entry clip uploaded yet. Click{' '}
          <strong className="text-indigo-300">+ Upload Clip</strong> to set your personal walk-up
          sound.
        </div>
      )}

      {/* Listener Opt-Out Toggle */}
      <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#1a2030]">
        <div>
          <div className="text-xs font-medium text-[#e6e9f0]">Play others&apos; entry clips</div>
          <div className="text-[11px] text-[#7c8599]">
            When off, you&apos;ll hear your normal join chime instead. Volume follows your Soundboard
            slider.
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={playOthersEntryClips}
          onClick={() => setPlayOthersEntryClips(!playOthersEntryClips)}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
            playOthersEntryClips ? 'bg-indigo-600' : 'bg-[#232a3b]'
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
              playOthersEntryClips ? 'translate-x-4.5' : 'translate-x-1'
            }`}
          />
        </button>
      </div>
    </div>
  );
}
