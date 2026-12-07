'use client';

import { useEffect, useState } from 'react';
import type { WebhookDTO } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

export function WebhooksPanel({
  active = true,
  onClose,
  embedded = false,
}: {
  active?: boolean;
  onClose?: () => void;
  embedded?: boolean;
}) {
  const channels = useGuildStore((s) => s.channels);
  const textChannels = channels.filter((c) => c.type !== 'DM' && c.type !== 'GROUP_DM');

  const [webhooks, setWebhooks] = useState<WebhookDTO[]>([]);
  const [name, setName] = useState('');
  const [channelId, setChannelId] = useState('');
  const [createdSecretUrl, setCreatedSecretUrl] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    api
      .get<{ webhooks: WebhookDTO[] }>('/api/webhooks')
      .then((res) => setWebhooks(res.webhooks))
      .catch(() => undefined);
  }, [active]);

  if (!active) return null;

  const selectedChannelId = channelId || textChannels[0]?.id || '';

  async function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !selectedChannelId) return;
    setError(null);
    setNotice(null);
    setBusyId('create');
    try {
      const res = await api.post<{ webhook: WebhookDTO; token: string; path: string }>(
        '/api/webhooks',
        {
          name: name.trim(),
          channelId: selectedChannelId,
        },
      );
      setWebhooks((prev) => [res.webhook, ...prev]);
      setName('');
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setCreatedSecretUrl(`${origin}${res.path}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create webhook');
    } finally {
      setBusyId(null);
    }
  }

  async function handleTestWebhook(webhookId: string) {
    setError(null);
    setNotice(null);
    setBusyId(webhookId);
    try {
      await api.post(`/api/webhooks/${webhookId}/test`);
      setNotice('Test event card delivered to channel ✓');
      setTimeout(() => setNotice(null), 2500);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Test delivery failed');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteWebhook(webhookId: string) {
    setError(null);
    setBusyId(webhookId);
    try {
      await api.del(`/api/webhooks/${webhookId}`);
      setWebhooks((prev) => prev.filter((w) => w.id !== webhookId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete webhook');
    } finally {
      setBusyId(null);
    }
  }

  const body = (
    <div
      className={
        embedded
          ? 'flex-1 overflow-y-auto p-5 space-y-4'
          : 'w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-2xl border border-[#232a3b] bg-[#11141c] p-4 sm:p-5 shadow-2xl space-y-4'
      }
      onClick={embedded ? undefined : (e) => e.stopPropagation()}
    >
      {!embedded && (
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-white">Incoming Webhooks Studio</h2>
            <p className="text-xs text-[#8b95a7]">
              Pipe external events (GitHub, CI/CD, Uptime Kuma, Home Assistant) into any channel
            </p>
          </div>
          {onClose && (
            <button onClick={onClose} className="text-[#8b95a7] hover:text-white text-sm cursor-pointer">
              ✕
            </button>
          )}
        </div>
      )}
      {embedded && (
        <p className="text-xs text-[#8b95a7]">
          Pipe external events (GitHub, CI/CD, Uptime Kuma, Home Assistant) into any channel.
        </p>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateWebhook(e)}
        className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3"
      >
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Webhook name (e.g. GitHub CI)"
          className="rounded-lg border border-[#232a3b] bg-[#11141c] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
        />
        <select
          value={selectedChannelId}
          onChange={(e) => setChannelId(e.target.value)}
          className="rounded-lg border border-[#232a3b] bg-[#11141c] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
        >
          {textChannels.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.name}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={busyId === 'create' || !name.trim()}
          className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 py-2 text-xs font-medium text-white cursor-pointer"
        >
          + Create Webhook
        </button>
      </form>

      {createdSecretUrl && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-300">
              Secret Webhook URL (Copy now — shown once)
            </span>
            <button
              type="button"
              onClick={() => void navigator.clipboard?.writeText(createdSecretUrl)}
              className="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-0.5 text-[11px] text-white cursor-pointer"
            >
              Copy URL
            </button>
          </div>
          <div className="rounded bg-[#090b10] p-2 font-mono text-[11px] text-emerald-200 break-all">
            {createdSecretUrl}
          </div>
        </div>
      )}

      <div className={embedded ? 'space-y-2' : 'max-h-64 overflow-y-auto space-y-2'}>
        {webhooks.length === 0 ? (
          <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-6 text-center text-xs text-[#6e778c]">
            No incoming webhooks configured yet.
          </div>
        ) : (
          webhooks.map((w) => (
            <div
              key={w.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-white">{w.name}</span>
                  <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300">
                    #{w.channelName}
                  </span>
                </div>
                <div className="text-[10px] text-[#6e778c] font-mono mt-0.5">
                  Token prefix: {w.tokenPrefix}…
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busyId === w.id}
                  onClick={() => void handleTestWebhook(w.id)}
                  className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 px-2.5 py-1 text-xs text-indigo-200 cursor-pointer"
                >
                  ⚡ Send Test Event
                </button>
                <button
                  type="button"
                  disabled={busyId === w.id}
                  onClick={() => void handleDeleteWebhook(w.id)}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-xs text-rose-300 cursor-pointer"
                >
                  Revoke
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2.5 sm:p-4"
      onClose={() => onClose?.()}
    >
      {body}
    </ModalBackdrop>
  );
}

export function WebhooksModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <WebhooksPanel active={open} onClose={onClose} embedded={false} />;
}
