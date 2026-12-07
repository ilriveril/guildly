'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type CustomPlaylistDTO,
  type VoiceMusicTrackDTO,
  hasPermission,
  Permissions,
} from '@guildly/shared';
import { useGuildStore } from '@/stores/guild-store';
import { useVoiceMusicStore } from '@/stores/voice-music-store';
import { api } from '@/lib/api';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';

function formatDuration(sec: number): string {
  if (isNaN(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatTotalDuration(sec: number): string {
  if (isNaN(sec) || sec <= 0) return '0m';
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

interface VoiceMusicPlaylistsViewProps {
  canControlMusic: boolean;
  controlDisabledReason?: string;
  onPlayPlaylist: (playlistId: string, shuffle: boolean) => void;
  onQueuePlaylist: (playlistId: string) => void;
  onTotalPlaylistsChange?: (count: number) => void;
}

/**
 * Tab view displaying user's personal playlists and guild shared playlists.
 */
export function VoiceMusicPlaylistsView({
  canControlMusic,
  controlDisabledReason,
  onPlayPlaylist,
  onQueuePlaylist,
  onTotalPlaylistsChange,
}: VoiceMusicPlaylistsViewProps) {
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const isGuildAdmin = hasPermission(permissions, Permissions.MANAGE_VOICE_MUSIC);

  const [playlists, setPlaylists] = useState<CustomPlaylistDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'mine' | 'guild'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  // New playlist creation form
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newIsShared, setNewIsShared] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  // Active playlist inspector
  const activePlaylistDetailId = useVoiceMusicStore((s) => s.activePlaylistDetailId);
  const setActivePlaylistDetailId = useVoiceMusicStore((s) => s.setActivePlaylistDetailId);

  const onTotalPlaylistsChangeRef = useRef(onTotalPlaylistsChange);
  useEffect(() => {
    onTotalPlaylistsChangeRef.current = onTotalPlaylistsChange;
  });

  const applyPlaylists = useCallback((list: CustomPlaylistDTO[]) => {
    setPlaylists(list);
    onTotalPlaylistsChangeRef.current?.(list.length);
  }, []);

  const loadPlaylists = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{ playlists: CustomPlaylistDTO[] }>('/api/voice/music/playlists');
      applyPlaylists(res.playlists ?? []);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [applyPlaylists]);

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ playlists: CustomPlaylistDTO[] }>('/api/voice/music/playlists')
      .then((res) => {
        if (!cancelled) applyPlaylists(res.playlists ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyPlaylists]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setCreateError('');
    try {
      const res = await api.post<{ playlist: CustomPlaylistDTO }>('/api/voice/music/playlists', {
        name: newName.trim(),
        description: newDesc.trim() || undefined,
        isGuildShared: newIsShared,
      });
      setPlaylists((prev) => {
        const next = [res.playlist, ...prev];
        onTotalPlaylistsChange?.(next.length);
        return next;
      });
      setNewName('');
      setNewDesc('');
      setNewIsShared(false);
      setIsCreateOpen(false);
    } catch (err: unknown) {
      setCreateError(err instanceof Error && err.message ? err.message : 'Failed to create playlist');
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this playlist?')) return;
    try {
      await api.del(`/api/voice/music/playlists/${id}`);
      setPlaylists((prev) => {
        const next = prev.filter((p) => p.id !== id);
        onTotalPlaylistsChange?.(next.length);
        return next;
      });
      if (activePlaylistDetailId === id) {
        setActivePlaylistDetailId(null);
      }
    } catch {
      // ignore
    }
  };

  const filteredPlaylists = playlists.filter((p) => {
    if (filter === 'mine' && p.userId !== self?.id) return false;
    if (filter === 'guild' && !p.isGuildShared) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = p.name.toLowerCase().includes(q);
      const matchDesc = p.description?.toLowerCase().includes(q);
      const matchCreator = p.creatorName?.toLowerCase().includes(q);
      if (!matchName && !matchDesc && !matchCreator) return false;
    }
    return true;
  });

  return (
    <div className="flex-1 min-h-0 flex flex-col space-y-3">
      {/* Search & Actions Bar */}
      <div className="flex flex-col gap-2 shrink-0">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap bg-[#161a24] p-1 rounded-xl border border-[#232a3b]">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                filter === 'all'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-[#8b95a7] hover:text-white'
              }`}
            >
              All ({playlists.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('mine')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                filter === 'mine'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-[#8b95a7] hover:text-white'
              }`}
            >
              My Playlists ({playlists.filter((p) => p.userId === self?.id).length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('guild')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                filter === 'guild'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-[#8b95a7] hover:text-white'
              }`}
            >
              Guild Shared ({playlists.filter((p) => p.isGuildShared).length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsCreateOpen(true)}
            className="flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 text-xs font-semibold shrink-0 whitespace-nowrap shadow-md transition-colors cursor-pointer"
          >
            <span>➕</span>
            <span>New Playlist</span>
          </button>
        </div>

        <div className="relative w-full">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-[#6e778c]">
            🔍
          </span>
          <input
            type="text"
            placeholder="Search playlists..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-xl border border-[#232a3b] bg-[#161a24] pl-8 pr-7 py-1.5 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              title="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#6e778c] hover:text-white cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Creation Modal / Inline Drawer */}
      {isCreateOpen && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-indigo-500/40 bg-indigo-950/20 p-4 space-y-3 shrink-0"
        >
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-white flex items-center gap-1.5">
              <span>📁</span>
              <span>Create Custom Playlist</span>
            </h4>
            <button
              type="button"
              onClick={() => setIsCreateOpen(false)}
              className="text-[#8b95a7] hover:text-white text-xs"
            >
              ✕
            </button>
          </div>
          {createError && <p className="text-xs text-rose-400">{createError}</p>}
          <div className="space-y-2">
            <input
              type="text"
              placeholder="Playlist Name (e.g. Chill Beats, Boss Fight, Gaming Session)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
              className="w-full rounded-lg border border-[#232a3b] bg-[#11141c] px-3 py-1.5 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
            />
            <input
              type="text"
              placeholder="Description (optional)"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className="w-full rounded-lg border border-[#232a3b] bg-[#11141c] px-3 py-1.5 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
            />
            <label className="flex items-center gap-2 text-xs text-[#c2c9d6] cursor-pointer">
              <input
                type="checkbox"
                checked={newIsShared}
                onChange={(e) => setNewIsShared(e.target.checked)}
                className="rounded border-[#232a3b] text-indigo-600 accent-indigo-500"
              />
              <span>Share to Guild (all server members can view and play this playlist)</span>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setIsCreateOpen(false)}
              className="px-3 py-1 rounded-lg border border-[#232a3b] bg-[#161a24] text-xs text-[#8b95a7] hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="px-4 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white shadow-sm cursor-pointer"
            >
              {creating ? 'Creating...' : 'Create Playlist'}
            </button>
          </div>
        </form>
      )}

      {/* Playlist List */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center text-xs text-[#8b95a7] animate-pulse">
          Loading playlists...
        </div>
      ) : filteredPlaylists.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center space-y-2 rounded-xl border border-dashed border-[#232a3b] p-6">
          <p className="text-sm font-medium text-[#8b95a7]">No playlists found</p>
          <p className="text-xs text-[#6e778c]">
            {searchQuery
              ? 'Try adjusting your search query'
              : 'Create your first playlist or save your current room queue as a playlist!'}
          </p>
          {!isCreateOpen && (
            <button
              type="button"
              onClick={() => setIsCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600/30 border border-indigo-500/40 hover:bg-indigo-600/50 px-3 py-1 text-xs text-indigo-200 mt-2 cursor-pointer transition-colors"
            >
              <span>➕</span>
              <span>Create a Playlist</span>
            </button>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
          {filteredPlaylists.map((pl) => {
            const isOwner = pl.userId === self?.id;
            const canEdit = isOwner || (pl.isGuildShared && isGuildAdmin);

            return (
              <div
                key={pl.id}
                role="button"
                tabIndex={0}
                onClick={() => setActivePlaylistDetailId(pl.id)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActivePlaylistDetailId(pl.id);
                  }
                }}
                className="group rounded-xl border border-[#1f2433] bg-[#0c0e14] hover:border-indigo-500/40 hover:bg-[#111520] p-3 transition-all shadow-md flex items-start gap-3 overflow-hidden cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60"
              >
                {/* Left: Icon */}
                <div className="h-10 w-10 rounded-xl bg-indigo-950/30 border border-indigo-500/30 flex items-center justify-center shrink-0 text-base shadow-sm mt-0.5">
                  📂
                </div>

                {/* Right: Content Column */}
                <div className="min-w-0 flex-1 space-y-2">
                  {/* Top Info Block */}
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <h4
                        className="text-xs font-bold text-white truncate group-hover:text-indigo-300 transition-colors"
                        title={pl.name}
                      >
                        {pl.name}
                      </h4>
                      {pl.isGuildShared ? (
                        <span className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.2 text-[9px] font-medium text-indigo-300">
                          🌐 Guild
                        </span>
                      ) : (
                        <span className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded bg-[#161a24] border border-[#232a3b] px-1.5 py-0.2 text-[9px] font-medium text-[#8b95a7]">
                          🔒 Private
                        </span>
                      )}
                    </div>
                    {pl.description && (
                      <p className="text-[11px] text-[#8b95a7] truncate">
                        {pl.description}
                      </p>
                    )}
                  </div>

                  {/* Bottom Metadata & Actions Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[10px] text-[#6e778c] flex-wrap">
                      <span className="whitespace-nowrap">
                        {pl.trackCount} {pl.trackCount === 1 ? 'track' : 'tracks'}
                      </span>
                      <span>·</span>
                      <span className="whitespace-nowrap">
                        {formatTotalDuration(pl.totalDurationSec)}
                      </span>
                      {pl.creatorName && (
                        <>
                          <span>·</span>
                          <span className="truncate">by {pl.creatorName}</span>
                        </>
                      )}
                    </div>

                    <div
                      className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end ml-auto"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={!canControlMusic || pl.trackCount === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlayPlaylist(pl.id, false);
                        }}
                        title={
                          !canControlMusic
                            ? (controlDisabledReason ?? 'Requires Play & Manage Voice Music permission')
                            : pl.trackCount === 0
                              ? 'Playlist is empty'
                              : 'Play now (replaces queue)'
                        }
                        className="flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:hover:bg-indigo-600 disabled:cursor-not-allowed px-2.5 py-1 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <span>▶</span>
                        <span>Play</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canControlMusic || pl.trackCount === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlayPlaylist(pl.id, true);
                        }}
                        title={
                          canControlMusic
                            ? 'Shuffle & Play'
                            : (controlDisabledReason ?? 'Requires Play & Manage Voice Music permission')
                        }
                        className="flex items-center gap-1 rounded-lg border border-indigo-500/30 bg-indigo-500/15 hover:bg-indigo-500/25 disabled:opacity-40 disabled:cursor-not-allowed px-2 py-1 text-xs text-indigo-200 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <span>🔀</span>
                        <span className="hidden sm:inline">Shuffle</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canControlMusic || pl.trackCount === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          onQueuePlaylist(pl.id);
                        }}
                        title={
                          canControlMusic
                            ? 'Add all to queue'
                            : (controlDisabledReason ?? 'Requires Play & Manage Voice Music permission')
                        }
                        className="flex items-center gap-1 rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:opacity-40 disabled:cursor-not-allowed px-2 py-1 text-xs text-[#c2c9d6] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <span>➕</span>
                        <span className="hidden sm:inline">Queue</span>
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDelete(pl.id);
                          }}
                          title="Delete Playlist"
                          className="rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2 py-1 text-xs text-rose-300 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          🗑️
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Track Inspector & Editor Modal */}
      {activePlaylistDetailId && (
        <VoiceMusicPlaylistEditorModal
          playlistId={activePlaylistDetailId}
          onClose={() => {
            setActivePlaylistDetailId(null);
            void loadPlaylists();
          }}
        />
      )}
    </div>
  );
}

interface VoiceMusicPlaylistEditorModalProps {
  playlistId: string;
  onClose: () => void;
}

/**
 * Detailed Inspector & Editor for a Playlist:
 * - Up/Down buttons + HTML5 Drag-and-Drop track reordering
 * - Quick track removal
 * - Inline metadata editing (name, description, share to guild)
 * - Direct YouTube URL / playlist track adder
 * - Staged edits persisted on Save and discarded on Cancel
 */
export function VoiceMusicPlaylistEditorModal({
  playlistId,
  onClose,
}: VoiceMusicPlaylistEditorModalProps) {
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const isGuildAdmin = hasPermission(permissions, Permissions.MANAGE_VOICE_MUSIC);

  const [playlist, setPlaylist] = useState<CustomPlaylistDTO | null>(null);
  const [tracks, setTracks] = useState<VoiceMusicTrackDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  // Inline metadata form
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editShared, setEditShared] = useState(false);

  // Add track by URL
  const [addUrl, setAddUrl] = useState('');
  const [addingTrack, setAddingTrack] = useState(false);
  const [addError, setAddError] = useState('');

  // Drag and Drop state
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  const isOwner = playlist?.userId === self?.id;
  const canEdit = Boolean(playlist && (isOwner || (playlist.isGuildShared && isGuildAdmin)));

  const applyDetails = useCallback(
    (res: { playlist: CustomPlaylistDTO; tracks: VoiceMusicTrackDTO[] }) => {
      setPlaylist(res.playlist);
      setTracks(res.tracks ?? res.playlist.tracks ?? []);
      setEditName(res.playlist.name);
      setEditDesc(res.playlist.description ?? '');
      setEditShared(res.playlist.isGuildShared);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ playlist: CustomPlaylistDTO; tracks: VoiceMusicTrackDTO[] }>(
        `/api/voice/music/playlists/${playlistId}`,
      )
      .then((res) => {
        if (!cancelled) applyDetails(res);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyDetails, playlistId]);

  const handleSave = async () => {
    if (!canEdit || !editName.trim() || saving) return;
    setSaving(true);
    setSaveError('');
    try {
      await api.patch(`/api/voice/music/playlists/${playlistId}`, {
        name: editName.trim(),
        description: editDesc.trim() || null,
        isGuildShared: editShared,
        tracks,
      });
      onClose();
    } catch (err: unknown) {
      setSaveError(err instanceof Error && err.message ? err.message : 'Failed to save playlist changes');
    } finally {
      setSaving(false);
    }
  };

  const handleAddTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !addUrl.trim()) return;
    const trimmed = addUrl.trim().toLowerCase();
    const isDup = tracks.some(
      (t) =>
        (t.sourceUrl && t.sourceUrl.toLowerCase() === trimmed) ||
        (t.id && trimmed.includes(t.id.replace('yt-', '').toLowerCase())),
    );
    if (isDup) {
      setAddError('This song is already in this playlist');
      return;
    }
    setAddingTrack(true);
    setAddError('');
    try {
      const res = await api.post<{ tracks: VoiceMusicTrackDTO[] }>(
        `/api/voice/music/playlists/${playlistId}/resolve-url`,
        { url: addUrl.trim() },
      );
      const resolvedTracks = res.tracks ?? [];
      const existingIds = new Set(tracks.map((t) => t.id).filter(Boolean));
      const existingFilenames = new Set(
        tracks.map((t) => t.filename?.toLowerCase()).filter(Boolean),
      );
      const existingUrls = new Set(
        tracks.map((t) => t.sourceUrl?.trim().toLowerCase()).filter(Boolean),
      );

      const newTracks = resolvedTracks.filter((t) => {
        if (t.id && existingIds.has(t.id)) return false;
        if (t.filename && existingFilenames.has(t.filename.toLowerCase())) return false;
        if (t.sourceUrl && existingUrls.has(t.sourceUrl.trim().toLowerCase())) return false;
        if (t.id) existingIds.add(t.id);
        if (t.filename) existingFilenames.add(t.filename.toLowerCase());
        if (t.sourceUrl) existingUrls.add(t.sourceUrl.trim().toLowerCase());
        return true;
      });

      if (newTracks.length === 0) {
        setAddError(
          resolvedTracks.length > 1
            ? 'All songs from this playlist are already in this playlist'
            : 'This song is already in this playlist',
        );
        return;
      }

      setTracks((prev) => [...prev, ...newTracks]);
      setAddUrl('');
    } catch (err: unknown) {
      setAddError(err instanceof Error && err.message ? err.message : 'Failed to add track from URL');
    } finally {
      setAddingTrack(false);
    }
  };

  const handleRemoveTrack = (indexToRemove: number) => {
    if (!canEdit) return;
    setTracks((prev) => prev.filter((_, idx) => idx !== indexToRemove));
  };

  // Move track up or down
  const handleMove = (fromIndex: number, toIndex: number) => {
    if (!canEdit || toIndex < 0 || toIndex >= tracks.length || fromIndex === toIndex) return;
    setTracks((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return prev;
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  // HTML5 Drag-and-Drop handlers
  const handleDragStart = (idx: number) => {
    if (!canEdit) return;
    setDraggedIndex(idx);
  };

  const handleDragOver = (e: React.DragEvent, idx: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === idx) return;
  };

  const handleDrop = (e: React.DragEvent, targetIdx: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === targetIdx) {
      setDraggedIndex(null);
      return;
    }
    handleMove(draggedIndex, targetIdx);
    setDraggedIndex(null);
  };

  return (
    <ModalBackdrop
      className="fixed inset-0 z-60 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-2xl h-[640px] max-h-[85vh] rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 shadow-2xl flex flex-col space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#232a3b]">
          <div className="min-w-0 flex-1">
            {canEdit && !loading ? (
              <div className="space-y-2">
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Playlist Name"
                  aria-label="Playlist Name"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#161a24] px-3 py-1.5 text-sm font-bold text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
                  required
                />
                <input
                  type="text"
                  placeholder="Description (optional)"
                  aria-label="Playlist Description"
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  className="w-full rounded-lg border border-[#232a3b] bg-[#161a24] px-3 py-1 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
                />
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#6e778c] pt-0.5">
                  <label className="flex items-center gap-1.5 text-xs text-[#c2c9d6] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editShared}
                      onChange={(e) => setEditShared(e.target.checked)}
                      className="rounded border-[#232a3b] text-indigo-600 accent-indigo-500"
                    />
                    <span>Share to Guild</span>
                  </label>
                  <span>·</span>
                  <span>
                    {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
                  </span>
                  <span>·</span>
                  <span>{formatTotalDuration(tracks.reduce((s, t) => s + t.durationSec, 0))}</span>
                  {playlist?.creatorName && (
                    <>
                      <span>·</span>
                      <span>created by {playlist.creatorName}</span>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-white truncate">
                    {playlist?.name || 'Playlist Tracks'}
                  </h3>
                  {playlist?.isGuildShared ? (
                    <span className="rounded bg-indigo-500/20 text-indigo-300 text-[10px] px-1.5 py-0.5 font-medium border border-indigo-500/30">
                      Guild Shared
                    </span>
                  ) : (
                    <span className="rounded bg-[#161a24] text-[#8b95a7] text-[10px] px-1.5 py-0.5 border border-[#232a3b]">
                      Private
                    </span>
                  )}
                </div>
                {playlist?.description && (
                  <p className="text-xs text-[#8b95a7] line-clamp-2">{playlist.description}</p>
                )}
                <div className="flex items-center gap-2 text-[11px] text-[#6e778c] pt-0.5">
                  <span>
                    {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
                  </span>
                  <span>·</span>
                  <span>{formatTotalDuration(tracks.reduce((s, t) => s + t.durationSec, 0))}</span>
                  {playlist?.creatorName && (
                    <>
                      <span>·</span>
                      <span>created by {playlist.creatorName}</span>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canEdit && !loading && (
              <>
                <button
                  type="button"
                  disabled={saving || !editName.trim()}
                  onClick={() => void handleSave()}
                  title="Save changes and close"
                  className="flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  <span>{saving ? 'Saving...' : 'Save'}</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={onClose}
                  title="Discard changes and close"
                  className="flex items-center gap-1 rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:opacity-40 px-2.5 py-1.5 text-xs text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
                >
                  <span>Cancel</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="text-[#8b95a7] hover:text-white text-base font-bold ml-1 cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        {saveError && <p className="text-xs text-rose-400">{saveError}</p>}

        {/* Add Track via URL (if user can edit) */}
        {canEdit && (
          <form onSubmit={handleAddTrack} className="space-y-1">
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Paste YouTube song or playlist URL to add..."
                value={addUrl}
                onChange={(e) => setAddUrl(e.target.value)}
                disabled={addingTrack}
                className="flex-1 rounded-xl border border-[#232a3b] bg-[#161a24] px-3 py-1.5 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
              />
              <button
                type="submit"
                disabled={addingTrack || !addUrl.trim()}
                className="rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-3 py-1.5 text-xs font-semibold shrink-0 cursor-pointer"
              >
                {addingTrack ? 'Adding...' : '➕ Add URL'}
              </button>
            </div>
            {addError && <p className="text-xs text-rose-400">{addError}</p>}
          </form>
        )}

        {/* Track List */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1">
          {loading ? (
            <div className="py-12 text-center text-xs text-[#8b95a7] animate-pulse">
              Loading tracks...
            </div>
          ) : tracks.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#6e778c] border border-dashed border-[#232a3b] rounded-xl p-6">
              This playlist has no songs yet.
              {canEdit && <p className="mt-1">Add tracks by URL above or click &quot;+ Playlist&quot; on any song in the library!</p>}
            </div>
          ) : (
            tracks.map((track, idx) => {
              const isYt = track.sourceType === 'youtube' || track.id.startsWith('yt-');
              const isFirst = idx === 0;
              const isLast = idx === tracks.length - 1;

              return (
                <div
                  key={`${track.id}-${idx}`}
                  draggable={canEdit}
                  onDragStart={() => handleDragStart(idx)}
                  onDragOver={(e) => handleDragOver(e, idx)}
                  onDrop={(e) => handleDrop(e, idx)}
                  onDragEnd={() => setDraggedIndex(null)}
                  className={`group flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition-all select-none ${
                    draggedIndex === idx
                      ? 'border-indigo-500 bg-indigo-950/40 opacity-50'
                      : 'border-[#1f2433] bg-[#0c0e14] hover:bg-[#161a24] hover:border-[#2a3348]'
                  }`}
                >
                  {/* Left: Drag Handle & Position & Artwork */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {canEdit ? (
                      <span
                        className="text-xs text-[#6e778c] group-hover:text-white cursor-grab active:cursor-grabbing font-mono shrink-0 select-none"
                        title="Drag to reorder"
                      >
                        ⠿
                      </span>
                    ) : (
                      <span className="text-xs text-[#6e778c] font-mono w-4 text-center shrink-0">
                        {idx + 1}
                      </span>
                    )}

                    {/* Artwork / Icon */}
                    <div
                      className={`relative h-8 w-8 rounded-lg overflow-hidden border shrink-0 flex items-center justify-center ${
                        isYt
                          ? 'border-red-500/30 bg-red-950/20'
                          : 'border-indigo-500/30 bg-indigo-950/20'
                      }`}
                    >
                      {track.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={track.thumbnailUrl}
                          alt={track.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="text-sm">{isYt ? '▶' : '🎵'}</span>
                      )}
                    </div>

                    {/* Title & Artist */}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-white truncate">{track.title}</p>
                      <div className="flex items-center gap-1.5 text-[10px] text-[#6e778c] truncate">
                        <span>{track.artist}</span>
                        {isYt && (
                          <span className="rounded bg-red-500/20 px-1 text-[9px] text-red-300 font-medium">
                            YT
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Duration & Reorder Buttons & Delete */}
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs text-[#6e778c] font-mono">
                      {formatDuration(track.durationSec)}
                    </span>

                    {canEdit && (
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={isFirst}
                          onClick={() => handleMove(idx, idx - 1)}
                          title="Move up"
                          className="h-6 w-6 rounded flex items-center justify-center text-[10px] text-[#8b95a7] hover:text-white hover:bg-[#232a3b] disabled:opacity-20 cursor-pointer"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          disabled={isLast}
                          onClick={() => handleMove(idx, idx + 1)}
                          title="Move down"
                          className="h-6 w-6 rounded flex items-center justify-center text-[10px] text-[#8b95a7] hover:text-white hover:bg-[#232a3b] disabled:opacity-20 cursor-pointer"
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveTrack(idx)}
                          title="Remove from playlist"
                          className="h-6 w-6 rounded flex items-center justify-center text-xs text-rose-400 hover:bg-rose-500/20 transition-colors cursor-pointer ml-1"
                        >
                          ✕
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer info */}
        <div className="flex items-center justify-between text-xs text-[#6e778c] pt-2 border-t border-[#232a3b]">
          <span>
            {canEdit
              ? '💡 Drag handles or use ▲/▼ arrows to reorder songs'
              : playlist?.isGuildShared
                ? 'Read-only shared playlist'
                : 'Read-only personal playlist'}
          </span>
        </div>
      </div>
    </ModalBackdrop>
  );
}

/**
 * Lightweight modal when clicking "+ Add to Playlist" on a track row.
 */
export function VoiceMusicAddToPlaylistModal() {
  const targetTrack = useVoiceMusicStore((s) => s.addToPlaylistTargetTrack);
  const setTargetTrack = useVoiceMusicStore((s) => s.setAddToPlaylistTargetTrack);

  if (!targetTrack) return null;

  return (
    <VoiceMusicAddToPlaylistModalContent
      key={targetTrack.id}
      targetTrack={targetTrack}
      onClose={() => setTargetTrack(null)}
    />
  );
}

function VoiceMusicAddToPlaylistModalContent({
  targetTrack,
  onClose,
}: {
  targetTrack: VoiceMusicTrackDTO;
  onClose: () => void;
}) {
  const [playlists, setPlaylists] = useState<CustomPlaylistDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [addingToId, setAddingToId] = useState<string | null>(null);
  const [successId, setSuccessId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);

  // Quick create new playlist
  const [newPlName, setNewPlName] = useState('');
  const [creating, setCreating] = useState(false);

  const handleClose = () => {
    onClose();
  };

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ playlists: CustomPlaylistDTO[] }>('/api/voice/music/playlists?scope=mine')
      .then((res) => {
        if (!cancelled) setPlaylists(res.playlists ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [targetTrack]);

  const handleAddToPlaylist = async (playlistId: string) => {
    setAddingToId(playlistId);
    setAddError(null);
    try {
      await api.post(`/api/voice/music/playlists/${playlistId}/tracks`, {
        track: targetTrack,
      });
      setSuccessId(playlistId);
      setPlaylists((prev) =>
        prev.map((p) =>
          p.id === playlistId
            ? {
                ...p,
                trackCount: p.trackCount + 1,
                tracks: [...(p.tracks ?? []), targetTrack],
              }
            : p,
        ),
      );
      setTimeout(() => {
        handleClose();
      }, 700);
    } catch (err: unknown) {
      setAddError(err instanceof Error && err.message ? err.message : 'Failed to add track to playlist');
    } finally {
      setAddingToId(null);
    }
  };

  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlName.trim()) return;
    setCreating(true);
    setAddError(null);
    try {
      const res = await api.post<{ playlist: CustomPlaylistDTO }>('/api/voice/music/playlists', {
        name: newPlName.trim(),
        tracks: [targetTrack],
      });
      setSuccessId(res.playlist.id);
      setPlaylists((prev) => [res.playlist, ...prev]);
      setTimeout(() => {
        handleClose();
      }, 700);
    } catch (err: unknown) {
      setAddError(err instanceof Error && err.message ? err.message : 'Failed to create playlist');
    } finally {
      setCreating(false);
    }
  };

  return (
    <ModalBackdrop
      className="fixed inset-0 z-70 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
      onClose={handleClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-2 border-b border-[#232a3b]">
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-bold text-white">Add to Playlist</h4>
            <p className="text-xs text-[#8b95a7] truncate mt-0.5 font-medium">
              &quot;{targetTrack.title}&quot;
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-[#8b95a7] hover:text-white text-sm"
          >
            ✕
          </button>
        </div>

        {addError && <p className="text-xs text-rose-400 font-medium">{addError}</p>}

        {/* Existing Playlists */}
        <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
          {loading ? (
            <p className="text-xs text-[#8b95a7] text-center py-4">Loading your playlists...</p>
          ) : playlists.length === 0 ? (
            <p className="text-xs text-[#6e778c] text-center py-4">
              You haven&apos;t created any playlists yet. Create one below!
            </p>
          ) : (
            playlists.map((pl) => {
              const isAlreadyInPlaylist = pl.tracks?.some((t) => {
                if (t.id && targetTrack.id && t.id === targetTrack.id) return true;
                if (
                  targetTrack.filename &&
                  t.filename &&
                  t.filename.toLowerCase() === targetTrack.filename.toLowerCase()
                ) {
                  return true;
                }
                if (
                  targetTrack.sourceUrl &&
                  t.sourceUrl &&
                  t.sourceUrl.trim().toLowerCase() === targetTrack.sourceUrl.trim().toLowerCase()
                ) {
                  return true;
                }
                return false;
              });

              return (
                <div
                  key={pl.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#1f2433] bg-[#0c0e14] px-3 py-2 hover:bg-[#161a24] transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-white truncate">{pl.name}</p>
                    <p className="text-[10px] text-[#6e778c]">
                      {pl.trackCount} {pl.trackCount === 1 ? 'track' : 'tracks'}
                    </p>
                  </div>
                  {isAlreadyInPlaylist ? (
                    <span
                      className="rounded-lg border border-[#232a3b] bg-[#161a24] px-2.5 py-1 text-xs font-medium text-[#8b95a7] cursor-default select-none shrink-0"
                      title="This song is already in this playlist"
                    >
                      ✔ In Playlist
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={addingToId === pl.id || successId === pl.id}
                      onClick={() => handleAddToPlaylist(pl.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                        successId === pl.id
                          ? 'bg-emerald-600 text-white'
                          : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                      }`}
                    >
                      {successId === pl.id ? '✔ Added!' : addingToId === pl.id ? 'Adding...' : '➕ Add'}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Quick create and add */}
        <form onSubmit={handleCreateAndAdd} className="pt-2 border-t border-[#232a3b] space-y-2">
          <label className="text-xs font-semibold text-[#8b95a7]">
            Or create new playlist with this track:
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder="New Playlist Name..."
              value={newPlName}
              onChange={(e) => setNewPlName(e.target.value)}
              className="flex-1 rounded-xl border border-[#232a3b] bg-[#161a24] px-3 py-1.5 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={creating || !newPlName.trim()}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-3 py-1.5 text-xs font-semibold shrink-0 cursor-pointer"
            >
              {creating ? 'Creating...' : 'Create & Add'}
            </button>
          </div>
        </form>
      </div>
    </ModalBackdrop>
  );
}

/**
 * Modal to save current channel queue as a brand new custom playlist.
 */
export function VoiceMusicSaveQueueModal({
  queue,
  currentTrack,
}: {
  queue: VoiceMusicTrackDTO[];
  currentTrack: VoiceMusicTrackDTO | null;
}) {
  const isOpen = useVoiceMusicStore((s) => s.saveQueueModalOpen);
  const setIsOpen = useVoiceMusicStore((s) => s.setSaveQueueModalOpen);

  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [includeCurrent, setIncludeCurrent] = useState(true);
  const [isShared, setIsShared] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  if (!isOpen) return null;

  const rawTracksToSave: VoiceMusicTrackDTO[] = [];
  if (includeCurrent && currentTrack) rawTracksToSave.push(currentTrack);
  rawTracksToSave.push(...queue);

  const seenKeys = new Set<string>();
  const tracksToSave: VoiceMusicTrackDTO[] = [];
  for (const t of rawTracksToSave) {
    const key = t.id || t.filename || t.sourceUrl;
    if (key && !seenKeys.has(key)) {
      seenKeys.add(key);
      tracksToSave.push(t);
    }
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError('');
    try {
      await api.post('/api/voice/music/playlists', {
        name: name.trim(),
        description: desc.trim() || undefined,
        isGuildShared: isShared,
        tracks: tracksToSave,
      });
      setSuccess(true);
      setTimeout(() => {
        setIsOpen(false);
        setSuccess(false);
        setName('');
        setDesc('');
      }, 800);
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : 'Failed to save queue as playlist');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalBackdrop
      className="fixed inset-0 z-70 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
      onClose={() => setIsOpen(false)}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-2 border-b border-[#232a3b]">
          <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
            <span>📜</span>
            <span>Save Queue as Playlist</span>
          </h4>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="text-[#8b95a7] hover:text-white text-sm"
          >
            ✕
          </button>
        </div>

        {error && <p className="text-xs text-rose-400">{error}</p>}
        {success && <p className="text-xs text-emerald-400">✔ Playlist saved successfully!</p>}

        <form onSubmit={handleSave} className="space-y-3">
          <div className="space-y-1.5">
            <input
              type="text"
              placeholder="Playlist Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="w-full rounded-xl border border-[#232a3b] bg-[#161a24] px-3 py-2 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
            />
            <input
              type="text"
              placeholder="Description (optional)"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              className="w-full rounded-xl border border-[#232a3b] bg-[#161a24] px-3 py-2 text-xs text-white placeholder-[#6e778c] outline-hidden focus:border-indigo-500"
            />
          </div>

          <div className="space-y-1.5 pt-1">
            {currentTrack && (
              <label className="flex items-center gap-2 text-xs text-[#c2c9d6] cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeCurrent}
                  onChange={(e) => setIncludeCurrent(e.target.checked)}
                  className="rounded border-[#232a3b] text-indigo-600 accent-indigo-500"
                />
                <span>Include currently playing song ({currentTrack.title})</span>
              </label>
            )}

            <label className="flex items-center gap-2 text-xs text-[#c2c9d6] cursor-pointer">
              <input
                type="checkbox"
                checked={isShared}
                onChange={(e) => setIsShared(e.target.checked)}
                className="rounded border-[#232a3b] text-indigo-600 accent-indigo-500"
              />
              <span>Share to Guild (all members can play it)</span>
            </label>
          </div>

          <p className="text-xs text-[#8b95a7]">
            Saving <span className="text-white font-semibold">{tracksToSave.length} tracks</span> to this new playlist.
          </p>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#232a3b]">
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="px-3 py-1.5 rounded-xl border border-[#232a3b] bg-[#161a24] text-xs text-[#8b95a7] hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim() || tracksToSave.length === 0}
              className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white shadow-md cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save Playlist'}
            </button>
          </div>
        </form>
      </div>
    </ModalBackdrop>
  );
}
