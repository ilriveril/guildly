'use client';

import { useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { ModalBackdrop } from './modal-backdrop';

interface CreatedInvite {
  code: string;
  url: string;
  maxUses: number | null;
  expiresAt: string | null;
}

export function InviteModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [maxUses, setMaxUses] = useState<string>('10');
  const [expiresInHours, setExpiresInHours] = useState<string>('24');
  const [invite, setInvite] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState<'code' | 'url' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  async function generate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<CreatedInvite>('/api/invites', {
        maxUses: maxUses ? Number(maxUses) : null,
        expiresInHours: expiresInHours ? Number(expiresInHours) : null,
      });
      setInvite(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create invite');
    } finally {
      setBusy(false);
    }
  }

  function copy(value: string, kind: 'code' | 'url') {
    void navigator.clipboard.writeText(value);
    setCopied(kind);
    setTimeout(() => setCopied(null), 2000);
  }

  const inviteUrl = invite
    ? typeof window !== 'undefined'
      ? `${window.location.origin}/register?invite=${encodeURIComponent(invite.code)}`
      : invite.url
    : '';

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[#232a3b] bg-[#11141c] p-6 sm:p-7 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-white">Create Signed Invite Token</h3>
          <button
            onClick={onClose}
            className="text-[#8b95a7] hover:text-white text-base cursor-pointer p-1 rounded-md hover:bg-[#1a202c]"
          >
            ✕
          </button>
        </div>

        <p className="text-sm text-[#8b95a7] mb-5 leading-relaxed">
          Invites are HMAC-SHA256 signed with your instance key so tampered tokens are rejected before touching the
          database.
        </p>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={generate} className="space-y-4">
          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-sm font-medium text-[#c2c9d6] mb-1.5">Max Uses</label>
              <select
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value="1">1 use</option>
                <option value="5">5 uses</option>
                <option value="10">10 uses</option>
                <option value="50">50 uses</option>
                <option value="">Unlimited</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-[#c2c9d6] mb-1.5">Expires After</label>
              <select
                value={expiresInHours}
                onChange={(e) => setExpiresInHours(e.target.value)}
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value="1">1 hour</option>
                <option value="24">24 hours</option>
                <option value="168">7 days</option>
                <option value="">Never</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer"
          >
            {busy ? 'Signing token…' : 'Generate Signed Invite'}
          </button>
        </form>

        {invite && (
          <div className="mt-5 space-y-4 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4">
            <div>
              <div className="flex items-center justify-between text-xs sm:text-sm font-medium text-[#c2c9d6] mb-1.5">
                <span>Invite Token (Key)</span>
                <button
                  type="button"
                  onClick={() => copy(invite.code, 'code')}
                  className="text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer text-xs sm:text-sm"
                >
                  {copied === 'code' ? '✓ Copied!' : 'Copy token'}
                </button>
              </div>
              <code className="selectable block select-all break-all rounded bg-[#161a24] px-3 py-2.5 font-mono text-sm text-emerald-300">
                {invite.code}
              </code>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs sm:text-sm font-medium text-[#c2c9d6] mb-1.5">
                <span>Direct Registration Link</span>
                <button
                  type="button"
                  onClick={() => copy(inviteUrl, 'url')}
                  className="text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer text-xs sm:text-sm"
                >
                  {copied === 'url' ? '✓ Copied!' : 'Copy URL'}
                </button>
              </div>
              <code className="selectable block select-all break-all rounded bg-[#161a24] px-3 py-2.5 font-mono text-xs sm:text-sm text-[#e6e9f0] leading-relaxed">
                {inviteUrl}
              </code>
            </div>
          </div>
        )}
      </div>
    </ModalBackdrop>
  );
}
