'use client';

import { useEffect, useRef, useState } from 'react';
import {
  AI_PROVIDER_KINDS,
  ALLOWED_IMAGE_MIME_TYPES,
  DEFAULT_GUILD_LIMITS,
  type AiProviderKind,
  type AiToolDescriptor,
  type BotConfigDTO,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { compressImageForUpload, fileToBase64 } from '@/lib/files';
import { useGuildStore } from '@/stores/guild-store';
import { ModalBackdrop } from './modal-backdrop';

const PROVIDER_LABELS: Record<AiProviderKind, { title: string; endpointHint: string; defaultModel: string }> = {
  builtin: {
    title: 'Built-in Sovereign Engine (Zero-Config)',
    endpointHint: 'No external server required',
    defaultModel: 'guildly-smart-v1',
  },
  ollama: {
    title: 'Ollama (Local or LAN Server IP)',
    endpointHint: 'e.g. 192.168.1.50:11434 or http://127.0.0.1:11434',
    defaultModel: 'llama3.2',
  },
  'openai-compatible': {
    title: 'OpenAI / OpenRouter / vLLM / LM Studio',
    endpointHint: 'e.g. https://api.openai.com/v1 or http://192.168.1.50:1234/v1',
    defaultModel: 'gpt-4o-mini',
  },
  anthropic: {
    title: 'Anthropic Claude',
    endpointHint: 'https://api.anthropic.com (optional override)',
    defaultModel: 'claude-3-7-sonnet-latest',
  },
  gemini: {
    title: 'Google Gemini',
    endpointHint: 'https://generativelanguage.googleapis.com (optional override)',
    defaultModel: 'gemini-2.5-flash',
  },
};

export function BotStudioPanel({
  active = true,
  onClose,
  embedded = false,
}: {
  active?: boolean;
  onClose?: () => void;
  embedded?: boolean;
}) {
  const channels = useGuildStore((s) => s.channels);
  const maxAvatarMb =
    useGuildStore((s) => s.guild?.limits?.maxAvatarMb) ?? DEFAULT_GUILD_LIMITS.maxAvatarMb;
  const maxAvatarBytes = maxAvatarMb * 1024 * 1024;
  const maxBannerMb =
    useGuildStore((s) => s.guild?.limits?.maxBannerMb) ?? DEFAULT_GUILD_LIMITS.maxBannerMb;
  const maxBannerBytes = maxBannerMb * 1024 * 1024;
  const eligibleChannelTypes = new Set([
    'TEXT',
    'CANVAS_WIDGET',
    'ANNOUNCEMENT',
    'VOICE_STAGE',
  ]);
  const indexableChannels = channels.filter(
    (c) => c.allowAiAgents !== false && eligibleChannelTypes.has(c.type),
  );
  const aiDisabledChannelCount = channels.filter(
    (c) => c.allowAiAgents === false && eligibleChannelTypes.has(c.type),
  ).length;

  const [bots, setBots] = useState<BotConfigDTO[]>([]);
  const [tools, setTools] = useState<AiToolDescriptor[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Form state
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [provider, setProvider] = useState<AiProviderKind>('builtin');
  const [modelName, setModelName] = useState('guildly-smart-v1');
  const [apiEndpoint, setApiEndpoint] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [enabledTools, setEnabledTools] = useState<string[]>([
    'channel_history',
    'guild_overview',
    'calendar_events',
    'fetch_web_page',
  ]);
  const [memoryIndexingEnabled, setMemoryIndexingEnabled] = useState(false);
  const [indexedChannelIds, setIndexedChannelIds] = useState<string[]>([]);
  const [memoryStats, setMemoryStats] = useState<{
    messageEmbeddings: number;
    canvasEmbeddings: number;
  } | null>(null);
  const [reindexing, setReindexing] = useState(false);
  const [reindexNotice, setReindexNotice] = useState<string | null>(null);
  const [isEnabled, setIsEnabled] = useState(true);
  const [isDefault, setIsDefault] = useState(false);

  // Bot Avatar & Banner state
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [avatarFilePending, setAvatarFilePending] = useState<File | null>(null);
  const botAvatarInputRef = useRef<HTMLInputElement | null>(null);

  const [bannerUrl, setBannerUrl] = useState<string | null>(null);
  const [bannerUploading, setBannerUploading] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerFilePending, setBannerFilePending] = useState<File | null>(null);
  const botBannerInputRef = useRef<HTMLInputElement | null>(null);

  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [probeMessage, setProbeMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [probing, setProbing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  function loadBotIntoForm(bot: BotConfigDTO) {
    setCreating(false);
    setConfirmDelete(false);
    setSelectedBotId(bot.id);
    setUsername(bot.username);
    setDisplayName(bot.displayName);
    setProvider(bot.provider);
    setModelName(bot.modelName);
    setApiEndpoint(bot.apiEndpoint ?? '');
    setApiKey('');
    setSystemPrompt(bot.systemPrompt);
    setEnabledTools(bot.enabledTools);
    setMemoryIndexingEnabled(Boolean(bot.memoryIndexingEnabled));
    setIndexedChannelIds(Array.isArray(bot.indexedChannelIds) ? bot.indexedChannelIds : []);
    setMemoryStats(null);
    setReindexNotice(null);
    setIsEnabled(bot.isEnabled);
    setIsDefault(bot.isDefault);
    setAvatarUrl(bot.avatarUrl ?? null);
    setAvatarUploading(false);
    setAvatarError(null);
    setAvatarFilePending(null);
    setBannerUrl(bot.bannerUrl ?? null);
    setBannerUploading(false);
    setBannerError(null);
    setBannerFilePending(null);
    setDiscoveredModels([]);
    setProbeMessage(null);
    setError(null);

    api
      .get<{ messageEmbeddings: number; canvasEmbeddings: number }>(`/api/bots/${bot.id}/memory/stats`)
      .then((stats) =>
        setMemoryStats({
          messageEmbeddings: stats.messageEmbeddings,
          canvasEmbeddings: stats.canvasEmbeddings,
        }),
      )
      .catch(() => undefined);
  }

  function startNewBot() {
    setCreating(true);
    setSelectedBotId(null);
    setUsername('');
    setDisplayName('');
    setProvider('ollama');
    setModelName('llama3.2');
    setApiEndpoint('http://127.0.0.1:11434');
    setApiKey('');
    setSystemPrompt('You are a helpful AI assistant running inside this Guildly community.');
    setEnabledTools(['channel_history', 'guild_overview', 'calendar_events', 'fetch_web_page']);
    setMemoryIndexingEnabled(false);
    setIndexedChannelIds([]);
    setMemoryStats(null);
    setReindexNotice(null);
    setIsEnabled(true);
    setIsDefault(false);
    setAvatarUrl(null);
    setAvatarUploading(false);
    setAvatarError(null);
    setAvatarFilePending(null);
    setBannerUrl(null);
    setBannerUploading(false);
    setBannerError(null);
    setBannerFilePending(null);
    setDiscoveredModels([]);
    setProbeMessage(null);
    setError(null);
  }

  useEffect(() => {
    if (!active) return;
    api
      .get<{ bots: BotConfigDTO[]; tools: AiToolDescriptor[] }>('/api/bots')
      .then((res) => {
        setBots(res.bots);
        setTools(res.tools);
        if (res.bots[0]) {
          loadBotIntoForm(res.bots[0]);
        }
      })
      .catch(() => undefined);
  }, [active]);

  if (!active) return null;

  const activeBot = bots.find((b) => b.id === selectedBotId) ?? null;

  function toggleTool(name: string) {
    setEnabledTools((prev) =>
      prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name],
    );
  }

  function toggleMemoryIndexing(nextEnabled: boolean) {
    setMemoryIndexingEnabled(nextEnabled);
    if (nextEnabled) {
      setEnabledTools((prev) => (prev.includes('guild_memory') ? prev : [...prev, 'guild_memory']));
      if (indexedChannelIds.length === 0 && indexableChannels.length > 0) {
        const publicDefaults = indexableChannels.filter((c) => !c.isPrivate).map((c) => c.id);
        setIndexedChannelIds(
          publicDefaults.length > 0 ? publicDefaults : indexableChannels.map((c) => c.id),
        );
      }
    }
  }

  function toggleIndexedChannel(channelId: string) {
    setIndexedChannelIds((prev) =>
      prev.includes(channelId) ? prev.filter((id) => id !== channelId) : [...prev, channelId],
    );
  }

  async function handleReindexNow() {
    if (!activeBot || creating) return;
    setReindexing(true);
    setReindexNotice(null);
    setError(null);
    try {
      const res = await api.post<{
        ok: boolean;
        channelsProcessed: number;
        messagesIndexed: number;
        canvasesIndexed: number;
        totalMessageEmbeddings: number;
        totalCanvasEmbeddings: number;
      }>(`/api/bots/${activeBot.id}/memory/reindex`, {
        channelIds: indexedChannelIds,
      });
      setMemoryStats({
        messageEmbeddings: res.totalMessageEmbeddings,
        canvasEmbeddings: res.totalCanvasEmbeddings,
      });
      setReindexNotice(
        res.messagesIndexed === 0 && res.canvasesIndexed === 0
          ? `Channels are up to date (${res.totalMessageEmbeddings} message and ${res.totalCanvasEmbeddings} canvas embeddings indexed).`
          : `Indexed ${res.messagesIndexed} new message(s) and ${res.canvasesIndexed} canvas(es) across ${res.channelsProcessed} channel(s). Total: ${res.totalMessageEmbeddings} messages.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to re-index channels');
    } finally {
      setReindexing(false);
    }
  }

  async function handleAssetFileSelected(kind: 'avatar' | 'banner', file: File) {
    const isBanner = kind === 'banner';
    const maxMb = isBanner ? maxBannerMb : maxAvatarMb;
    const maxBytes = isBanner ? maxBannerBytes : maxAvatarBytes;
    const setErr = isBanner ? setBannerError : setAvatarError;
    const setUploading = isBanner ? setBannerUploading : setAvatarUploading;
    const setUrl = isBanner ? setBannerUrl : setAvatarUrl;
    const setPending = isBanner ? setBannerFilePending : setAvatarFilePending;

    if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.type as (typeof ALLOWED_IMAGE_MIME_TYPES)[number])) {
      setErr('Please select a JPG, PNG, WebP, or GIF image.');
      return;
    }
    if (file.size > maxBytes) {
      setErr(`Image exceeds ${maxMb} MB maximum limit.`);
      return;
    }
    setErr(null);
    setUploading(true);
    try {
      const prepared = await compressImageForUpload(
        file,
        isBanner
          ? { maxWidth: 1600, maxHeight: 640, quality: 0.85 }
          : { maxWidth: 512, maxHeight: 512, quality: 0.86 },
      );
      if (activeBot && !creating) {
        const res = await api.post<{ avatarUrl?: string; bannerUrl?: string; bot: BotConfigDTO | null }>(
          `/api/bots/${activeBot.id}/${kind}`,
          {
            dataBase64: prepared.dataBase64,
            mimeType: prepared.mimeType,
            filename: prepared.filename,
          },
        );
        const uploadedUrl = (isBanner ? res.bannerUrl : res.avatarUrl) ?? null;
        setUrl(uploadedUrl);
        setBots((prev) =>
          prev.map((b) =>
            b.id === activeBot.id
              ? { ...b, ...(isBanner ? { bannerUrl: uploadedUrl } : { avatarUrl: uploadedUrl }) }
              : b,
          ),
        );
      } else {
        setPending(prepared.file);
        setUrl(`data:${prepared.mimeType};base64,${prepared.dataBase64}`);
      }
    } catch (err) {
      setErr(err instanceof ApiError ? err.message : `Failed to upload bot ${kind}`);
    } finally {
      setUploading(false);
    }
  }

  async function handleRemoveAsset(kind: 'avatar' | 'banner') {
    const isBanner = kind === 'banner';
    const setErr = isBanner ? setBannerError : setAvatarError;
    const setUrl = isBanner ? setBannerUrl : setAvatarUrl;
    const setPending = isBanner ? setBannerFilePending : setAvatarFilePending;

    setErr(null);
    setUrl(null);
    setPending(null);
    if (activeBot && !creating) {
      try {
        const patch = isBanner ? { bannerUrl: null } : { avatarUrl: null };
        await api.patch(`/api/bots/${activeBot.id}`, patch);
        setBots((prev) =>
          prev.map((b) => (b.id === activeBot.id ? { ...b, ...patch } : b)),
        );
      } catch (err) {
        setErr(err instanceof ApiError ? err.message : `Failed to remove bot ${kind}`);
      }
    }
  }

  async function handleProbeProvider() {
    setProbing(true);
    setProbeMessage(null);
    try {
      const res = await api.post<{
        ok: boolean;
        normalizedEndpoint: string | null;
        models: string[];
        message: string;
      }>('/api/bots/probe', {
        provider,
        apiEndpoint: apiEndpoint.trim() || null,
        apiKey: apiKey.trim() || undefined,
      });
      if (res.normalizedEndpoint) {
        setApiEndpoint(res.normalizedEndpoint);
      }
      setDiscoveredModels(res.models);
      if (res.models.length > 0 && !res.models.includes(modelName)) {
        setModelName(res.models[0]!);
      }
      setProbeMessage({ ok: res.ok, text: res.message });
    } catch (err) {
      setProbeMessage({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Probe failed',
      });
    } finally {
      setProbing(false);
    }
  }

  async function handleSave() {
    setError(null);
    setBusy(true);
    try {
      if (creating) {
        const res = await api.post<{ bot: BotConfigDTO }>('/api/bots', {
          username: username.trim().toLowerCase(),
          displayName: displayName.trim(),
          avatarUrl: avatarUrl?.startsWith('data:') ? null : avatarUrl,
          bannerUrl: bannerUrl?.startsWith('data:') ? null : bannerUrl,
          provider,
          modelName: modelName.trim(),
          apiEndpoint: apiEndpoint.trim() || null,
          apiKey: apiKey.trim() || undefined,
          systemPrompt,
          enabledTools,
          memoryIndexingEnabled,
          indexedChannelIds,
          isDefault,
        });

        for (const [kind, pendingFile] of [
          ['avatar', avatarFilePending],
          ['banner', bannerFilePending],
        ] as const) {
          if (!pendingFile) continue;
          try {
            const base64 = await fileToBase64(pendingFile);
            const uploadRes = await api.post<{ avatarUrl?: string; bannerUrl?: string }>(
              `/api/bots/${res.bot.id}/${kind}`,
              {
                dataBase64: base64,
                mimeType: pendingFile.type,
                filename: pendingFile.name,
              },
            );
            if (kind === 'avatar' && uploadRes.avatarUrl) res.bot.avatarUrl = uploadRes.avatarUrl;
            if (kind === 'banner' && uploadRes.bannerUrl) res.bot.bannerUrl = uploadRes.bannerUrl;
          } catch {
            // non-fatal
          }
        }

        const refreshed = await api.get<{ bots: BotConfigDTO[]; tools: AiToolDescriptor[] }>(
          '/api/bots',
        );
        setBots(refreshed.bots);
        loadBotIntoForm(res.bot);
      } else if (activeBot) {
        const res = await api.patch<{ bot: BotConfigDTO }>(`/api/bots/${activeBot.id}`, {
          displayName: displayName.trim(),
          avatarUrl: avatarUrl,
          bannerUrl: bannerUrl,
          provider,
          modelName: modelName.trim(),
          apiEndpoint: apiEndpoint.trim() || null,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          systemPrompt,
          enabledTools,
          memoryIndexingEnabled,
          indexedChannelIds,
          isEnabled,
          isDefault,
        });
        const refreshed = await api.get<{ bots: BotConfigDTO[]; tools: AiToolDescriptor[] }>(
          '/api/bots',
        );
        setBots(refreshed.bots);
        loadBotIntoForm(res.bot);
      }
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save bot configuration');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBot() {
    if (!activeBot) return;
    setError(null);
    setBusy(true);
    try {
      await api.del(`/api/bots/${activeBot.id}`);
      const next = bots.filter((b) => b.id !== activeBot.id);
      setBots(next);
      setConfirmDelete(false);
      if (next[0]) loadBotIntoForm(next[0]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete bot');
    } finally {
      setBusy(false);
    }
  }

  const canDeleteActiveBot = Boolean(
    !creating &&
      activeBot &&
      !activeBot.isDefault &&
      bots.some((b) => b.id !== activeBot.id && b.isDefault),
  );
  const providerMeta = PROVIDER_LABELS[provider];

  const content = (
    <div
      className={
        embedded
          ? 'flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden'
          : 'w-full max-w-5xl h-[720px] max-h-[90dvh] rounded-2xl border border-[#232a3b] bg-[#11141c] shadow-2xl flex flex-col md:flex-row overflow-hidden'
      }
      onClick={embedded ? undefined : (e) => e.stopPropagation()}
    >
      {/* Left Bot List */}
      <div className="w-full md:w-56 shrink-0 max-h-36 md:max-h-none border-b md:border-b-0 md:border-r border-[#232a3b] bg-[#0d1017] p-2.5 md:p-3 flex flex-col">
          <div className="flex items-center justify-between mb-2 md:mb-3 px-1 shrink-0">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
              AI Agents
            </span>
            <button
              type="button"
              onClick={startNewBot}
              className="rounded-md bg-purple-600 hover:bg-purple-500 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
            >
              + New Bot
            </button>
          </div>

          <div className="flex-1 flex flex-row md:flex-col gap-1.5 md:gap-1 overflow-x-auto md:overflow-y-auto">
            {bots.map((b) => {
              const isSelected = !creating && b.id === activeBot?.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => loadBotIntoForm(b)}
                  className={`shrink-0 w-44 md:w-full rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-purple-600/20 text-white border border-purple-500/30'
                      : 'text-[#9aa3b5] hover:bg-[#161a24] border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <div className="relative h-7 w-7 rounded-full bg-gradient-to-tr from-purple-700 to-indigo-600 border border-purple-400/50 flex items-center justify-center text-[10px] font-bold text-white overflow-hidden shrink-0">
                      {b.avatarUrl ? (
                        <img src={b.avatarUrl} alt={b.displayName} className="h-full w-full object-cover" />
                      ) : (
                        b.displayName.slice(0, 2).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold truncate">{b.displayName}</span>
                        {b.isDefault && (
                          <span className="rounded bg-purple-500/20 px-1 py-0.5 text-[9px] font-mono text-purple-300">
                            default
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-[#6e778c] font-mono truncate mt-0.5">
                        @{b.username} · {b.provider}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Editor */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="min-h-12 md:h-14 py-2 md:py-0 px-4 sm:px-5 border-b border-[#232a3b] flex items-center justify-between gap-2 shrink-0">
            <div>
              <h2 className="text-sm font-semibold text-white">
                {creating ? 'Create New AI Bot' : `Configure @${activeBot?.username ?? 'bot'}`}
              </h2>
              <p className="text-[11px] text-[#8b95a7]">
                Connect local/LAN Ollama IPs, vLLM, LM Studio, or cloud LLM providers
              </p>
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

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Hidden file inputs for bot avatar & banner */}
            <input
              ref={botAvatarInputRef}
              type="file"
              accept={ALLOWED_IMAGE_MIME_TYPES.join(',')}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleAssetFileSelected('avatar', file);
                e.target.value = '';
              }}
            />
            <input
              ref={botBannerInputRef}
              type="file"
              accept={ALLOWED_IMAGE_MIME_TYPES.join(',')}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleAssetFileSelected('banner', file);
                e.target.value = '';
              }}
            />

            {/* Bot Profile Icon / Avatar */}
            <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3.5 flex items-center gap-4">
              <div className="relative group shrink-0">
                <div className="h-16 w-16 rounded-full bg-gradient-to-tr from-purple-700 via-indigo-600 to-cyan-500 border-2 border-purple-400/70 glow-purple flex items-center justify-center text-lg font-bold text-white overflow-hidden shadow-lg">
                  {avatarUrl ? (
                    <img src={avatarUrl} alt="Bot Avatar" className="h-full w-full object-cover" />
                  ) : displayName ? (
                    displayName.slice(0, 2).toUpperCase()
                  ) : (
                    'AI'
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => botAvatarInputRef.current?.click()}
                  disabled={avatarUploading}
                  title="Change Bot Icon"
                  className="absolute inset-0 rounded-full bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center text-[10px] font-medium text-white transition-opacity cursor-pointer"
                >
                  {avatarUploading ? '⏳' : 'Change'}
                </button>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-white">Bot Profile Icon</span>
                  <span className="text-[10px] text-[#8b95a7]">(Max {maxAvatarMb} MB · JPG, PNG, WebP, GIF)</span>
                </div>
                <p className="text-[11px] text-[#6e778c] mt-0.5">
                  Custom identity icon rendered across member rosters, chat messages, and bot dialogs.
                </p>
                <div className="flex items-center gap-2.5 mt-2">
                  <button
                    type="button"
                    disabled={avatarUploading}
                    onClick={() => botAvatarInputRef.current?.click()}
                    className="rounded-lg border border-purple-500/40 bg-purple-500/15 hover:bg-purple-500/25 px-2.5 py-1 text-xs font-medium text-purple-200 transition-colors cursor-pointer"
                  >
                    {avatarUploading ? 'Uploading…' : avatarUrl ? 'Change Icon' : 'Upload Icon'}
                  </button>
                  {avatarUrl && (
                    <button
                      type="button"
                      disabled={avatarUploading}
                      onClick={() => void handleRemoveAsset('avatar')}
                      className="text-xs text-rose-400 hover:text-rose-300 transition-colors cursor-pointer"
                    >
                      Remove Icon
                    </button>
                  )}
                </div>
                {avatarError && (
                  <div className="text-[11px] text-rose-400 mt-1">{avatarError}</div>
                )}
              </div>
            </div>

            {/* Bot Profile Banner */}
            <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-white">Bot Member Banner</span>
                    <span className="text-[10px] text-[#8b95a7]">(Max {maxBannerMb} MB · JPG, PNG, WebP, GIF)</span>
                  </div>
                  <p className="text-[11px] text-[#6e778c] mt-0.5">
                    Backdrop image displayed on this AI agent&apos;s card in the AI Agents tray.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={bannerUploading}
                    onClick={() => botBannerInputRef.current?.click()}
                    className="rounded-lg border border-purple-500/40 bg-purple-500/15 hover:bg-purple-500/25 px-2.5 py-1 text-xs font-medium text-purple-200 transition-colors cursor-pointer"
                  >
                    {bannerUploading ? 'Uploading…' : bannerUrl ? 'Change Banner' : 'Upload Banner'}
                  </button>
                  {bannerUrl && (
                    <button
                      type="button"
                      disabled={bannerUploading}
                      onClick={() => void handleRemoveAsset('banner')}
                      className="text-xs text-rose-400 hover:text-rose-300 transition-colors cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>

              <div className="relative h-14 w-full rounded-lg border border-[#232a3b] bg-[#070b12] overflow-hidden flex items-center px-3">
                {bannerUrl ? (
                  <>
                    <img src={bannerUrl} alt="Bot Banner" className="absolute inset-0 h-full w-full object-cover" />
                    <div className="absolute inset-0 bg-gradient-to-r from-[#060c16]/85 via-[#081220]/65 to-[#060c16]/40" />
                  </>
                ) : (
                  <span className="text-[11px] text-[#59647a]">No banner configured</span>
                )}
                {bannerUrl && (
                  <span className="relative z-10 text-xs font-semibold text-purple-200 drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">
                    {displayName || username || 'AI Agent'}
                  </span>
                )}
              </div>

              {bannerError && (
                <div className="text-[11px] text-rose-400">{bannerError}</div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs text-[#8b95a7] mb-1">Bot Username (@mention)</label>
                <input
                  type="text"
                  disabled={!creating}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="coder-bot"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] disabled:opacity-50 px-3 py-2 text-xs text-white font-mono focus:border-purple-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-[#8b95a7] mb-1">Display Name</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Coder Assistant"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-purple-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs text-[#8b95a7] mb-1">AI Provider Runtime</label>
                <select
                  value={provider}
                  onChange={(e) => {
                    const next = e.target.value as AiProviderKind;
                    setProvider(next);
                    setModelName(PROVIDER_LABELS[next].defaultModel);
                    if (next === 'ollama' && !apiEndpoint) {
                      setApiEndpoint('http://127.0.0.1:11434');
                    }
                  }}
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-purple-500 focus:outline-none"
                >
                  {AI_PROVIDER_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {PROVIDER_LABELS[k].title}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs text-[#8b95a7] mb-1">Model Name</label>
                <input
                  type="text"
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  placeholder={providerMeta.defaultModel}
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white font-mono focus:border-purple-500 focus:outline-none"
                />
              </div>
            </div>

            {provider !== 'builtin' && (
              <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3.5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
                  <div className="flex-1">
                    <label className="block text-xs text-[#8b95a7] mb-1">
                      Host / LAN IP / Base Endpoint URL
                    </label>
                    <input
                      type="text"
                      value={apiEndpoint}
                      onChange={(e) => setApiEndpoint(e.target.value)}
                      placeholder={providerMeta.endpointHint}
                      className="w-full rounded-lg border border-[#232a3b] bg-[#11141c] px-3 py-2 text-xs text-white font-mono focus:border-purple-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void handleProbeProvider()}
                    className="rounded-lg border border-purple-500/40 bg-purple-500/15 hover:bg-purple-500/25 px-3 py-2 text-xs font-medium text-purple-200 shrink-0 cursor-pointer"
                  >
                    {probing ? 'Probing Host…' : '⚡ Test Host & Fetch Models'}
                  </button>
                </div>

                {probeMessage && (
                  <div
                    className={`rounded-lg px-3 py-1.5 text-[11px] ${
                      probeMessage.ok
                        ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30'
                        : 'bg-amber-500/10 text-amber-300 border border-amber-500/30'
                    }`}
                  >
                    {probeMessage.text}
                  </div>
                )}

                {discoveredModels.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[#8b95a7]">Discovered models:</span>
                    {discoveredModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setModelName(m)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-mono cursor-pointer ${
                          modelName === m
                            ? 'bg-purple-600 text-white'
                            : 'bg-[#161a24] text-[#9aa3b5] hover:text-white'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs text-[#8b95a7]">
                      API Key (AES-256-GCM Encrypted at Rest — optional for Ollama)
                    </label>
                    {activeBot?.hasApiKey && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        Encrypted Key Stored ✓
                      </span>
                    )}
                  </div>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      activeBot?.hasApiKey
                        ? 'Leave blank to keep existing key, or enter a new key to rotate…'
                        : 'sk-... (optional for local/LAN servers)'
                    }
                    className="w-full rounded-lg border border-[#232a3b] bg-[#11141c] px-3 py-2 text-xs text-white font-mono focus:border-purple-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs text-[#8b95a7] mb-1">System Prompt</label>
              <textarea
                rows={3}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-purple-500 focus:outline-none"
              />
            </div>

            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7] mb-1.5">
                Enabled AI Agent Tools
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {tools.map((t) => {
                  const checked = enabledTools.includes(t.name);
                  return (
                    <label
                      key={t.name}
                      className={`flex items-start gap-2 rounded-xl border p-2.5 cursor-pointer ${
                        checked
                          ? 'border-purple-500/40 bg-purple-500/10'
                          : 'border-[#232a3b] bg-[#0b0d12]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTool(t.name)}
                        className="mt-0.5 accent-purple-500"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white">{t.label}</div>
                        <div className="text-[10px] text-[#8b95a7] leading-snug">{t.description}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Long-Term Semantic Memory Indexing */}
            <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-white">Memory Indexing</span>
                    <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-mono text-cyan-300">
                      PostgreSQL · Ollama Embeddings
                    </span>
                  </div>
                  <p className="text-[11px] text-[#8b95a7] mt-0.5">
                    Vectorize messages (including announcements and stage channel chats) and project canvases in selected channels so the agent can recall historical context via <code className="font-mono text-purple-300">guild_memory</code>.
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={memoryIndexingEnabled}
                  onClick={() => toggleMemoryIndexing(!memoryIndexingEnabled)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                    memoryIndexingEnabled
                      ? 'border-purple-400 bg-purple-600'
                      : 'border-[#2d364c] bg-[#161a24]'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      memoryIndexingEnabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              {memoryIndexingEnabled && (
                <div className="space-y-2.5 pt-2 border-t border-[#1c2231]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#9aa3b5]">
                      Indexed Channels ({indexedChannelIds.length} of {indexableChannels.length} selected)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setIndexedChannelIds(indexableChannels.map((c) => c.id))}
                        className="text-[11px] text-purple-300 hover:text-purple-200 cursor-pointer"
                      >
                        Select All
                      </button>
                      <span className="text-[#374151]">·</span>
                      <button
                        type="button"
                        onClick={() => setIndexedChannelIds([])}
                        className="text-[11px] text-[#8b95a7] hover:text-white cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {indexableChannels.length === 0 ? (
                    <div className="text-[11px] text-[#6e778c]">
                      No indexable channels available in the current snapshot.
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-48 overflow-y-auto pr-1">
                      {indexableChannels.map((ch) => {
                        const selected = indexedChannelIds.includes(ch.id);
                        const glyph =
                          ch.type === 'CANVAS_WIDGET'
                            ? '✦'
                            : ch.type === 'ANNOUNCEMENT'
                              ? '📣'
                              : ch.type === 'VOICE_STAGE'
                                ? '🔊'
                                : '#';
                        const channelTitle =
                          ch.type === 'VOICE_STAGE'
                            ? `${ch.name} (Stage channel chat)`
                            : ch.type === 'ANNOUNCEMENT'
                              ? `${ch.name} (Announcement channel)`
                              : ch.name;
                        return (
                          <label
                            key={ch.id}
                            title={channelTitle}
                            className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer transition-colors ${
                              selected
                                ? 'border-cyan-500/40 bg-cyan-500/10 text-white'
                                : 'border-[#232a3b] bg-[#11141c] text-[#8b95a7] hover:text-white'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() => toggleIndexedChannel(ch.id)}
                              className="accent-cyan-400"
                            />
                            <span className="truncate font-mono text-[11px]">
                              {glyph} {ch.name}
                            </span>
                            {ch.isPrivate && (
                              <span className="ml-auto text-[10px] text-amber-400" title="Private channel (still respects user RBAC)">
                                🔒
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {aiDisabledChannelCount > 0 && (
                    <div className="text-[10px] text-[#6e778c]">
                      {aiDisabledChannelCount} channel{aiDisabledChannelCount === 1 ? '' : 's'} hidden because{' '}
                      <span className="text-[#9aa3b5]">Allow AI Agents</span> is disabled in Channel Options.
                    </div>
                  )}

                  {!creating && activeBot && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-[#8b95a7]">
                        {memoryStats
                          ? `${memoryStats.messageEmbeddings} messages · ${memoryStats.canvasEmbeddings} canvases indexed`
                          : 'Embeddings are generated asynchronously via Ollama'}
                      </span>
                      <button
                        type="button"
                        disabled={reindexing || indexedChannelIds.length === 0}
                        onClick={() => void handleReindexNow()}
                        className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition-colors cursor-pointer"
                      >
                        {reindexing ? 'Indexing…' : '↻ Index Selected Channels'}
                      </button>
                    </div>
                  )}

                  {reindexNotice && (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-300">
                      {reindexNotice}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-5 pt-1">
              <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                  className="accent-purple-500"
                />
                <span>Use as guild default bot</span>
              </label>
              {!creating && (
                <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isEnabled}
                    onChange={(e) => setIsEnabled(e.target.checked)}
                    className="accent-purple-500"
                  />
                  <span>Bot Enabled</span>
                </label>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className="border-t border-[#232a3b] bg-[#0d1017] px-5 py-3 flex items-center justify-between">
            <div>
              {!creating && activeBot && canDeleteActiveBot && !confirmDelete && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-300 cursor-pointer"
                >
                  Delete Bot
                </button>
              )}
              {!creating && activeBot && canDeleteActiveBot && confirmDelete && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-rose-300">Delete @{activeBot.username}?</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDeleteBot()}
                    className="rounded-lg bg-rose-600 hover:bg-rose-500 px-2.5 py-1 text-xs font-medium text-white cursor-pointer"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1 text-xs text-[#9aa3b5] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}
              {!creating && activeBot && !canDeleteActiveBot && (
                <span className="text-[11px] text-[#6e778c]">
                  Set another bot as default first to delete @{activeBot.username}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              {savedNotice && <span className="text-xs text-emerald-400">Saved ✓</span>}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSave()}
                className="rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                {busy ? 'Saving…' : creating ? 'Create AI Bot' : 'Save Bot Changes'}
              </button>
            </div>
          </div>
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

export function BotStudioModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <BotStudioPanel active={open} onClose={onClose} embedded={false} />;
}
