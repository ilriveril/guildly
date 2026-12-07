'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { InstanceInfo, SelfUser } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter();
  const [instance, setInstance] = useState<InstanceInfo | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpRequired, setTotpRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search);
      if (p.get('restored')) {
        queueMicrotask(() => {
          if (!cancelled) {
            setRestoredNotice('Sovereign instance restored successfully! Sign in to access your restored guild.');
          }
        });
      }
      if (p.get('reset')) {
        const prefillUser = p.get('username')?.trim() ?? '';
        const totpCleared = p.get('totpCleared') === '1';
        queueMicrotask(() => {
          if (!cancelled) {
            if (prefillUser) setUsername(prefillUser);
            setResetNotice(
              totpCleared
                ? 'Password updated and 2FA disabled. Sign in with your new password.'
                : 'Password updated successfully! Sign in with your new password.',
            );
          }
        });
      }
    }
    api
      .get<InstanceInfo>('/api/instance')
      .then((info) => {
        if (cancelled) return;
        setInstance(info);
        if (info.needsSetup) router.replace('/register');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.post<{ user?: SelfUser; totpRequired?: boolean }>('/api/auth/login', {
        username: username.trim().toLowerCase(),
        password,
        ...(totpRequired && totpCode ? { totpCode: totpCode.trim() } : {}),
      });
      if (res.totpRequired && !res.user) {
        setTotpRequired(true);
        setSubmitting(false);
        return;
      }
      setSubmitting(false);
      router.replace('/');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.body.totpRequired) setTotpRequired(true);
        setError(err.message);
      } else {
        setError('Unable to reach the Guildly server');
      }
      setSubmitting(false);
    }
  }

  return (
    <main className="h-full min-h-dvh md:min-h-screen flex flex-col bg-[#0b0d12] px-4 py-6 overflow-y-auto">
      <div className="my-auto mx-auto w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 sm:p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 font-bold text-lg">
            G
          </div>
          <div>
            <h1 className="text-xl font-semibold text-white tracking-tight">
              {instance?.guildName ?? 'Guildly'}
            </h1>
            <p className="text-xs text-[#9ca6ba]">Sovereign Self-Hosted Instance</p>
          </div>
        </div>

        <h2 className="text-base font-medium text-white mb-1">
          {totpRequired ? 'Two-Factor Authentication' : 'Sign in to your account'}
        </h2>
        <p className="text-xs text-[#9ca6ba] mb-6">
          {totpRequired
            ? 'Enter the 6-digit verification code from your authenticator app.'
            : 'Protected with Argon2id & end-to-end TLS session tokens.'}
        </p>

        {restoredNotice && (
          <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
            {restoredNotice}
          </div>
        )}

        {resetNotice && (
          <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
            {resetNotice}
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-4">
          {!totpRequired ? (
            <>
              <div>
                <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">Username</label>
                <input
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="username"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">Password</label>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">6-Digit TOTP Code</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                autoFocus
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                placeholder="000000"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-center font-mono text-lg tracking-[0.4em] text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-white transition-colors cursor-pointer"
          >
            {submitting ? 'Verifying…' : totpRequired ? 'Verify & Sign In' : 'Sign In'}
          </button>
        </form>

        {!totpRequired && (
          <p className="mt-4 text-center text-[11px] text-[#7b869e]">
            Forgot your password? Ask your guild owner or an administrator for a one-time reset link.
          </p>
        )}

        <div className="mt-6 pt-5 border-t border-[#232a3b] flex items-center justify-between text-xs text-[#9ca6ba]">
          <span>Have an invite token?</span>
          <Link href="/register" className="text-indigo-400 hover:text-indigo-300 font-medium">
            Create an account →
          </Link>
        </div>
      </div>
    </main>
  );
}
