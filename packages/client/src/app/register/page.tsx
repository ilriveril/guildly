'use client';

import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { MAX_BACKUP_UPLOAD_MB, type InstanceInfo, type SelfUser } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { fileToBase64 } from '@/lib/files';

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialInvite = searchParams.get('invite') ?? '';

  const [instance, setInstance] = useState<InstanceInfo | null>(null);
  const [mode, setMode] = useState<'create' | 'restore'>('create');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(initialInvite);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Bootstrap restore state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<InstanceInfo>('/api/instance')
      .then(setInstance)
      .catch(() => undefined);
  }, []);

  const isBootstrap = instance?.needsSetup === true;
  const requiresInvite = !isBootstrap && instance?.registration === 'invite';
  const passwordsMismatch = confirmPassword.length > 0 && password !== confirmPassword;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await api.post<{ user: SelfUser }>('/api/auth/register', {
        username: username.trim().toLowerCase(),
        displayName: displayName.trim() || username.trim(),
        password,
        ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
      });
      router.replace('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed');
      setSubmitting(false);
    }
  }

  async function onRestoreSubmit(e: FormEvent) {
    e.preventDefault();
    if (!restoreFile) {
      setError('Please select a .guildly backup archive file.');
      return;
    }
    setError(null);
    setRestoring(true);
    setRestoreProgress('Reading backup archive…');
    try {
      const archiveBase64 = await fileToBase64(restoreFile);
      setRestoreProgress('Decrypting vault envelope & restoring database…');
      await api.post<{ success: boolean; guildName: string }>('/api/instance/restore-upload', {
        archiveBase64,
        passphrase: restorePassphrase.trim() || undefined,
      });
      router.replace('/login?restored=true');
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Disaster recovery restore failed.');
      setRestoring(false);
      setRestoreProgress(null);
    }
  }

  return (
    <div className="my-auto mx-auto w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 sm:p-8 shadow-2xl">
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 font-bold text-lg">
          G
        </div>
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">
            {instance?.guildName ?? 'Guildly'}
          </h1>
          <p className="text-xs text-[#9ca6ba]">
            {isBootstrap ? 'Initial Instance Owner Setup' : 'Join Sovereign Instance'}
          </p>
        </div>
      </div>

      {isBootstrap && (
        <div className="flex rounded-xl bg-[#0b0d12] p-1 border border-[#232a3b] mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('create');
              setError(null);
            }}
            className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
              mode === 'create'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-[#9ca6ba] hover:text-white'
            }`}
          >
            ✨ Create New Guild
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('restore');
              setError(null);
            }}
            className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
              mode === 'restore'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-[#9ca6ba] hover:text-white'
            }`}
          >
            📦 Restore from Backup
          </button>
        </div>
      )}

      {isBootstrap && mode === 'create' && (
        <div className="mb-5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3.5 py-2.5 text-xs text-indigo-200">
          Welcome! No accounts exist yet. The first account you register will become the{' '}
          <strong className="font-semibold text-white">Instance Owner &amp; Administrator</strong>.
        </div>
      )}

      {isBootstrap && mode === 'restore' && (
        <div className="mb-5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3.5 py-2.5 text-xs text-indigo-200">
          Restore an existing Guildly sovereign backup archive. All channels, messages, members, and uploaded media will be loaded directly into this instance.
        </div>
      )}

      {error && (
        <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {mode === 'create' ? (
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">Username</label>
              <input
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                placeholder="alex"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">Display Name</label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Alex Rivera"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">
              Password <span className="text-[#8f9bb0]">(min 10 chars, Argon2id hashed)</span>
            </label>
            <input
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
              className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">
              Confirm Password
            </label>
            <input
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your password"
              aria-invalid={passwordsMismatch}
              className={`w-full rounded-lg border bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white placeholder-[#7b869e] focus:outline-none ${
                passwordsMismatch
                  ? 'border-rose-500/60 focus:border-rose-500'
                  : 'border-[#232a3b] focus:border-indigo-500'
              }`}
            />
            {passwordsMismatch && (
              <p className="mt-1.5 text-xs text-rose-400">Passwords do not match.</p>
            )}
          </div>

          {!isBootstrap && (
            <div>
              <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">
                Signed Invite Token {requiresInvite ? '(Required)' : '(Optional)'}
              </label>
              <input
                type="text"
                required={requiresInvite}
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="Paste invite code (e.g. xK9p...)"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm font-mono text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-white transition-colors cursor-pointer"
          >
            {submitting
              ? 'Creating account…'
              : isBootstrap
                ? 'Claim Instance & Enter Guild'
                : 'Create Account'}
          </button>
        </form>
      ) : (
        <form onSubmit={onRestoreSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">
              Backup Archive File (.guildly)
            </label>
            <input
              type="file"
              ref={fileInputRef}
              accept=".guildly,.tar.gz"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setRestoreFile(f);
              }}
            />
            {restoreFile ? (
              <div className="flex items-center justify-between rounded-lg border border-indigo-500/40 bg-indigo-950/20 p-3">
                <div className="truncate pr-2">
                  <p className="text-xs font-medium text-white truncate">{restoreFile.name}</p>
                  <p className="text-[11px] text-[#9ca6ba]">
                    {(restoreFile.size / (1024 * 1024)).toFixed(2)} MB
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setRestoreFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  className="rounded px-2 py-1 text-xs text-[#9ca6ba] hover:text-rose-400 cursor-pointer"
                >
                  Change
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full rounded-lg border border-dashed border-[#232a3b] bg-[#0b0d12] p-5 text-center hover:border-indigo-500/60 transition-colors cursor-pointer"
              >
                <div className="text-2xl mb-1">📦</div>
                <p className="text-xs font-medium text-white">Click to select backup archive</p>
                <p className="text-[11px] text-[#9ca6ba] mt-0.5">
                  Accepts .guildly encrypted archives (default max {MAX_BACKUP_UPLOAD_MB} MB)
                </p>
              </button>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">
              Recovery Passphrase <span className="text-[#8f9bb0]">(Argon2id + AES-256-GCM)</span>
            </label>
            <input
              type="password"
              value={restorePassphrase}
              onChange={(e) => setRestorePassphrase(e.target.value)}
              placeholder="Enter recovery passphrase"
              className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={restoring || !restoreFile}
            className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-white transition-colors cursor-pointer flex items-center justify-center gap-2"
          >
            {restoring ? (
              <>
                <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                <span>{restoreProgress ?? 'Restoring…'}</span>
              </>
            ) : (
              'Decrypt & Restore Sovereign Guild'
            )}
          </button>
        </form>
      )}

      <div className="mt-6 pt-5 border-t border-[#232a3b] flex items-center justify-between text-xs text-[#9ca6ba]">
        <span>Already a member?</span>
        <Link href="/login" className="text-indigo-400 hover:text-indigo-300 font-medium">
          Sign in →
        </Link>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <main className="h-full min-h-dvh md:min-h-screen flex flex-col bg-[#0b0d12] px-4 py-6 overflow-y-auto">
      <Suspense
        fallback={
          <div className="my-auto mx-auto w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 sm:p-8 text-xs text-[#9ca6ba]">
            Loading instance details…
          </div>
        }
      >
        <RegisterForm />
      </Suspense>
    </main>
  );
}
