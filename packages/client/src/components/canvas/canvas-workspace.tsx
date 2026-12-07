'use client';

import { useEffect, useState } from 'react';
import {
  Permissions,
  hasPermission,
  safeHttpUrl,
  type CanvasColumnId,
  type CanvasStateDTO,
  type CanvasTaskCard,
} from '@guildly/shared';
import { api } from '@/lib/api';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { useGuildStore } from '@/stores/guild-store';
import { MarkdownContent } from '@/components/chat/markdown';

const COLUMNS: Array<{ id: CanvasColumnId; label: string; accent: string }> = [
  { id: 'todo', label: 'To Do', accent: 'border-t-slate-400' },
  { id: 'in_progress', label: 'In Progress', accent: 'border-t-cyan-400' },
  { id: 'done', label: 'Done ✓', accent: 'border-t-emerald-400' },
];

const PRIORITY_BADGE: Record<CanvasTaskCard['priority'], string> = {
  low: 'bg-slate-500/20 text-slate-300',
  medium: 'bg-amber-500/20 text-amber-300',
  high: 'bg-rose-500/20 text-rose-300',
};

export function CanvasWorkspace({ channelId }: { channelId: string }) {
  const canvas = useGuildStore((s) => s.canvases[channelId]);
  const setCanvas = useGuildStore((s) => s.setCanvas);
  const permissions = useGuildStore((s) => s.permissions);
  const channels = useGuildStore((s) => s.channels);
  const self = useGuildStore((s) => s.self);
  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);

  const channel = channels.find((c) => c.id === channelId);
  const channelPerms = resolveChannelPermissions(
    permissions,
    channel,
    buildSelfViewer(self, members, roles),
  );
  const canInteract = hasPermission(channelPerms, Permissions.MANAGE_CANVAS);

  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<'low' | 'medium' | 'high'>('medium');
  const [addingBookmark, setAddingBookmark] = useState(false);
  const [bmTitle, setBmTitle] = useState('');
  const [bmUrl, setBmUrl] = useState('');
  const [bmCategory, setBmCategory] = useState('Docs');
  const [editingNotes, setEditingNotes] = useState(false);
  const [draftNotes, setDraftNotes] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ canvas: CanvasStateDTO }>(`/api/channels/${channelId}/canvas`)
      .then((res) => setCanvas(channelId, res.canvas))
      .catch(() => undefined);
  }, [channelId, setCanvas]);

  async function runCanvasAction(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await api.post<{ canvas: CanvasStateDTO }>(
        `/api/channels/${channelId}/canvas/action`,
        body,
      );
      setCanvas(channelId, res.canvas);
    } catch (err) {
      console.warn('[CanvasWorkspace] Action execution failed:', err);
    } finally {
      setBusy(false);
    }
  }

  if (!canvas) {
    return (
      <div className="workspace-panel h-full flex items-center justify-center p-6 text-xs text-[#6e778c]">
        Loading interactive canvas workspace…
      </div>
    );
  }

  return (
    <div className="workspace-panel @container h-full overflow-y-auto overflow-x-hidden p-3 sm:p-5 space-y-4 sm:space-y-5 bg-transparent">
      {/* Top Row: Shared Scratchpad Notes & Pinned Bookmarks */}
      <div className="grid grid-cols-1 @[680px]:grid-cols-2 gap-4">
        {/* Shared Notes Card */}
        <div className="rounded-2xl border border-cyan-500/25 bg-[#0a1320]/75 backdrop-blur-md shadow-lg p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
              ◈ Shared Canvas Notes
            </span>
            {canInteract && !editingNotes && (
              <button
                type="button"
                onClick={() => {
                  setDraftNotes(canvas.notes);
                  setEditingNotes(true);
                }}
                className="rounded-lg border border-cyan-500/25 bg-[#0e1826]/85 hover:bg-cyan-950/40 px-2.5 py-1 text-[11px] text-[#e6e9f0] transition-colors cursor-pointer"
              >
                Edit Notes
              </button>
            )}
          </div>

          {editingNotes ? (
            <div className="space-y-2">
              <textarea
                rows={4}
                value={draftNotes}
                onChange={(e) => setDraftNotes(e.target.value)}
                className="w-full rounded-xl border border-cyan-500/40 bg-[#071019]/80 p-3 text-xs text-white focus:border-cyan-400 focus:outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingNotes(false)}
                  className="rounded-lg border border-[#232a3b] bg-[#161a24] px-2.5 py-1 text-xs text-[#9aa3b5] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    await runCanvasAction({ action: 'update_notes', notes: draftNotes });
                    setEditingNotes(false);
                  }}
                  className="rounded-lg border border-cyan-400/50 bg-cyan-500/25 hover:bg-cyan-500/35 px-3 py-1 text-xs font-medium text-cyan-100 transition-colors cursor-pointer"
                >
                  Save Notes
                </button>
              </div>
            </div>
          ) : (
            <div className="text-xs text-[#d8dde8] leading-relaxed">
              <MarkdownContent content={canvas.notes} />
            </div>
          )}
        </div>

        {/* Quick-Link Bookmarks Card */}
        <div className="rounded-2xl border border-cyan-500/25 bg-[#0a1320]/75 backdrop-blur-md shadow-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
              🔗 Pinned Guild Bookmarks ({canvas.bookmarks.length})
            </span>
            {canInteract && (
              <button
                type="button"
                onClick={() => setAddingBookmark((v) => !v)}
                className="rounded-lg border border-cyan-500/25 bg-[#0e1826]/85 hover:bg-cyan-950/40 px-2.5 py-1 text-[11px] text-[#e6e9f0] transition-colors cursor-pointer"
              >
                {addingBookmark ? 'Cancel' : '+ Add Link'}
              </button>
            )}
          </div>

          {addingBookmark && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!bmTitle.trim() || !bmUrl.trim()) return;
                await runCanvasAction({
                  action: 'add_bookmark',
                  title: bmTitle.trim(),
                  url: bmUrl.trim(),
                  category: bmCategory.trim() || 'General',
                });
                setBmTitle('');
                setBmUrl('');
                setAddingBookmark(false);
              }}
              className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-xl border border-cyan-500/20 bg-[#071019]/80 p-2.5"
            >
              <input
                type="text"
                value={bmTitle}
                onChange={(e) => setBmTitle(e.target.value)}
                placeholder="Title (e.g. Runbook)"
                className="rounded-lg border border-cyan-500/20 bg-[#071019]/80 px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
              />
              <input
                type="url"
                value={bmUrl}
                onChange={(e) => setBmUrl(e.target.value)}
                placeholder="https://..."
                className="rounded-lg border border-cyan-500/20 bg-[#071019]/80 px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
              />
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={bmCategory}
                  onChange={(e) => setBmCategory(e.target.value)}
                  placeholder="Tag"
                  className="min-w-0 flex-1 rounded-lg border border-cyan-500/20 bg-[#071019]/80 px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg border border-cyan-400/50 bg-cyan-500/25 hover:bg-cyan-500/35 px-2.5 py-1.5 text-xs font-medium text-cyan-100 transition-colors cursor-pointer"
                >
                  Add
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 @[420px]:grid-cols-2 gap-2">
            {canvas.bookmarks.map((bm) => {
              const safeBookmarkUrl = safeHttpUrl(bm.url);
              const content = (
                <>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-cyan-300">
                      {bm.category}
                    </span>
                    <span className="text-xs font-medium text-white hover:text-cyan-300 truncate">
                      {bm.title} {safeBookmarkUrl ? '↗' : ''}
                    </span>
                  </div>
                  <div className="text-[10px] text-[#6e778c] truncate mt-0.5">{bm.url}</div>
                </>
              );

              return (
                <div
                  key={bm.id}
                  className="group flex items-center justify-between gap-2 rounded-xl border border-cyan-500/20 bg-[#071019]/80 px-3 py-2"
                >
                  {safeBookmarkUrl ? (
                    <a
                      href={safeBookmarkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-w-0 flex-1"
                    >
                      {content}
                    </a>
                  ) : (
                    <div className="min-w-0 flex-1">{content}</div>
                  )}
                {canInteract && (
                  <button
                    type="button"
                    onClick={() => {
                      void runCanvasAction({ action: 'delete_bookmark', bookmarkId: bm.id }).catch(() => undefined);
                    }}
                    className="opacity-100 md:opacity-0 md:group-hover:opacity-100 text-xs text-[#6e778c] hover:text-rose-400 px-1 cursor-pointer"
                  >
                    ✕
                  </button>
                )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Kanban Task Board */}
      <div className="space-y-3">
        <div className="flex flex-col @[540px]:flex-row @[540px]:items-center justify-between gap-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
            Live Kanban Board ({canvas.tasks.length} tasks)
          </div>

          {canInteract && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newTaskTitle.trim()) return;
                await runCanvasAction({
                  action: 'add_task',
                  title: newTaskTitle.trim(),
                  column: 'todo',
                  priority: newTaskPriority,
                });
                setNewTaskTitle('');
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Add a new task card…"
                className="w-full sm:w-64 md:w-72 rounded-lg border border-cyan-500/20 bg-[#071019]/80 px-3 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
              />
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value as 'low' | 'medium' | 'high')}
                className="rounded-lg border border-cyan-500/20 bg-[#071019]/80 px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
              <button
                type="submit"
                disabled={busy || !newTaskTitle.trim()}
                className="rounded-lg border border-cyan-400/50 bg-cyan-500/25 hover:bg-cyan-500/35 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-cyan-100 transition-colors cursor-pointer"
              >
                + Add Task
              </button>
            </form>
          )}
        </div>

        <div className="grid grid-cols-1 @[520px]:grid-cols-2 @[760px]:grid-cols-3 gap-4">
          {COLUMNS.map((col, colIdx) => {
            const colTasks = canvas.tasks.filter((t) => t.column === col.id);
            const prevCol = COLUMNS[colIdx - 1]?.id;
            const nextCol = COLUMNS[colIdx + 1]?.id;

            return (
              <div
                key={col.id}
                className={`rounded-2xl border border-cyan-500/25 border-t-2 ${col.accent} bg-[#0a1320]/75 backdrop-blur-md shadow-lg p-3.5 space-y-2.5`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">{col.label}</span>
                  <span className="rounded-full bg-[#161a24] px-2 py-0.5 text-[10px] font-mono text-[#8b95a7]">
                    {colTasks.length}
                  </span>
                </div>

                <div className="space-y-2 min-h-28">
                  {colTasks.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#1e2433] py-6 text-center text-[11px] text-[#5e6778]">
                      No cards
                    </div>
                  ) : (
                    colTasks.map((task) => (
                      <div
                        key={task.id}
                        className="group rounded-xl border border-cyan-500/20 bg-[#071019]/80 p-3 space-y-2 shadow-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-medium text-white leading-snug">
                            {task.title}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase shrink-0 ${PRIORITY_BADGE[task.priority]}`}
                          >
                            {task.priority}
                          </span>
                        </div>

                        <div className="flex items-center justify-between pt-1 border-t border-[#181d29]">
                          <span className="text-[10px] text-[#6e778c]">by {task.authorName}</span>
                          {canInteract && (
                            <div className="flex items-center gap-1">
                              {prevCol && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void runCanvasAction({
                                      action: 'move_task',
                                      taskId: task.id,
                                      column: prevCol,
                                    }).catch(() => undefined);
                                  }}
                                  title="Move left"
                                  className="rounded border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-1.5 py-0.5 text-[10px] text-[#9aa3b5] hover:text-white cursor-pointer"
                                >
                                  ←
                                </button>
                              )}
                              {nextCol && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void runCanvasAction({
                                      action: 'move_task',
                                      taskId: task.id,
                                      column: nextCol,
                                    }).catch(() => undefined);
                                  }}
                                  title="Move right"
                                  className="rounded border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-1.5 py-0.5 text-[10px] text-[#9aa3b5] hover:text-white cursor-pointer"
                                >
                                  →
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  void runCanvasAction({
                                    action: 'delete_task',
                                    taskId: task.id,
                                  }).catch(() => undefined);
                                }}
                                title="Delete task"
                                className="rounded px-1.5 py-0.5 text-[10px] text-[#6e778c] hover:text-rose-400 cursor-pointer"
                              >
                                ✕
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
