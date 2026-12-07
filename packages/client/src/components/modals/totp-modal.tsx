'use client';

import { useState, type FormEvent } from 'react';
import type { SelfUser } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

interface Provisioning {
  otpauthUrl: string;
  qrDataUrl: string;
  secret: string;
}

export function TotpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const self = useGuildStore((s) => s.self);
  const setSelf = useGuildStore((s) => s.setSelf);

  const [provisioning, setProvisioning] = useState<Provisioning | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open || !self) return null;

  async function startSetup() {
    setError(null);
    setBusy(true);
    try {
      const data = await api.post<Provisioning>('/api/auth/totp/setup');
      setProvisioning(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to initialize 2FA');
    } finally {
      setBusy(false);
    }
  }

  async function confirmEnable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<{ user: SelfUser }>('/api/auth/totp/enable', { code: code.trim() });
      setSelf(res.user);
      setProvisioning(null);
      setCode('');
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDisable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<{ user: SelfUser }>('/api/auth/totp/disable', {
        code: code.trim(),
        password,
      });
      setSelf(res.user);
      setCode('');
      setPassword('');
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not disable 2FA');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-semibold text-white">Two-Factor Authentication (TOTP)</h3>
          <button onClick={onClose} className="text-[#8b95a7] hover:text-white text-sm cursor-pointer">
            ✕
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {self.totpEnabled ? (
          <form onSubmit={confirmDisable} className="space-y-4">
            <p className="text-xs text-[#8b95a7]">
              TOTP 2FA is <span className="text-emerald-400 font-medium">enabled</span> on your account. Enter your
              password and current 6-digit code to disable it.
            </p>
            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">6-Digit Authenticator Code</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 font-mono text-sm tracking-widest text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
            >
              {busy ? 'Disabling…' : 'Disable Two-Factor Authentication'}
            </button>
          </form>
        ) : !provisioning ? (
          <div className="space-y-4">
            <p className="text-xs text-[#8b95a7] leading-relaxed">
              Protect your account with an RFC 6238 TOTP authenticator app (Aegis, Ente Auth, 1Password, Bitwarden).
              Secrets are encrypted at rest with AES-256-GCM.
            </p>
            <button
              type="button"
              onClick={startSetup}
              disabled={busy}
              className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2.5 text-xs font-medium text-white cursor-pointer"
            >
              {busy ? 'Generating key…' : 'Generate Authenticator Key'}
            </button>
          </div>
        ) : (
          <form onSubmit={confirmEnable} className="space-y-4">
            <div className="flex flex-col items-center gap-3 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={provisioning.qrDataUrl} alt="TOTP QR Code" className="h-44 w-44 rounded-lg bg-white p-2" />
              <div className="text-center">
                <p className="text-[11px] text-[#8b95a7] mb-1">Manual setup key</p>
                <code className="selectable rounded bg-[#161a24] px-2 py-1 text-xs font-mono text-indigo-300">
                  {provisioning.secret}
                </code>
              </div>
            </div>
            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">Enter 6-digit code to activate</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                placeholder="000000"
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-center font-mono text-base tracking-[0.35em] text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2.5 text-xs font-medium text-white cursor-pointer"
            >
              {busy ? 'Verifying…' : 'Enable 2FA'}
            </button>
          </form>
        )}
      </div>
    </ModalBackdrop>
  );
}
