'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { InstanceInfo, PasswordResetVerifyDTO } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';

type VerifyState =
  | { status: 'loading' }
  | { status: 'invalid'; message: string }
  | {
      status: 'valid';
      token: string;
      username: string;
      displayName: string;
      clearTotp: boolean;
      expiresAt: string;
    };

export default function ResetPasswordPage() {
  const router = useRouter();
  const [instance, setInstance] = useState<InstanceInfo | null>(null);
  const [verify, setVerify] = useState<VerifyState>({ status: 'loading' });
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;

    api
      .get<InstanceInfo>('/api/instance')
      .then((info) => {
        if (!cancelled) setInstance(info);
      })
      .catch(() => undefined);

    const token =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('token')?.trim() ?? ''
        : '';

    if (!token) {
      queueMicrotask(() => {
        if (!cancelled) {
          setVerify({
            status: 'invalid',
            message: 'This password reset link is missing its token. Ask an administrator for a new link.',
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    api
      .get<PasswordResetVerifyDTO>(`/api/auth/reset-password/verify?token=${encodeURIComponent(token)}`)
      .then((res) => {
        if (cancelled) return;
        if (!res.valid || !res.username || !res.expiresAt) {
          setVerify({
            status: 'invalid',
            message: 'This password reset link is invalid, already used, or has expired.',
          });
          return;
        }
        setVerify({
          status: 'valid',
          token,
          username: res.username,
          displayName: res.displayName ?? res.username,
          clearTotp: Boolean(res.clearTotp),
          expiresAt: res.expiresAt,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setVerify({
          status: 'invalid',
          message:
            err instanceof ApiError
              ? err.message
              : 'Unable to verify this reset link. Please try again.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (verify.status !== 'valid') return;
    setError(null);

    if (newPassword.length < 10) {
      setError('Password must be at least 10 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post<{ ok: boolean; username: string; clearedTotp: boolean }>(
        '/api/auth/reset-password',
        {
          token: verify.token,
          newPassword,
        },
      );
      const params = new URLSearchParams({ reset: '1', username: res.username });
      if (res.clearedTotp) params.set('totpCleared', '1');
      router.replace(`/login?${params.toString()}`);
    } catch (err) {
      if (err instanceof ApiError) {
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

        <h2 className="text-base font-medium text-white mb-1">Reset your password</h2>

        {verify.status === 'loading' && (
          <div className="py-8 text-center text-xs text-[#9ca6ba]">
            Verifying one-time reset link…
          </div>
        )}

        {verify.status === 'invalid' && (
          <div className="mt-4 space-y-4">
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-3 text-xs text-rose-300">
              {verify.message}
            </div>
            <Link
              href="/login"
              className="block w-full text-center rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-sm font-medium text-white transition-colors"
            >
              Back to Sign In
            </Link>
          </div>
        )}

        {verify.status === 'valid' && (
          <>
            <p className="text-xs text-[#9ca6ba] mb-5">
              Choose a new password for{' '}
              <span className="text-white font-medium">{verify.displayName}</span>{' '}
              <span className="text-indigo-300 font-mono">@{verify.username}</span>. All existing
              sessions will be signed out.
            </p>

            {verify.clearTotp && (
              <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                Two-factor authentication (2FA) will also be disabled when you save your new password.
                You can re-enable 2FA in settings after signing in.
              </div>
            )}

            {error && (
              <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
                {error}
              </div>
            )}

            <form onSubmit={onSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">
                  New Password
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={128}
                  autoFocus
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 10 characters"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9ca6ba] mb-1.5">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={128}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white placeholder-[#7b869e] focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-white transition-colors cursor-pointer"
              >
                {submitting ? 'Updating password…' : 'Set New Password'}
              </button>
            </form>

            <p className="mt-4 text-[11px] text-[#7b869e] text-center">
              Link expires {new Date(verify.expiresAt).toLocaleString()}
            </p>
          </>
        )}

        <div className="mt-6 pt-5 border-t border-[#232a3b] flex items-center justify-between text-xs text-[#9ca6ba]">
          <span>Remembered your password?</span>
          <Link href="/login" className="text-indigo-400 hover:text-indigo-300 font-medium">
            Sign in →
          </Link>
        </div>
      </div>
    </main>
  );
}
