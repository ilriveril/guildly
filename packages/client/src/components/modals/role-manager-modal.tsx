'use client';

import { useState } from 'react';
import {
  compareRolesByPriority,
  isCustomRole,
  PERMISSION_DESCRIPTORS,
  parsePermissions,
  serializePermissions,
  type MemberDTO,
  type RoleDTO,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

const COLOR_PRESETS = ['#f43f5e', '#6366f1', '#10b981', '#f59e0b', '#06b6d4', '#a855f7', '#ec4899', '#94a3b8'];

export function RoleManagerPanel({
  active = true,
  onClose,
  embedded = false,
}: {
  active?: boolean;
  onClose?: () => void;
  embedded?: boolean;
}) {
  const roles = useGuildStore((s) => s.roles);
  const setRoles = useGuildStore((s) => s.setRoles);
  const membersMap = useGuildStore((s) => s.members);

  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [tab, setTab] = useState<'permissions' | 'members'>('permissions');

  // Draft overrides when editing a role
  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftColor, setDraftColor] = useState<string | null>(null);
  const [draftBits, setDraftBits] = useState<bigint | null>(null);

  const [creating, setCreating] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [confirmDeleteRole, setConfirmDeleteRole] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  if (!active) return null;

  const customRoles = roles.filter(isCustomRole).sort(compareRolesByPriority);
  const orderedRoles = [...roles].sort(compareRolesByPriority);

  const activeRole: RoleDTO | undefined =
    orderedRoles.find((r) => r.id === selectedRoleId) ?? orderedRoles[0];

  const isBuiltinProtected =
    activeRole?.name === 'Admin' ||
    activeRole?.name === 'Moderator' ||
    activeRole?.name === 'Member' ||
    activeRole?.name === 'Initiate' ||
    activeRole?.name === 'AI Agent' ||
    activeRole?.isDefault === true;
  const isAdminRole = activeRole?.name === 'Admin';
  const isAiAgentRole = activeRole?.name === 'AI Agent';

  const currentName = draftName ?? activeRole?.name ?? '';
  const currentColor = draftColor ?? activeRole?.color ?? '#6366f1';
  const currentBits = draftBits ?? parsePermissions(activeRole?.permissions);

  function selectRole(role: RoleDTO) {
    setSelectedRoleId(role.id);
    setDraftName(null);
    setDraftColor(null);
    setDraftBits(null);
    setConfirmDeleteRole(false);
    setError(null);
    setSavedNotice(false);
  }

  function toggleBit(bit: bigint) {
    if (isAdminRole) return;
    const next = (currentBits & bit) === bit ? currentBits & ~bit : currentBits | bit;
    setDraftBits(next);
  }

  async function handleCreateRole() {
    const trimmed = newRoleName.trim();
    if (!trimmed) return;
    setError(null);
    setBusy(true);
    try {
      const defaultRole = roles.find((r) => r.isDefault);
      const res = await api.post<{ role: RoleDTO }>('/api/roles', {
        name: trimmed,
        color: '#6366f1',
        permissions: defaultRole?.permissions ?? '0',
      });
      setNewRoleName('');
      setCreating(false);
      selectRole(res.role);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create role');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveRole() {
    if (!activeRole) return;
    setError(null);
    setBusy(true);
    try {
      await api.patch<{ role: RoleDTO }>(`/api/roles/${activeRole.id}`, {
        name: currentName.trim() || activeRole.name,
        color: currentColor,
        permissions: serializePermissions(currentBits),
      });
      setDraftName(null);
      setDraftColor(null);
      setDraftBits(null);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update role');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRole() {
    if (!activeRole || isBuiltinProtected) return;
    setError(null);
    setBusy(true);
    try {
      await api.del(`/api/roles/${activeRole.id}`);
      setConfirmDeleteRole(false);
      setSelectedRoleId(orderedRoles.find((r) => r.id !== activeRole.id)?.id ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete role');
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveRole(roleId: string, direction: 'up' | 'down') {
    if (reordering || busy) return;
    const index = customRoles.findIndex((r) => r.id === roleId);
    if (index === -1) return;
    if (direction === 'up' && index === 0) return;
    if (direction === 'down' && index === customRoles.length - 1) return;

    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    const updatedCustom = [...customRoles];
    const [moved] = updatedCustom.splice(index, 1);
    if (!moved) return;
    updatedCustom.splice(targetIndex, 0, moved);

    const topPosition = Math.min(49, updatedCustom.length);
    const positionById = new Map(
      updatedCustom.map((r, idx) => [r.id, Math.max(1, topPosition - idx)]),
    );
    const previousRoles = roles;
    const optimisticRoles = roles.map((r) =>
      positionById.has(r.id) ? { ...r, position: positionById.get(r.id)! } : r,
    );

    setError(null);
    setReordering(true);
    setRoles(optimisticRoles);

    try {
      const res = await api.patch<{ roles: RoleDTO[] }>('/api/roles/reorder', {
        roleIds: updatedCustom.map((r) => r.id),
      });
      setRoles(res.roles);
    } catch (err) {
      setRoles(previousRoles);
      setError(err instanceof ApiError ? err.message : 'Failed to reorder roles');
    } finally {
      setReordering(false);
    }
  }

  async function toggleMemberRole(member: MemberDTO) {
    if (!activeRole || activeRole.isDefault || isAiAgentRole) return;
    setError(null);
    setBusy(true);
    try {
      const hasRole = member.roleIds.includes(activeRole.id);
      const nextRoleIds = hasRole
        ? member.roleIds.filter((id) => id !== activeRole.id)
        : [...member.roleIds, activeRole.id];
      await api.put(`/api/members/${member.userId}/roles`, { roleIds: nextRoleIds });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update member roles');
    } finally {
      setBusy(false);
    }
  }

  const members = Object.values(membersMap);
  const aiAgentMembers = members.filter((m) => m.user.isBot);
  const humanMembers = members.filter((m) => !m.user.isBot);

  const content = (
    <div
      className={
        embedded
          ? 'flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden'
          : 'w-full max-w-5xl h-[720px] max-h-[90dvh] rounded-2xl border border-[#232a3b] bg-[#11141c] shadow-2xl flex flex-col md:flex-row overflow-hidden'
      }
      onClick={embedded ? undefined : (e) => e.stopPropagation()}
    >
        {/* Left Role List */}
        <div className="w-full md:w-56 shrink-0 max-h-40 md:max-h-none border-b md:border-b-0 md:border-r border-[#232a3b] bg-[#0d1017] p-2.5 md:p-3 flex flex-col">
          <div className="flex items-center justify-between mb-2 md:mb-3 px-1 shrink-0">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">Guild Roles</span>
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="rounded-md bg-indigo-600 hover:bg-indigo-500 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
            >
              + New
            </button>
          </div>

          {creating && (
            <div className="mb-2.5 flex items-center gap-1.5 shrink-0">
              <input
                type="text"
                autoFocus
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateRole();
                  if (e.key === 'Escape') setCreating(false);
                }}
                placeholder="Role name…"
                className="min-w-0 flex-1 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2 py-1 text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCreateRole()}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-xs text-white cursor-pointer"
              >
                ✓
              </button>
            </div>
          )}

          <div className="flex-1 flex flex-row md:flex-col gap-1.5 md:gap-1 overflow-x-auto md:overflow-y-auto">
            {orderedRoles.map((r) => {
              const isSelected = r.id === activeRole?.id;
              const customIndex = isCustomRole(r) ? customRoles.findIndex((cr) => cr.id === r.id) : -1;
              const canReorder = customIndex !== -1 && customRoles.length > 1;
              return (
                <div
                  key={r.id}
                  className={`group/role shrink-0 md:w-full flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-xs transition-colors ${
                    isSelected
                      ? 'bg-indigo-600/20 text-white font-medium border border-indigo-500/30'
                      : 'text-[#9aa3b5] hover:bg-[#161a24] border border-transparent'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => selectRole(r)}
                    className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: r.color ?? '#94a3b8' }}
                    />
                    <span className="truncate">{r.name}</span>
                  </button>
                  {r.isDefault && (
                    <span className="text-[9px] uppercase text-[#6e778c] font-mono shrink-0">default</span>
                  )}
                  {canReorder && (
                    <div
                      className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                        isSelected
                          ? 'opacity-100'
                          : 'opacity-100 md:opacity-0 md:group-hover/role:opacity-100 focus-within:opacity-100'
                      }`}
                    >
                      {customIndex > 0 && (
                        <button
                          type="button"
                          disabled={reordering || busy}
                          onClick={() => void handleMoveRole(r.id, 'up')}
                          title="Move role higher"
                          aria-label={`Move ${r.name} higher`}
                          className="rounded p-0.5 text-[#8b95a7] hover:text-white hover:bg-indigo-500/25 disabled:opacity-40 cursor-pointer transition-colors"
                        >
                          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 15l7-7 7 7" />
                          </svg>
                        </button>
                      )}
                      {customIndex < customRoles.length - 1 && (
                        <button
                          type="button"
                          disabled={reordering || busy}
                          onClick={() => void handleMoveRole(r.id, 'down')}
                          title="Move role lower"
                          aria-label={`Move ${r.name} lower`}
                          className="rounded p-0.5 text-[#8b95a7] hover:text-white hover:bg-indigo-500/25 disabled:opacity-40 cursor-pointer transition-colors"
                        >
                          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
                          </svg>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Role Editor */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="min-h-12 md:h-14 py-2 md:py-0 px-3 sm:px-5 border-b border-[#232a3b] flex items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setTab('permissions')}
                className={`rounded-lg px-3 py-1 text-xs font-medium cursor-pointer ${
                  tab === 'permissions'
                    ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/30'
                    : 'text-[#8b95a7] hover:text-white'
                }`}
              >
                Permissions &amp; Appearance
              </button>
              <button
                type="button"
                onClick={() => setTab('members')}
                className={`rounded-lg px-3 py-1 text-xs font-medium cursor-pointer ${
                  tab === 'members'
                    ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/30'
                    : 'text-[#8b95a7] hover:text-white'
                }`}
              >
                Assigned Members (
                {activeRole
                  ? isAiAgentRole
                    ? aiAgentMembers.length
                    : humanMembers.filter((m) => m.roleIds.includes(activeRole.id)).length
                  : 0}
                )
              </button>
            </div>
            {!embedded && onClose && (
              <button onClick={onClose} className="text-[#8b95a7] hover:text-white text-sm cursor-pointer">
                ✕
              </button>
            )}
          </div>

          {error && (
            <div className="mx-5 mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {activeRole && tab === 'permissions' && (
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-[#8b95a7] mb-1">Role Name</label>
                  <input
                    type="text"
                    disabled={isBuiltinProtected}
                    value={currentName}
                    onChange={(e) => setDraftName(e.target.value)}
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] disabled:opacity-50 px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#8b95a7] mb-1">Badge Color</label>
                  <div className="flex items-center gap-1.5">
                    {COLOR_PRESETS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setDraftColor(c)}
                        className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                          currentColor.toLowerCase() === c.toLowerCase()
                            ? 'border-white scale-110'
                            : 'border-transparent'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                  64-Bit Capability Switches
                </div>
                <div className="divide-y divide-[#1e2433] rounded-xl border border-[#232a3b] bg-[#0b0d12]">
                  {PERMISSION_DESCRIPTORS.map((perm) => {
                    const enabled = (currentBits & perm.bit) === perm.bit;
                    return (
                      <label
                        key={perm.key}
                        className="flex items-center justify-between gap-4 px-3.5 py-2.5 cursor-pointer hover:bg-[#141823]"
                      >
                        <div>
                          <div className="text-xs font-medium text-white">{perm.label}</div>
                          <div className="text-[11px] text-[#8b95a7]">{perm.description}</div>
                        </div>
                        <input
                          type="checkbox"
                          disabled={isAdminRole}
                          checked={enabled}
                          onChange={() => toggleBit(perm.bit)}
                          className="h-4 w-4 accent-indigo-500 cursor-pointer"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {activeRole && tab === 'members' && (
            <div className="flex-1 overflow-y-auto p-5 space-y-2">
              {isAiAgentRole ? (
                <>
                  <p className="text-xs text-[#8b95a7] mb-3">
                    AI agents are automatically assigned the <strong>AI Agent</strong> role.
                  </p>
                  {aiAgentMembers.length === 0 ? (
                    <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] px-4 py-6 text-center text-xs text-[#6e778c]">
                      No AI agents configured in this guild.
                    </div>
                  ) : (
                    aiAgentMembers.map((m) => {
                      const displayName = m.nickname ?? m.user.displayName;
                      return (
                        <div
                          key={m.userId}
                          className="flex items-center gap-2.5 rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5"
                        >
                          <div className="h-7 w-7 rounded-full overflow-hidden bg-purple-500/20 border border-purple-400/30 flex items-center justify-center text-xs font-semibold text-purple-200 shrink-0">
                            {m.user.avatarUrl ? (
                              <img
                                src={m.user.avatarUrl}
                                alt={displayName}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              displayName.slice(0, 2).toUpperCase()
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white truncate">{displayName}</div>
                            <div className="text-[10px] text-[#6e778c] truncate">@{m.user.username}</div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </>
              ) : (
                <>
                  {activeRole.isDefault && (
                    <p className="text-xs text-[#8b95a7] mb-3">
                      The default <strong>{activeRole.name}</strong> role is automatically held by all guild members.
                    </p>
                  )}
                  {humanMembers.map((m) => {
                    const hasRole = m.roleIds.includes(activeRole.id);
                    const locked =
                      activeRole.isDefault ||
                      (isAdminRole &&
                        m.user.username === useGuildStore.getState().self?.username &&
                        useGuildStore.getState().self?.isInstanceAdmin);
                    return (
                      <label
                        key={m.userId}
                        className="flex items-center justify-between rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 cursor-pointer hover:bg-[#141823]"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="h-7 w-7 rounded-full bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-xs font-semibold text-indigo-200">
                            {(m.nickname ?? m.user.displayName).slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="text-xs font-medium text-white">{m.nickname ?? m.user.displayName}</div>
                            <div className="text-[10px] text-[#6e778c]">@{m.user.username}</div>
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          disabled={Boolean(locked) || busy}
                          checked={hasRole}
                          onChange={() => void toggleMemberRole(m)}
                          className="h-4 w-4 accent-indigo-500 cursor-pointer"
                        />
                      </label>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {/* Footer */}
          {activeRole && tab === 'permissions' && (
            <div className="border-t border-[#232a3b] bg-[#0d1017] px-5 py-3 flex items-center justify-between">
              <div>
                {!isBuiltinProtected && !confirmDeleteRole && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDeleteRole(true)}
                    className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-300 cursor-pointer"
                  >
                    Delete Role
                  </button>
                )}
                {!isBuiltinProtected && confirmDeleteRole && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-rose-300">Delete &ldquo;{activeRole.name}&rdquo;?</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteRole()}
                      className="rounded-lg bg-rose-600 hover:bg-rose-500 px-2.5 py-1 text-xs font-medium text-white cursor-pointer"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteRole(false)}
                      className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1 text-xs text-[#9aa3b5] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-3">
                {savedNotice && <span className="text-xs text-emerald-400">Saved ✓</span>}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveRole()}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  {busy ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
  );

  if (embedded) return content;

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2.5 sm:p-4"
      onClose={() => onClose?.()}
    >
      {content}
    </ModalBackdrop>
  );
}

export function RoleManagerModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <RoleManagerPanel active={open} onClose={onClose} embedded={false} />;
}
