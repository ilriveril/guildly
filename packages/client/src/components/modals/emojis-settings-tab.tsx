'use client';

import { useMemo, useRef, useState } from 'react';
import {
  CUSTOM_EMOJI_ALLOWED_MIME_TYPES,
  CUSTOM_EMOJI_NAME_REGEX,
  DEFAULT_GUILD_LIMITS,
  sanitizeCustomEmojiName,
  type CustomEmojiDTO,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { prepareEmojiImageForUpload } from '@/lib/files';
import { useGuildStore } from '@/stores/guild-store';

interface StagedEmojiFile {
  localId: string;
  file: File;
  previewUrl: string;
  name: string;
  error: string | null;
  uploading: boolean;
}

const ACCEPTED_MIME_SET = new Set<string>(CUSTOM_EMOJI_ALLOWED_MIME_TYPES);

function formatKb(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function EmojisSettingsTab() {
  const guild = useGuildStore((s) => s.guild);
  const emojis = useGuildStore((s) => s.emojis);
  const limits = guild?.limits ?? DEFAULT_GUILD_LIMITS;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [staged, setStaged] = useState<StagedEmojiFile[]>([]);
  const [bulkUploading, setBulkUploading] = useState(false);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Inline rename state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  // Inline delete confirm state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);

  const filteredEmojis = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return emojis;
    return emojis.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        (e.uploader?.displayName.toLowerCase().includes(q) ?? false),
    );
  }, [emojis, search]);

  const remainingSlots = Math.max(0, limits.maxCustomEmojis - emojis.length);

  function addFiles(fileList: FileList | File[]) {
    setError(null);
    setNotice(null);
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const existingNames = new Set([
      ...emojis.map((e) => e.name.toLowerCase()),
      ...staged.map((s) => s.name.toLowerCase()),
    ]);

    const nextItems: StagedEmojiFile[] = [];
    for (const file of files) {
      if (!ACCEPTED_MIME_SET.has(file.type)) {
        setError(`Unsupported file type for "${file.name}". Use PNG, WebP, JPEG, or GIF.`);
        continue;
      }
      let base = sanitizeCustomEmojiName(file.name);
      let candidate = base;
      let suffix = 2;
      while (existingNames.has(candidate)) {
        const tail = `_${suffix}`;
        candidate = `${base.slice(0, 32 - tail.length)}${tail}`;
        suffix += 1;
      }
      existingNames.add(candidate);

      nextItems.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        name: candidate,
        error: null,
        uploading: false,
      });
    }

    if (nextItems.length > 0) {
      setStaged((prev) => [...prev, ...nextItems]);
    }
  }

  function removeStaged(localId: string) {
    setStaged((prev) => {
      const target = prev.find((item) => item.localId === localId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.localId !== localId);
    });
  }

  function clearAllStaged() {
    for (const item of staged) URL.revokeObjectURL(item.previewUrl);
    setStaged([]);
  }

  async function uploadStagedItem(item: StagedEmojiFile): Promise<boolean> {
    const cleanName = item.name.trim().toLowerCase();
    if (!CUSTOM_EMOJI_NAME_REGEX.test(cleanName)) {
      setStaged((prev) =>
        prev.map((s) =>
          s.localId === item.localId
            ? { ...s, error: 'Use 2–32 lowercase letters, numbers, or underscores.' }
            : s,
        ),
      );
      return false;
    }

    setStaged((prev) =>
      prev.map((s) =>
        s.localId === item.localId ? { ...s, uploading: true, error: null } : s,
      ),
    );

    try {
      const prepared = await prepareEmojiImageForUpload(item.file, 128);
      const maxBytes = limits.maxCustomEmojiKb * 1024;
      if (prepared.sizeBytes > maxBytes) {
        setStaged((prev) =>
          prev.map((s) =>
            s.localId === item.localId
              ? {
                  ...s,
                  uploading: false,
                  error: `File is ${formatKb(prepared.sizeBytes)} (limit ${limits.maxCustomEmojiKb} KB).`,
                }
              : s,
          ),
        );
        return false;
      }

      await api.post<{ emoji: CustomEmojiDTO }>('/api/guild/emojis', {
        name: cleanName,
        mimeType: prepared.mimeType,
        dataBase64: prepared.dataBase64,
      });

      URL.revokeObjectURL(item.previewUrl);
      setStaged((prev) => prev.filter((s) => s.localId !== item.localId));
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Upload failed';
      setStaged((prev) =>
        prev.map((s) =>
          s.localId === item.localId ? { ...s, uploading: false, error: msg } : s,
        ),
      );
      return false;
    }
  }

  async function handleUploadAll() {
    if (staged.length === 0 || bulkUploading) return;
    setBulkUploading(true);
    setError(null);
    setNotice(null);
    let uploadedCount = 0;
    const snapshot = [...staged];
    for (const item of snapshot) {
      const ok = await uploadStagedItem(item);
      if (ok) uploadedCount += 1;
    }
    setBulkUploading(false);
    if (uploadedCount > 0) {
      setNotice(
        `Uploaded ${uploadedCount} custom ${uploadedCount === 1 ? 'emoji' : 'emojis'}.`,
      );
    }
  }

  async function handleSaveRename(emojiId: string) {
    const clean = editName.trim().toLowerCase();
    if (!CUSTOM_EMOJI_NAME_REGEX.test(clean)) {
      setError('Emoji name must be 2–32 lowercase letters, numbers, or underscores.');
      return;
    }
    setEditBusy(true);
    setError(null);
    try {
      await api.patch<{ emoji: CustomEmojiDTO }>(`/api/guild/emojis/${emojiId}`, {
        name: clean,
      });
      setEditingId(null);
      setNotice(`Renamed emoji to :${clean}:`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to rename emoji');
    } finally {
      setEditBusy(false);
    }
  }

  async function handleDelete(emoji: CustomEmojiDTO) {
    setDeleteBusyId(emoji.id);
    setError(null);
    try {
      await api.del(`/api/guild/emojis/${emoji.id}`);
      setConfirmDeleteId(null);
      setNotice(`Deleted :${emoji.name}:`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete emoji');
    } finally {
      setDeleteBusyId(null);
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
        {/* Quota & summary header */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#232a3b] bg-[#10131c] px-4 py-3">
          <div>
            <div className="text-sm font-semibold text-white">Custom Guild Emojis</div>
            <p className="text-[11px] text-[#8b95a7] mt-0.5">
              Static PNG, WebP, and JPEG images are auto-resized to 128×128. Animated GIF &amp;
              WebP files keep full animation. Max {limits.maxCustomEmojiKb} KB per emoji.
            </p>
          </div>
          <div className="text-right shrink-0">
            <div className="text-xs font-semibold text-white">
              {emojis.length} / {limits.maxCustomEmojis}
            </div>
            <div className="text-[10px] text-[#6e778b]">
              {remainingSlots} slot{remainingSlots === 1 ? '' : 's'} remaining
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {notice}
          </div>
        )}

        {/* Drag-and-drop Upload Zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
          }}
          className={`rounded-xl border-2 border-dashed p-5 text-center transition ${
            dragActive
              ? 'border-indigo-400 bg-indigo-500/10'
              : 'border-[#262e42] bg-[#0d1018]/70 hover:border-[#37425d]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={CUSTOM_EMOJI_ALLOWED_MIME_TYPES.join(',')}
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="text-xs font-medium text-white">
            Drag &amp; drop one or more emoji images here
          </div>
          <div className="text-[11px] text-[#7a8499] mt-1">
            PNG, WebP, JPEG, or GIF • Up to {limits.maxCustomEmojiKb} KB each
          </div>
          <button
            type="button"
            disabled={remainingSlots === 0}
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 transition cursor-pointer"
          >
            Choose Images
          </button>
        </div>

        {/* Staged Bulk Upload Queue */}
        {staged.length > 0 && (
          <div className="rounded-xl border border-indigo-500/30 bg-[#111625] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-indigo-200">
                Ready to upload ({staged.length})
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={bulkUploading}
                  onClick={clearAllStaged}
                  className="text-[11px] text-[#8b95a7] hover:text-white cursor-pointer"
                >
                  Clear all
                </button>
                <button
                  type="button"
                  disabled={bulkUploading}
                  onClick={handleUploadAll}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 transition cursor-pointer"
                >
                  {bulkUploading ? 'Uploading...' : `Upload ${staged.length === 1 ? 'Emoji' : `All (${staged.length})`}`}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {staged.map((item) => (
                <div
                  key={item.localId}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-[#232a3b] bg-[#0b0e16] px-3 py-2"
                >
                  <img
                    src={item.previewUrl}
                    alt=""
                    className="w-9 h-9 object-contain rounded bg-[#151a27] p-1 shrink-0"
                  />
                  <div className="flex-1 min-w-[160px]">
                    <div className="flex items-center gap-1">
                      <span className="text-xs font-mono text-[#6e778b]">:</span>
                      <input
                        type="text"
                        value={item.name}
                        disabled={item.uploading}
                        onChange={(e) => {
                          const val = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
                          setStaged((prev) =>
                            prev.map((s) =>
                              s.localId === item.localId ? { ...s, name: val, error: null } : s,
                            ),
                          );
                        }}
                        maxLength={32}
                        className="w-full max-w-[220px] rounded border border-[#232a3b] bg-[#121622] px-2 py-1 text-xs font-mono text-white focus:border-indigo-500 focus:outline-none"
                      />
                      <span className="text-xs font-mono text-[#6e778b]">:</span>
                    </div>
                    {item.error ? (
                      <div className="text-[11px] text-red-400 mt-0.5">{item.error}</div>
                    ) : (
                      <div className="text-[10px] text-[#6e778b] mt-0.5">
                        {item.file.name} • {formatKb(item.file.size)}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={item.uploading || bulkUploading}
                      onClick={() => void uploadStagedItem(item)}
                      className="rounded-md bg-indigo-600/20 border border-indigo-500/40 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-600/30 disabled:opacity-40 cursor-pointer"
                    >
                      {item.uploading ? 'Saving...' : 'Upload'}
                    </button>
                    <button
                      type="button"
                      disabled={item.uploading}
                      onClick={() => removeStaged(item.localId)}
                      className="rounded-md px-2 py-1 text-[11px] text-[#8b95a7] hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Existing Guild Emojis List */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
              Uploaded Emojis ({filteredEmojis.length})
            </div>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by name or uploader..."
              className="w-56 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white placeholder-[#5e6778] focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {filteredEmojis.length === 0 ? (
            <div className="rounded-xl border border-[#1d2230] bg-[#0e111a] py-10 text-center text-xs text-[#6e778b]">
              {emojis.length === 0
                ? 'No custom emojis uploaded yet. Drop an image above to add your first one!'
                : 'No emojis match your search.'}
            </div>
          ) : (
            <div className="divide-y divide-[#1a1f2d] rounded-xl border border-[#232a3b] bg-[#0e111a] overflow-hidden">
              {filteredEmojis.map((em) => {
                const isEditing = editingId === em.id;
                const isConfirmingDelete = confirmDeleteId === em.id;
                return (
                  <div
                    key={em.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[#131724] transition"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="w-10 h-10 rounded-lg bg-[#161b29] border border-[#22283a] flex items-center justify-center shrink-0">
                        <img
                          src={em.url}
                          alt={`:${em.name}:`}
                          loading="lazy"
                          className="w-8 h-8 object-contain"
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleSaveRename(em.id);
                            }}
                            className="flex items-center gap-1.5"
                          >
                            <span className="text-xs font-mono text-[#6e778b]">:</span>
                            <input
                              type="text"
                              value={editName}
                              onChange={(e) =>
                                setEditName(
                                  e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''),
                                )
                              }
                              maxLength={32}
                              autoFocus
                              className="w-44 rounded border border-indigo-500/60 bg-[#0b0d12] px-2 py-0.5 text-xs font-mono text-white focus:outline-none"
                            />
                            <span className="text-xs font-mono text-[#6e778b]">:</span>
                            <button
                              type="submit"
                              disabled={editBusy}
                              className="rounded bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded px-2 py-0.5 text-[11px] text-[#8b95a7] hover:text-white cursor-pointer"
                            >
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-mono font-medium text-white truncate">
                              :{em.name}:
                            </span>
                            {em.isAnimated && (
                              <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-semibold">
                                Animated
                              </span>
                            )}
                          </div>
                        )}
                        <div className="text-[11px] text-[#6e778b] mt-0.5 truncate">
                          Uploaded by {em.uploader?.displayName ?? 'Unknown'} •{' '}
                          {formatKb(em.sizeBytes)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {!isEditing && !isConfirmingDelete && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(em.id);
                              setEditName(em.name);
                              setConfirmDeleteId(null);
                              setError(null);
                            }}
                            className="rounded-md border border-[#232a3b] px-2.5 py-1 text-[11px] text-[#b4bccb] hover:bg-[#1a2030] hover:text-white transition cursor-pointer"
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(em.id);
                              setEditingId(null);
                            }}
                            className="rounded-md border border-red-500/30 px-2.5 py-1 text-[11px] text-red-300 hover:bg-red-500/15 transition cursor-pointer"
                          >
                            Delete
                          </button>
                        </>
                      )}

                      {isConfirmingDelete && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] text-red-300">Delete?</span>
                          <button
                            type="button"
                            disabled={deleteBusyId === em.id}
                            onClick={() => void handleDelete(em)}
                            className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-500 disabled:opacity-50 cursor-pointer"
                          >
                            {deleteBusyId === em.id ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md px-2 py-1 text-[11px] text-[#8b95a7] hover:text-white cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
