'use client';

import { useRef, useState } from 'react';
import { useAudioOutputElement } from '@/lib/audio-output-router';

function formatDuration(sec: number): string {
  if (isNaN(sec) || !isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export interface CustomAudioPlayerProps {
  src: string;
  title?: string;
  subtitle?: string;
  filename?: string;
}

export function CustomAudioPlayer({
  src,
  title,
  subtitle,
  filename,
}: CustomAudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  useAudioOutputElement(audioRef);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);

  function togglePlay() {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      void a.play().catch(() => undefined);
    } else {
      a.pause();
    }
  }

  function handleSeek(e: React.ChangeEvent<HTMLInputElement>) {
    const a = audioRef.current;
    if (!a) return;
    const time = parseFloat(e.target.value);
    a.currentTime = time;
    setCurrentTime(time);
  }

  function handleVolumeChange(e: React.ChangeEvent<HTMLInputElement>) {
    const a = audioRef.current;
    if (!a) return;
    const val = parseFloat(e.target.value);
    a.volume = val;
    setVolume(val);
    if (val === 0) {
      a.muted = true;
      setIsMuted(true);
    } else if (a.muted) {
      a.muted = false;
      setIsMuted(false);
    }
  }

  function toggleMute() {
    const a = audioRef.current;
    if (!a) return;
    a.muted = !a.muted;
    setIsMuted(a.muted);
  }

  const displayTitle = title || filename || 'Audio Track';

  return (
    <div className="w-full max-w-xl rounded-xl border border-[#232a3b] bg-[#0d1017] p-3 shadow-md hover:border-indigo-500/40 transition-colors">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onTimeUpdate={() => {
          const a = audioRef.current;
          if (a) setCurrentTime(a.currentTime);
        }}
        onLoadedMetadata={() => {
          const a = audioRef.current;
          if (a) setDuration(a.duration);
        }}
        onEnded={() => setIsPlaying(false)}
      />

      <div className="flex items-center gap-3">
        {/* Play/Pause Button */}
        <button
          type="button"
          onClick={togglePlay}
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-all cursor-pointer ${
            isPlaying
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
              : 'border border-[#232a3b] bg-[#161a24] text-indigo-300 hover:bg-[#1e2433] hover:text-white'
          }`}
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? (
            <svg className="h-5 w-5 fill-current" viewBox="0 0 24 24">
              <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
            </svg>
          ) : (
            <svg className="h-5 w-5 translate-x-0.5 fill-current" viewBox="0 0 24 24">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>

        {/* Track Info & Scrubber */}
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-white">{displayTitle}</div>
              {subtitle && (
                <div className="truncate text-[10px] text-[#8b95a7]">{subtitle}</div>
              )}
            </div>
            <span className="font-mono text-[10px] text-[#8b95a7] shrink-0">
              {formatDuration(currentTime)} / {formatDuration(duration)}
            </span>
          </div>

          {/* Scrubber slider */}
          <div className="relative flex items-center">
            <div className="relative h-1.5 w-full rounded-full bg-white/10 overflow-hidden pointer-events-none">
              {duration > 0 && (
                <div
                  className="absolute inset-y-0 left-0 bg-indigo-500 rounded-full"
                  style={{ width: `${Math.min(100, (currentTime / duration) * 100)}%` }}
                />
              )}
            </div>
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.1}
              value={currentTime}
              onChange={handleSeek}
              className="absolute inset-0 h-4 w-full cursor-pointer opacity-0"
              aria-label="Seek audio position"
            />
          </div>
        </div>

        {/* Volume & Download */}
        <div className="flex items-center gap-1.5 shrink-0 pl-1">
          {/* Mute button & slider */}
          <div className="group/vol flex items-center gap-1">
            <button
              type="button"
              onClick={toggleMute}
              className="rounded p-1 text-[#8b95a7] hover:text-white cursor-pointer"
              title={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted || volume === 0 ? (
                <svg className="h-4 w-4 fill-current" viewBox="0 0 24 24">
                  <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
                </svg>
              ) : (
                <svg className="h-4 w-4 fill-current" viewBox="0 0 24 24">
                  <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
                </svg>
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : volume}
              onChange={handleVolumeChange}
              className="h-1 w-12 cursor-pointer accent-indigo-500 opacity-70 hover:opacity-100"
              aria-label="Audio volume"
            />
          </div>

          {/* Download button */}
          <a
            href={src}
            download={filename || 'audio.mp3'}
            target="_blank"
            rel="noopener noreferrer"
            title="Download audio"
            className="rounded p-1 text-[#8b95a7] hover:text-indigo-300"
          >
            <svg className="h-4 w-4 fill-current" viewBox="0 0 24 24">
              <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" />
            </svg>
          </a>
        </div>
      </div>
    </div>
  );
}
