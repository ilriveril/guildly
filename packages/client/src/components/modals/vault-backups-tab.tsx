'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_GUILD_LIMITS,
  type BackupFileDTO,
  type BackupScheduleConfig,
  type RestoreResultDTO,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { fileToBase64 } from '@/lib/files';
import { useGuildStore } from '@/stores/guild-store';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function VaultBackupsTab({
  guildName,
}: {
  guildName: string;
}) {
  const [backups, setBackups] = useState<BackupFileDTO[]>([]);
  const [schedule, setSchedule] = useState<BackupScheduleConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const maxBackupUploadMb =
    useGuildStore((s) => s.guild?.limits?.maxBackupUploadMb) ?? DEFAULT_GUILD_LIMITS.maxBackupUploadMb;
  const maxBackupUploadBytes = maxBackupUploadMb * 1024 * 1024;

  // Backup creation state
  const [createPassphrase, setCreatePassphrase] = useState('');
  const [createIncludeAttachments, setCreateIncludeAttachments] = useState(true);
  const [creatingBusy, setCreatingBusy] = useState(false);

  // File restore state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [restoreConfirmPhrase, setRestoreConfirmPhrase] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResultDTO | null>(null);

  // Local snapshot restore modal
  const [localRestoreTarget, setLocalRestoreTarget] = useState<BackupFileDTO | null>(null);
  const [localRestorePassphrase, setLocalRestorePassphrase] = useState('');
  const [localRestoreConfirmPhrase, setLocalRestoreConfirmPhrase] = useState('');

  // Schedule config draft state
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleFreq, setScheduleFreq] = useState<'daily' | 'weekly'>('daily');
  const [scheduleRetention, setScheduleRetention] = useState(7);
  const [scheduleAttachments, setScheduleAttachments] = useState(true);
  const [scheduleBusy, setScheduleBusy] = useState(false);

  const applyLoadedBackups = useCallback(
    (res: { backups: BackupFileDTO[]; schedule: BackupScheduleConfig }) => {
      setBackups(res.backups);
      setSchedule(res.schedule);
      setScheduleEnabled(res.schedule.enabled);
      setScheduleFreq(res.schedule.frequency);
      setScheduleRetention(res.schedule.retentionCount);
      setScheduleAttachments(res.schedule.includeAttachments);
    },
    [],
  );

  async function loadBackupsAndSchedule() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ backups: BackupFileDTO[]; schedule: BackupScheduleConfig }>(
        '/api/admin/backups',
      );
      applyLoadedBackups(res);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Failed to load backups.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ backups: BackupFileDTO[]; schedule: BackupScheduleConfig }>('/api/admin/backups')
      .then((res) => {
        if (!cancelled) applyLoadedBackups(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Failed to load backups.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyLoadedBackups]);

  async function handleCreateBackup() {
    setError(null);
    setNotice(null);

    if (!createPassphrase || createPassphrase.length < 6) {
      setError('Please provide a recovery passphrase with at least 6 characters.');
      return;
    }

    setCreatingBusy(true);
    try {
      const response = await fetch('/api/admin/backups/export?download=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptionMode: 'passphrase',
          passphrase: createPassphrase,
          includeAttachments: createIncludeAttachments,
        }),
      });

      if (!response.ok) {
        const errJson = await response.json().catch(() => ({}));
        throw new Error(errJson.error || 'Backup export failed.');
      }

      // Trigger browser download directly from blob stream
      const blob = await response.blob();
      const contentDisposition = response.headers.get('content-disposition');
      const filenameMatch = contentDisposition && contentDisposition.match(/filename="?([^"]+)"?/);
      const filename = filenameMatch ? filenameMatch[1] : `guildly-backup-${Date.now()}.guildly.tar.gz`;

      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(downloadUrl);

      setNotice(`Archive "${filename}" successfully generated and downloaded.`);
      setCreatePassphrase('');
      await loadBackupsAndSchedule();
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : 'Failed to create backup.');
    } finally {
      setCreatingBusy(false);
    }
  }

  async function handleUploadRestore() {
    if (!selectedFile) return;
    setError(null);
    setNotice(null);

    const norm = restoreConfirmPhrase.trim().toLowerCase();
    if (norm !== guildName.trim().toLowerCase() && restoreConfirmPhrase.trim() !== 'RESTORE') {
      setError(`Confirmation phrase must match "${guildName}" or "RESTORE".`);
      return;
    }

    setRestoreBusy(true);
    try {
      const dataBase64 = await fileToBase64(selectedFile);
      const res = await api.post<{ success: boolean; result: RestoreResultDTO }>('/api/admin/backups/restore-upload', {
        filename: selectedFile.name,
        dataBase64,
        passphrase: restorePassphrase.trim() || undefined,
        confirmPhrase: restoreConfirmPhrase.trim(),
      });

      setRestoreResult(res.result);
      setNotice('Disaster recovery restoration completed successfully!');
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Restoration failed.');
    } finally {
      setRestoreBusy(false);
    }
  }

  async function handleLocalRestore() {
    if (!localRestoreTarget) return;
    setError(null);

    const norm = localRestoreConfirmPhrase.trim().toLowerCase();
    if (norm !== guildName.trim().toLowerCase() && localRestoreConfirmPhrase.trim() !== 'RESTORE') {
      setError(`Confirmation phrase must match "${guildName}" or "RESTORE".`);
      return;
    }

    setRestoreBusy(true);
    try {
      const res = await api.post<{ success: boolean; result: RestoreResultDTO }>('/api/admin/backups/restore-local', {
        filename: localRestoreTarget.filename,
        passphrase: localRestorePassphrase.trim() || undefined,
        confirmPhrase: localRestoreConfirmPhrase.trim(),
      });

      setRestoreResult(res.result);
      setLocalRestoreTarget(null);
      setNotice('Disaster recovery restoration completed successfully!');
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Local restoration failed.');
    } finally {
      setRestoreBusy(false);
    }
  }

  async function handleDeleteBackup(filename: string) {
    if (!confirm(`Are you sure you want to permanently delete backup "${filename}"?`)) return;
    setError(null);
    try {
      await api.del(`/api/admin/backups/${encodeURIComponent(filename)}`);
      await loadBackupsAndSchedule();
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete backup.');
    }
  }

  async function handleSaveSchedule() {
    setError(null);
    setScheduleBusy(true);
    try {
      const res = await api.patch<{ schedule: BackupScheduleConfig }>('/api/admin/backups/schedule', {
        enabled: scheduleEnabled,
        frequency: scheduleFreq,
        retentionCount: scheduleRetention,
        includeAttachments: scheduleAttachments,
      });
      setSchedule(res.schedule);
      setNotice('Automated snapshot schedule updated.');
      setTimeout(() => setNotice(null), 3000);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Failed to update schedule.');
    } finally {
      setScheduleBusy(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-6 text-[#9aa3b5]">
      {/* Notifications and Errors */}
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-300 flex items-start justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-rose-400 hover:text-white cursor-pointer font-bold">×</button>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-300 flex items-start justify-between gap-3">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="text-emerald-400 hover:text-white cursor-pointer font-bold">×</button>
        </div>
      )}

      {/* Post-Restore Reload Banner */}
      {restoreResult && (
        <div className="rounded-2xl border-2 border-emerald-500/60 bg-[#06180f]/90 p-5 space-y-3">
          <div className="flex items-center gap-2.5 text-emerald-400 font-semibold text-sm">
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            <span>Disaster Recovery Restoration Succeeded!</span>
          </div>
          <div className="text-xs text-emerald-200/90 space-y-1">
            <p>Duration: {(restoreResult.durationMs / 1000).toFixed(2)}s</p>
            <p>Database Records: {Object.entries(restoreResult.recordsRestored).map(([k, v]) => `${v} ${k}`).join(', ')}</p>
            <p>Media Files Restored: {restoreResult.filesRestored} files</p>
            <p>Secrets Re-keyed: {restoreResult.secretsRekeyed.totp} TOTP 2FA keys, {restoreResult.secretsRekeyed.bots} Bot API keys</p>
          </div>
          <button
            type="button"
            onClick={() => {
              window.location.assign(`${window.location.origin}/login?restored=true`);
            }}
            className="rounded-lg bg-emerald-500 hover:bg-emerald-600 px-4 py-2 text-xs font-semibold text-black transition-colors cursor-pointer shadow-md"
          >
            Log In to Restored Instance
          </button>
        </div>
      )}

      {/* ────────────────── SECTION 1: CREATE BACKUP ────────────────── */}
      <div className="rounded-2xl border border-[#232a3b] bg-[#10131b]/70 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <span>📦 Create Sovereign Backup Archive</span>
            <span className="rounded bg-indigo-500/20 text-indigo-300 px-1.5 py-0.5 text-[10px] font-mono border border-indigo-500/30">
              .guildly.tar.gz
            </span>
          </h3>
          <p className="text-xs text-[#6e778c] mt-0.5">
            Bundles PostgreSQL database tables, encryption envelopes, avatars, soundboards, and attachments.
          </p>
        </div>

        {/* Passphrase Input */}
        <div className="space-y-1.5 pt-1">
          <label className="text-xs font-medium text-[#c0c7d6]">
            Recovery Passphrase <span className="text-[#6e778c]">(min 6 chars, Argon2id + AES-256-GCM)</span>
          </label>
          <input
            type="password"
            value={createPassphrase}
            onChange={(e) => setCreatePassphrase(e.target.value)}
            placeholder="Choose a strong recovery passphrase (minimum 6 characters)"
            className="w-full rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-xs text-white placeholder-[#515a6e] focus:border-indigo-500 focus:outline-none"
          />
          <p className="text-[11px] text-[#7d879c]">
            Encrypted with Argon2id + AES-256-GCM. Fully portable across any machine, installation, or fresh environment.
          </p>
        </div>

        {/* Attachment Options */}
        <label className="flex items-center gap-2.5 text-xs text-[#c0c7d6] cursor-pointer select-none pt-1">
          <input
            type="checkbox"
            checked={createIncludeAttachments}
            onChange={(e) => setCreateIncludeAttachments(e.target.checked)}
            className="rounded border-[#232a3b] bg-[#0b0d12] text-indigo-600 focus:ring-0"
          />
          <span>Include chat attachment files (uncheck to create a lightweight configuration and message archive)</span>
        </label>

        {/* Action Button */}
        <div className="pt-2">
          <button
            type="button"
            disabled={creatingBusy}
            onClick={handleCreateBackup}
            className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer shadow-md disabled:opacity-50 flex items-center gap-2"
          >
            {creatingBusy ? (
              <>
                <div className="inline-block animate-spin text-white text-xs">⏳</div>
                <span>Packaging &amp; Encrypting Sovereign Vault...</span>
              </>
            ) : (
              <>
                <span>📥 Create &amp; Download Archive</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* ────────────────── SECTION 2: RESTORE FROM FILE ────────────────── */}
      <div className="rounded-2xl border border-[#232a3b] bg-[#10131b]/70 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <span>⚡ Disaster Recovery: Restore from Archive File</span>
          </h3>
          <p className="text-xs text-[#6e778c] mt-0.5">
            Upload a <code className="text-indigo-400">.guildly.tar.gz</code> archive. An automatic safety rollback snapshot will be taken prior to applying changes.
          </p>
        </div>

        {/* File Dropzone / Picker */}
        <div
          onClick={() => fileInputRef.current?.click()}
          className="rounded-xl border-2 border-dashed border-[#2b3347] hover:border-indigo-500/60 bg-[#141822]/60 hover:bg-[#181d2a]/80 p-5 text-center cursor-pointer transition-all space-y-1.5"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".tar.gz,.guildly.tar.gz,application/gzip,application/x-gzip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                if (file.size > maxBackupUploadBytes) {
                  setSelectedFile(null);
                  e.target.value = '';
                  setError(
                    `Backup file is ${(file.size / (1024 * 1024)).toFixed(1)} MB — max upload limit is ${maxBackupUploadMb} MB.`,
                  );
                  return;
                }
                setSelectedFile(file);
                setError(null);
              }
            }}
          />
          {selectedFile ? (
            <div className="text-xs text-white space-y-0.5">
              <span className="font-semibold text-indigo-400">Selected Archive:</span> {selectedFile.name} (
              {formatBytes(selectedFile.size)})
              <p className="text-[11px] text-[#7d879c]">Click to choose a different archive</p>
            </div>
          ) : (
            <div className="text-xs text-[#8b95a7] space-y-1">
              <p className="font-medium text-white">Click or drag &amp; drop a Guildly backup archive</p>
              <p className="text-[11px] text-[#60697d]">
                Supported formats: .guildly.tar.gz or .tar.gz · Max {maxBackupUploadMb} MB
              </p>
            </div>
          )}
        </div>

        {selectedFile && (
          <div className="space-y-4 pt-2 border-t border-[#1e2433]">
            {/* Passphrase prompt */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#c0c7d6]">Recovery Passphrase (if encrypted with password)</label>
              <input
                type="password"
                value={restorePassphrase}
                onChange={(e) => setRestorePassphrase(e.target.value)}
                placeholder="Leave blank if archive was sealed with instance secret"
                className="w-full rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2 text-xs text-white placeholder-[#515a6e] focus:border-indigo-500 focus:outline-none"
              />
            </div>

            {/* Warning & Confirmation phrase */}
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2 text-xs text-amber-200">
              <div className="flex items-center gap-2 font-semibold text-amber-300">
                <span>⚠️ Caution: Disaster Recovery Overwrite</span>
              </div>
              <p className="text-[11px] text-amber-200/80">
                Restoring this archive will atomically replace the existing instance database and uploads vault. To confirm, type{' '}
                <strong className="text-white font-mono bg-black/40 px-1 py-0.5 rounded">RESTORE</strong> or your guild name below:
              </p>
              <input
                type="text"
                value={restoreConfirmPhrase}
                onChange={(e) => setRestoreConfirmPhrase(e.target.value)}
                placeholder={`Type RESTORE or "${guildName}" to confirm`}
                className="w-full rounded-lg border border-amber-500/40 bg-black/50 px-3 py-1.5 text-xs text-white placeholder-amber-300/40 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={restoreBusy || !restoreConfirmPhrase}
              onClick={handleUploadRestore}
              className="rounded-xl border border-rose-500/50 bg-rose-600 hover:bg-rose-500 px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer shadow-md disabled:opacity-40 flex items-center gap-2"
            >
              {restoreBusy ? (
                <>
                  <div className="inline-block animate-spin text-white text-xs">⏳</div>
                  <span>Restoring Instance State...</span>
                </>
              ) : (
                <span>Confirm &amp; Execute Restore</span>
              )}
            </button>
          </div>
        )}
      </div>

      {/* ────────────────── SECTION 3: AUTOMATED SCHEDULE ────────────────── */}
      <div className="rounded-2xl border border-[#232a3b] bg-[#10131b]/70 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <span>⏰ Automated Rolling Snapshots</span>
              {schedule?.enabled && (
                <span className="rounded bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 text-[10px] font-mono border border-emerald-500/30">
                  Active
                </span>
              )}
            </h3>
            <p className="text-xs text-[#6e778c] mt-0.5">
              Periodically saves instance snapshots to local storage with automated retention pruning.
            </p>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-white cursor-pointer select-none">
            <input
              type="checkbox"
              checked={scheduleEnabled}
              onChange={(e) => setScheduleEnabled(e.target.checked)}
              className="rounded border-[#232a3b] bg-[#0b0d12] text-indigo-600 focus:ring-0"
            />
            <span>Enable Schedule</span>
          </label>
        </div>

        {scheduleEnabled && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#c0c7d6]">Frequency</label>
              <select
                value={scheduleFreq}
                onChange={(e) => setScheduleFreq(e.target.value === 'weekly' ? 'weekly' : 'daily')}
                className="w-full rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none cursor-pointer"
              >
                <option value="daily">Daily (Every 24h)</option>
                <option value="weekly">Weekly (Every 7 days)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#c0c7d6]">Keep Last N Snapshots</label>
              <input
                type="number"
                min={1}
                max={30}
                value={scheduleRetention}
                onChange={(e) => setScheduleRetention(parseInt(e.target.value, 10) || 7)}
                className="w-full rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5 flex flex-col justify-end">
              <label className="flex items-center gap-2 text-xs text-[#c0c7d6] cursor-pointer select-none py-2">
                <input
                  type="checkbox"
                  checked={scheduleAttachments}
                  onChange={(e) => setScheduleAttachments(e.target.checked)}
                  className="rounded border-[#232a3b] bg-[#0b0d12] text-indigo-600 focus:ring-0"
                />
                <span>Include media uploads</span>
              </label>
            </div>
          </div>
        )}

        {schedule?.lastRunAt && (
          <div className="text-[11px] text-[#717b91] flex items-center gap-4 pt-1">
            <span>Last Snapshot: {formatDate(schedule.lastRunAt)}</span>
            {schedule.nextRunAt && <span>Next Snapshot: {formatDate(schedule.nextRunAt)}</span>}
          </div>
        )}

        <div className="pt-1">
          <button
            type="button"
            disabled={scheduleBusy}
            onClick={handleSaveSchedule}
            className="rounded-xl border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/30 px-3.5 py-1.5 text-xs font-semibold text-indigo-200 hover:text-white transition-colors cursor-pointer"
          >
            {scheduleBusy ? 'Saving...' : 'Save Schedule Settings'}
          </button>
        </div>
      </div>

      {/* ────────────────── SECTION 4: LOCAL SNAPSHOTS HISTORY ────────────────── */}
      <div className="rounded-2xl border border-[#232a3b] bg-[#10131b]/70 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <span>🗄️ Local Snapshot History</span>
              <span className="text-xs text-[#717b91]">({backups.length})</span>
            </h3>
            <p className="text-xs text-[#6e778c] mt-0.5">
              Available archives stored locally on disk in <code className="text-indigo-400">.data/backups/</code>
            </p>
          </div>
          <button
            type="button"
            onClick={loadBackupsAndSchedule}
            className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2330] px-2.5 py-1 text-xs text-[#8b95a7] hover:text-white transition-colors cursor-pointer"
          >
            ↻ Refresh
          </button>
        </div>

        {loading ? (
          <div className="py-8 text-center text-xs text-[#6e778c]">Loading local snapshots...</div>
        ) : backups.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#6e778c]">
            No local snapshots found. Create one above or configure automated schedules.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-[#9aa3b5]">
              <thead>
                <tr className="border-b border-[#1f2637] text-[11px] font-semibold text-[#6e778c]">
                  <th className="pb-2.5">Snapshot</th>
                  <th className="pb-2.5">Size</th>
                  <th className="pb-2.5">Encryption</th>
                  <th className="pb-2.5">Created</th>
                  <th className="pb-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#171c28]">
                {backups.map((b) => (
                  <tr key={b.filename} className="hover:bg-[#141924]/60 transition-colors">
                    <td className="py-3 font-mono text-white max-w-[220px] truncate" title={b.filename}>
                      <div className="flex items-center gap-1.5">
                        {b.isPreRestoreRollback && (
                          <span className="rounded bg-amber-500/20 text-amber-300 px-1 py-0.5 text-[9px] font-sans border border-amber-500/30">
                            Rollback
                          </span>
                        )}
                        <span className="truncate">{b.filename}</span>
                      </div>
                    </td>
                    <td className="py-3">{formatBytes(b.sizeBytes)}</td>
                    <td className="py-3">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                          b.encryptionMode === 'passphrase'
                            ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                            : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20'
                        }`}
                      >
                        {b.encryptionMode === 'passphrase' ? 'Passphrase' : 'Secret Sealed'}
                      </span>
                    </td>
                    <td className="py-3 text-[11px] text-[#717b91]">{formatDate(b.createdAt)}</td>
                    <td className="py-3 text-right space-x-2">
                      <a
                        href={`/api/admin/backups/${encodeURIComponent(b.filename)}`}
                        download={b.filename}
                        className="rounded-md border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2330] px-2 py-1 text-[11px] text-white hover:text-indigo-300 transition-colors cursor-pointer inline-block"
                      >
                        Download
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          setLocalRestoreTarget(b);
                          setLocalRestorePassphrase('');
                          setLocalRestoreConfirmPhrase('');
                        }}
                        className="rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-2 py-1 text-[11px] text-amber-200 transition-colors cursor-pointer"
                      >
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBackup(b.filename)}
                        className="rounded-md border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2 py-1 text-[11px] text-rose-300 transition-colors cursor-pointer"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Local Snapshot Restore Confirmation Dialog */}
      {localRestoreTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border-2 border-amber-500/60 bg-[#121620] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between text-white">
              <h4 className="text-sm font-semibold flex items-center gap-2 text-amber-300">
                <span>⚠️ Restore Local Snapshot</span>
              </h4>
              <button
                type="button"
                onClick={() => setLocalRestoreTarget(null)}
                className="text-[#8b95a7] hover:text-white font-bold cursor-pointer"
              >
                ×
              </button>
            </div>

            <p className="text-xs text-[#9aa3b5]">
              You are restoring <code className="text-white font-semibold">{localRestoreTarget.filename}</code>. Current data will be replaced.
            </p>

            {localRestoreTarget.encryptionMode === 'passphrase' && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#c0c7d6]">Recovery Passphrase</label>
                <input
                  type="password"
                  value={localRestorePassphrase}
                  onChange={(e) => setLocalRestorePassphrase(e.target.value)}
                  placeholder="Enter archive recovery passphrase"
                  className="w-full rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2 text-xs text-white placeholder-[#515a6e] focus:border-indigo-500 focus:outline-none"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-medium text-amber-300">Confirmation Phrase</label>
              <input
                type="text"
                value={localRestoreConfirmPhrase}
                onChange={(e) => setLocalRestoreConfirmPhrase(e.target.value)}
                placeholder={`Type RESTORE or "${guildName}"`}
                className="w-full rounded-lg border border-amber-500/40 bg-black/60 px-3 py-1.5 text-xs text-white placeholder-amber-300/30 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setLocalRestoreTarget(null)}
                className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2330] px-3 py-1.5 text-xs text-[#8b95a7] hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoreBusy || !localRestoreConfirmPhrase}
                onClick={handleLocalRestore}
                className="rounded-lg border border-amber-500/60 bg-amber-500/20 hover:bg-amber-500/30 px-4 py-1.5 text-xs font-semibold text-amber-200 hover:text-white transition-colors cursor-pointer disabled:opacity-40"
              >
                {restoreBusy ? 'Restoring...' : 'Confirm Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
