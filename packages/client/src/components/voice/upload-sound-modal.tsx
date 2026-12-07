'use client';

import { useState, useRef, useEffect } from 'react';
import {
  DEFAULT_GUILD_LIMITS,
  type SoundboardSoundDTO,
} from '@guildly/shared';
import { api } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { useSoundboardStore } from '@/stores/soundboard-store';

export function UploadSoundModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const limits = useGuildStore((s) => s.guild?.limits) ?? DEFAULT_GUILD_LIMITS;
  const maxSoundboardKb = limits.maxSoundboardKb;
  const maxSoundboardBytes = maxSoundboardKb * 1024;
  const maxDurationSec = limits.maxSoundboardDurationSec;

  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [base64, setBase64] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const resetForm = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setIsPlayingPreview(false);
    setName('');
    setFile(null);
    setDuration(null);
    setBase64(null);
    setError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleClose = () => {
    if (uploading) return;
    resetForm();
    onClose();
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  if (!isOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;

    setError(null);

    // Validate size
    if (selected.size > maxSoundboardBytes) {
      setError(
        `File is too large (${Math.round(selected.size / 1024)} KB). Maximum allowed is ${maxSoundboardKb} KB.`,
      );
      setFile(null);
      setDuration(null);
      setBase64(null);
      return;
    }

    // Auto-fill sound name from file name if blank
    if (!name.trim()) {
      const cleanName = selected.name.replace(/\.[^/.]+$/, '').slice(0, 32);
      setName(cleanName);
    }

    // Probe duration using Audio object
    try {
      const objectUrl = URL.createObjectURL(selected);
      const audio = new Audio(objectUrl);

      const dur: number = await new Promise((resolve, reject) => {
        audio.onloadedmetadata = () => {
          resolve(audio.duration);
        };
        audio.onerror = () => {
          reject(new Error('Failed to read audio file format'));
        };
        setTimeout(() => reject(new Error('Audio duration probe timed out')), 4000);
      });

      if (!Number.isFinite(dur) || dur <= 0) {
        setError('Could not determine audio duration. Please check file format.');
        URL.revokeObjectURL(objectUrl);
        return;
      }

      if (dur > maxDurationSec) {
        setError(
          `Clip duration (${dur.toFixed(1)}s) exceeds the maximum ${maxDurationSec.toFixed(1)} second limit for soundboard clips.`,
        );
        URL.revokeObjectURL(objectUrl);
        return;
      }

      setDuration(dur);
      setFile(selected);
      URL.revokeObjectURL(objectUrl);

      // Convert to base64
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        const b64 = result.split(',')[1] ?? result;
        setBase64(b64);
      };
      reader.readAsDataURL(selected);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to probe audio file. Supported formats: MP3, WAV, OGG, WebM.';
      setError(msg);
    }
  };

  const togglePreview = () => {
    if (!file) return;
    if (isPlayingPreview && audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      setIsPlayingPreview(false);
      return;
    }

    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }

    const objectUrl = URL.createObjectURL(file);
    previewUrlRef.current = objectUrl;
    const audio = new Audio(objectUrl);
    audioRef.current = audio;
    audio.onended = () => setIsPlayingPreview(false);
    audio
      .play()
      .then(() => setIsPlayingPreview(true))
      .catch(() => setIsPlayingPreview(false));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Please provide a sound name.');
      return;
    }
    if (!file || !base64 || duration === null) {
      setError(
        `Please choose a valid audio file under ${maxDurationSec} seconds and ${maxSoundboardKb} KB.`,
      );
      return;
    }

    setUploading(true);
    setError(null);

    let mimeType = file.type;
    if (!mimeType) {
      const ext = file.name.split('.').pop()?.toLowerCase();
      if (ext === 'mp3') mimeType = 'audio/mpeg';
      else if (ext === 'wav') mimeType = 'audio/wav';
      else if (ext === 'ogg') mimeType = 'audio/ogg';
      else if (ext === 'webm') mimeType = 'audio/webm';
      else if (ext === 'm4a') mimeType = 'audio/x-m4a';
      else mimeType = 'audio/mpeg';
    }

    try {
      const res = await api.post<{ sound: SoundboardSoundDTO }>('/api/guild/soundboard', {
        name: name.trim().slice(0, 32),
        durationSec: Number(duration.toFixed(2)),
        mimeType,
        dataBase64: base64,
      });

      if (res && res.sound) {
        useSoundboardStore.getState().addSound(res.sound);
        resetForm();
        onClose();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to upload sound. Please try again.';
      setError(msg);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="modal-panel fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-md rounded-2xl border border-indigo-500/30 bg-[#0f121a] p-6 shadow-2xl">
        <div className="flex items-center justify-between pb-3 border-b border-[#232a3b]">
          <div className="flex items-center gap-2">
            <span className="text-xl">🎛️</span>
            <h3 className="text-base font-bold text-white">Add Soundboard Clip</h3>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={uploading}
            className="text-gray-400 hover:text-white transition-colors cursor-pointer text-lg disabled:opacity-40"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Sound Name */}
          <div>
            <label className="block text-[11px] font-semibold text-[#8b95a7] uppercase mb-1">
              Sound Name
            </label>
            <input
              type="text"
              placeholder="e.g. Laugh Track, Bonk, Victory"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={32}
              className="w-full rounded-xl border border-[#232a3b] bg-[#161a24] px-3.5 py-2 text-sm text-white placeholder-gray-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {/* File Picker */}
          <div>
            <label className="block text-[11px] font-semibold text-[#8b95a7] uppercase mb-1">
              Audio File (
              <span className="text-indigo-400">
                &lt; {maxDurationSec}s / {maxSoundboardKb} KB
              </span>
              )
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/mp3,audio/mpeg,audio/wav,audio/ogg,audio/webm,audio/x-m4a,audio/*"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full rounded-xl border border-dashed border-[#343e56] hover:border-indigo-400/60 bg-[#141822] p-4 text-center transition-colors cursor-pointer"
            >
              {file ? (
                <div className="flex items-center justify-between gap-2 text-xs text-white">
                  <div className="flex items-center gap-2 truncate">
                    <span className="text-base">🎵</span>
                    <span className="truncate font-medium">{file.name}</span>
                  </div>
                  <div className="shrink-0 font-mono text-[11px] text-indigo-300">
                    {duration !== null ? `${duration.toFixed(1)}s` : ''} •{' '}
                    {Math.round(file.size / 1024)} KB
                  </div>
                </div>
              ) : (
                <div className="space-y-1 text-xs text-gray-400">
                  <div className="text-xl">📁</div>
                  <div className="font-medium text-indigo-300">Click to select audio file</div>
                  <div className="text-[11px] text-gray-500">
                    MP3, WAV, OGG, WebM up to {maxSoundboardKb} KB
                  </div>
                </div>
              )}
            </button>
          </div>

          {/* Audio preview audition button */}
          {file && (
            <div className="flex items-center justify-between rounded-xl border border-[#232a3b] bg-[#161a24] px-3.5 py-2">
              <span className="text-xs text-gray-300">Audition Audio</span>
              <button
                type="button"
                onClick={togglePreview}
                className="flex items-center gap-1.5 rounded-lg bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500/40 px-3 py-1 text-xs font-semibold text-indigo-200 transition-colors cursor-pointer"
              >
                <span>{isPlayingPreview ? '⏹️ Stop' : '▶️ Play Preview'}</span>
              </button>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#232a3b]">
            <button
              type="button"
              onClick={handleClose}
              disabled={uploading}
              className="rounded-xl border border-[#232a3b] bg-[#161a24] px-4 py-2 text-xs font-semibold text-gray-300 hover:bg-[#1e2433] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={uploading || !file || !name.trim()}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-5 py-2 text-xs font-semibold text-white shadow-lg shadow-indigo-600/20 transition-colors cursor-pointer"
            >
              {uploading ? 'Uploading...' : 'Save to Soundboard'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
