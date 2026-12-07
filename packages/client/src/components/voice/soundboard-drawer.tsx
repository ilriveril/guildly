'use client';

import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { hasPermission, Permissions } from '@guildly/shared';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { useGuildStore } from '@/stores/guild-store';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useSoundboardStore } from '@/stores/soundboard-store';
import { UploadSoundModal } from './upload-sound-modal';

export function SoundboardDrawer({
  channelId,
  isOpen,
  onClose,
}: {
  channelId: string;
  isOpen: boolean;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [anchorStyle, setAnchorStyle] = useState<{
    bottom: number;
    left: number;
    maxHeight: number;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const permissions = useGuildStore((s) => s.permissions);
  const channels = useGuildStore((s) => s.channels);
  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const self = useGuildStore((s) => s.self);
  const isConnected = useVoiceMediaStore((s) => s.connectedChannelId === channelId);
  const serverMuted = useVoiceMediaStore((s) => s.serverMuted);

  const channel = channels.find((c) => c.id === channelId);
  const channelPerms = resolveChannelPermissions(
    permissions,
    channel,
    buildSelfViewer(self, members, roles),
  );

  const sounds = useSoundboardStore((s) => s.sounds);
  const personalVolume = useSoundboardStore((s) => s.personalVolume);
  const muted = useSoundboardStore((s) => s.muted);
  const userCooldownUntil = useSoundboardStore((s) => s.userCooldownUntil);
  const previewingSoundId = useSoundboardStore((s) => s.previewingSoundId);

  const setPersonalVolume = useSoundboardStore((s) => s.setPersonalVolume);
  const toggleMuted = useSoundboardStore((s) => s.toggleMuted);
  const fetchSounds = useSoundboardStore((s) => s.fetchSounds);
  const previewSound = useSoundboardStore((s) => s.previewSound);
  const stopPreview = useSoundboardStore((s) => s.stopPreview);
  const setUserCooldown = useSoundboardStore((s) => s.setUserCooldown);
  const deleteSound = useSoundboardStore((s) => s.deleteSound);

  const canUseSoundboard =
    hasPermission(channelPerms, Permissions.USE_SOUNDBOARD) && !serverMuted && isConnected;
  const canManageSoundboard = hasPermission(permissions, Permissions.MANAGE_SOUNDBOARD);

  // Fetch guild sounds on open
  useEffect(() => {
    if (isOpen) {
      void fetchSounds();
    }
  }, [isOpen, fetchSounds]);

  // Tick timer for smooth cooldown animations
  useEffect(() => {
    if (userCooldownUntil > now) {
      const interval = setInterval(() => setNow(Date.now()), 100);
      return () => clearInterval(interval);
    }
  }, [userCooldownUntil, now]);

  // Anchor popover directly above the soundboard trigger button
  useLayoutEffect(() => {
    if (!isOpen) return;

    const updateAnchor = () => {
      const width = Math.min(340, window.innerWidth - 24);
      if (window.innerWidth < 768) {
        setAnchorStyle({
          bottom: 16,
          left: Math.max(12, Math.round((window.innerWidth - width) / 2)),
          maxHeight: Math.max(240, Math.min(500, window.innerHeight - 32)),
        });
        return;
      }
      const trigger = document.querySelector<HTMLElement>('[data-soundboard-trigger="true"]');
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const bottom = Math.max(12, Math.round(window.innerHeight - rect.top + 10));
      const left = Math.max(
        10,
        Math.min(Math.round(rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 12),
      );
      const maxHeight = Math.max(240, Math.min(500, Math.floor(rect.top - 22)));
      setAnchorStyle({ bottom, left, maxHeight });
    };

    updateAnchor();
    window.addEventListener('resize', updateAnchor);
    return () => window.removeEventListener('resize', updateAnchor);
  }, [isOpen]);

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;

    const handleOutside = (e: MouseEvent) => {
      if (showUploadModal) return;
      const target = e.target as Element | null;
      if (rootRef.current?.contains(target)) return;
      if (target?.closest?.('[data-soundboard-trigger="true"]')) return;
      onClose();
    };

    const handleKey = (e: KeyboardEvent) => {
      if (showUploadModal) return;
      if (e.key === 'Escape') onClose();
    };

    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isOpen, showUploadModal, onClose]);

  const isOnCooldown = userCooldownUntil > now;
  const cooldownRemainingSec = isOnCooldown ? Math.max(0, (userCooldownUntil - now) / 1000) : 0;

  // Filtered sounds
  const query = search.trim().toLowerCase();
  const filteredSounds = useMemo(() => {
    if (!query) return sounds;
    return sounds.filter(
      (s) =>
        s.name.toLowerCase().includes(query) ||
        (s.uploader?.displayName ?? '').toLowerCase().includes(query),
    );
  }, [sounds, query]);

  if (!isOpen) return null;

  const handleTrigger = (sound: { id: string; durationSec: number }) => {
    if (!canUseSoundboard) return;
    if (isOnCooldown) return;

    setUserCooldown(3.0);
    voiceController.sendSoundboardPlay(channelId, sound.id);
  };

  return (
    <>
      <div
        ref={rootRef}
        style={
          anchorStyle
            ? {
                bottom: `${anchorStyle.bottom}px`,
                left: `${anchorStyle.left}px`,
                maxHeight: `${anchorStyle.maxHeight}px`,
              }
            : { bottom: '180px', left: '12px', maxHeight: '460px' }
        }
        className="modal-panel fixed z-50 w-[340px] max-w-[calc(100vw-24px)] rounded-2xl border border-indigo-500/35 bg-[#0f1420]/95 shadow-2xl backdrop-blur-xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Header */}
        <div className="shrink-0 p-3 border-b border-[#1f2738] bg-[#0f131c]">
          <div className="flex items-center justify-between pb-2.5">
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide">Voice Lounge Soundboard</h2>
              <p className="text-[11px] text-[#8b95a7]">Trigger community audio clips into room</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-gray-400 hover:text-white hover:bg-[#1a202e] transition-colors cursor-pointer text-base"
              title="Close Soundboard"
            >
              ✕
            </button>
          </div>

          {/* Personal Volume & Mute Controls */}
          <div className="rounded-xl border border-[#232a3b] bg-[#141824] p-2.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8b95a7] font-medium">Personal Soundboard Volume</span>
              <span className="font-mono text-white text-[11px]">
                {muted ? 'Muted' : `${Math.round(personalVolume * 100)}%`}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                value={muted ? 0 : Math.round(personalVolume * 100)}
                disabled={muted}
                onChange={(e) => setPersonalVolume(Number(e.target.value) / 100)}
                className="flex-1 accent-indigo-500 cursor-pointer disabled:opacity-30"
              />
              <button
                type="button"
                onClick={toggleMuted}
                className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  muted
                    ? 'border-rose-500/40 bg-rose-500/20 text-rose-300'
                    : 'border-[#232a3b] bg-[#1b2130] text-gray-300 hover:text-white hover:bg-[#232a3b]'
                }`}
              >
                {muted ? 'Muted' : 'Mute FX'}
              </button>
            </div>
          </div>

          {/* Search bar & Add sound button */}
          <div className="mt-2.5 flex items-center gap-2">
            <div className="relative flex-1">
              <input
                type="text"
                placeholder="Search sounds..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-xl border border-[#232a3b] bg-[#141824] px-3 py-1.5 text-xs text-white placeholder-gray-500 focus:border-indigo-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-2 text-xs text-gray-400 hover:text-white cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            {canManageSoundboard && (
              <button
                type="button"
                onClick={() => setShowUploadModal(true)}
                className="shrink-0 flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white shadow-md shadow-indigo-600/20 transition-colors cursor-pointer"
                title="Upload custom sound clip"
              >
                <span>Add Clip</span>
              </button>
            )}
          </div>

          {/* Persistent Channel/Host Status Warnings (if any) */}
          {serverMuted ? (
            <div className="mt-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2 text-center text-xs font-medium text-rose-300">
              You are server-muted by a Stage Host
            </div>
          ) : !isConnected ? (
            <div className="mt-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2 text-center text-xs font-medium text-amber-300">
              Connect to voice lounge to trigger sounds
            </div>
          ) : null}
        </div>

        {/* Scrollable Soundboard Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
          <div className="flex items-center justify-between pb-1">
            <span className="text-[11px] font-bold text-[#8b95a7] uppercase tracking-wider">
              Audio Clips ({filteredSounds.length})
            </span>
          </div>

          {filteredSounds.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#1f2738] bg-[#0d1017] p-8 text-center text-xs text-gray-500 space-y-2">
              <p>
                {query
                  ? 'No clips match your search query.'
                  : 'No soundboard clips uploaded yet.'}
              </p>
              {canManageSoundboard && (
                <button
                  type="button"
                  onClick={() => setShowUploadModal(true)}
                  className="rounded-xl bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500/40 px-3.5 py-1.5 text-xs font-semibold text-indigo-200 transition-colors cursor-pointer"
                >
                  Upload First Clip
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {filteredSounds.map((sound) => {
                const isPreviewing = previewingSoundId === sound.id;
                const isOwner = sound.uploaderId === self?.id;
                const canDelete = canManageSoundboard || isOwner;

                return (
                  <div
                    key={sound.id}
                    className="group relative flex flex-col justify-between rounded-xl border border-[#232a3b] bg-[#121620] hover:border-indigo-500/50 hover:bg-[#161c2a] p-2.5 transition-all shadow-sm overflow-hidden"
                  >
                    {/* Top Row: Sound Title & Delete */}
                    <div className="flex items-start justify-between gap-1">
                      <div className="min-w-0 flex-1">
                        <div
                          className="truncate text-xs font-semibold text-white"
                          title={sound.name}
                        >
                          {sound.name}
                        </div>
                        <div className="truncate text-[10px] text-gray-400">
                          by {sound.uploader?.displayName ?? 'Member'}
                        </div>
                      </div>

                      {canDelete && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void deleteSound(sound.id);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-0.5 text-gray-500 hover:text-rose-400 transition-opacity cursor-pointer text-xs shrink-0"
                          title="Delete Sound"
                        >
                          ✕
                        </button>
                      )}
                    </div>

                    {/* Bottom Trigger & Preview Row (Smaller Buttons, No Timer) */}
                    <div className="mt-2 flex items-center gap-1.5 pt-1 border-t border-[#1f2738]/40">
                      <button
                        type="button"
                        disabled={!canUseSoundboard || isOnCooldown}
                        onClick={() => handleTrigger(sound)}
                        className={`flex-1 rounded-lg py-0.5 px-2 text-[11px] font-medium transition-colors cursor-pointer text-center ${
                          !canUseSoundboard || isOnCooldown
                            ? 'bg-[#1a202d] text-gray-500 cursor-not-allowed'
                            : 'bg-indigo-600/80 hover:bg-indigo-500 text-white shadow-xs'
                        }`}
                        title={isOnCooldown ? 'Cooldown active' : 'Play to voice lounge'}
                      >
                        Play
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (isPreviewing) {
                            stopPreview();
                          } else {
                            previewSound({ id: sound.id, url: sound.url });
                          }
                        }}
                        className={`h-6 w-6 shrink-0 rounded-lg text-[10px] flex items-center justify-center border transition-colors cursor-pointer ${
                          isPreviewing
                            ? 'border-indigo-400 bg-indigo-500/30 text-indigo-200'
                            : 'border-[#232a3b] bg-[#181d2a] text-gray-300 hover:text-white hover:bg-[#202738]'
                        }`}
                        title="Preview privately (only you hear this)"
                      >
                        {isPreviewing ? '⏹️' : '👂'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Floating Spam Throttle Alert (Overlay - never shifts layout) */}
        {isOnCooldown && (
          <div className="pointer-events-none absolute bottom-4 left-4 right-4 z-30 flex items-center justify-between rounded-xl border border-indigo-500/50 bg-[#0f1320]/95 px-3.5 py-2 text-xs text-indigo-200 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-bottom-2 duration-150">
            <span className="flex items-center gap-2 font-medium">
              <span className="h-2 w-2 rounded-full bg-indigo-400 animate-pulse" />
              Spam Throttle Active
            </span>
            <span className="font-mono font-semibold">{cooldownRemainingSec.toFixed(1)}s</span>
          </div>
        )}
      </div>

      <UploadSoundModal
        isOpen={showUploadModal}
        onClose={() => setShowUploadModal(false)}
      />
    </>
  );
}
