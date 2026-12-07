'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import type { ChannelDTO, GuildSnapshot, InstanceInfo, PublicUser } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { GatewayClient, resolveGatewayUrl } from '@/lib/gateway';
import { clearServiceWorkerCaches } from '@/lib/pwa';
import { useGuildStore } from '@/stores/guild-store';
import { Sidebar } from '@/components/layout/sidebar';
import { ChatStream } from '@/components/chat/chat-stream';
import { ContextPanel, type ContextPanelTab } from '@/components/members/context-panel';
import { VoiceAudioRenderer } from '@/components/voice/voice-stage';
import { HotkeyListener } from '@/components/hotkeys/hotkey-listener';
import { subscribeOpenUserSettings, type SettingsModalTab } from '@/lib/desktop-bridge';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useAutoIdle } from '@/lib/use-auto-idle';
import { useCameraEffectsStore } from '@/stores/camera-effects-store';
import { useHotkeysStore } from '@/stores/hotkeys-store';
import { NotificationToast } from '@/components/notifications/notification-toast';
import type { ChannelOptionsTab } from '@/components/modals/channel-options-modal';

const CommandPalette = dynamic(
  () => import('@/components/command-palette/command-palette').then((m) => m.CommandPalette),
  { ssr: false },
);
const InviteModal = dynamic(
  () => import('@/components/modals/invite-modal').then((m) => m.InviteModal),
  { ssr: false },
);
const NewChannelModal = dynamic(
  () => import('@/components/modals/new-channel-modal').then((m) => m.NewChannelModal),
  { ssr: false },
);
const TotpModal = dynamic(
  () => import('@/components/modals/totp-modal').then((m) => m.TotpModal),
  { ssr: false },
);
const DmModal = dynamic(
  () => import('@/components/modals/dm-modal').then((m) => m.DmModal),
  { ssr: false },
);
const ChannelOptionsModal = dynamic(
  () => import('@/components/modals/channel-options-modal').then((m) => m.ChannelOptionsModal),
  { ssr: false },
);
const HelpModal = dynamic(
  () => import('@/components/modals/help-modal').then((m) => m.HelpModal),
  { ssr: false },
);
const GuildSettingsModal = dynamic(
  () => import('@/components/modals/guild-settings-modal').then((m) => m.GuildSettingsModal),
  { ssr: false },
);
const SwitchVoiceModal = dynamic(
  () => import('@/components/modals/switch-voice-modal').then((m) => m.SwitchVoiceModal),
  { ssr: false },
);
const CameraEffectsStudioModal = dynamic(
  () => import('@/components/modals/camera-effects-studio-modal').then((m) => m.CameraEffectsStudioModal),
  { ssr: false },
);

export default function WorkspacePage() {
  const router = useRouter();
  const ready = useGuildStore((s) => s.ready);
  const self = useGuildStore((s) => s.self);
  const voiceStates = useGuildStore((s) => s.voiceStates);
  const connectionState = useGuildStore((s) => s.connection);
  const isVoiceSpeaking = useVoiceMediaStore((s) => Boolean(s.connectedChannelId && s.speaking));
  const activeChannelId = useGuildStore((s) => s.activeChannelId);
  const applySnapshot = useGuildStore((s) => s.applySnapshot);
  const handleFrame = useGuildStore((s) => s.handleFrame);
  const setConnection = useGuildStore((s) => s.setConnection);
  const pruneTyping = useGuildStore((s) => s.pruneTyping);
  const pruneExpiredChannelMutes = useGuildStore((s) => s.pruneExpiredChannelMutes);
  const reset = useGuildStore((s) => s.reset);

  const gatewayRef = useRef<GatewayClient | null>(null);
  const { resetActivity } = useAutoIdle({
    gateway: gatewayRef.current,
    connectionState,
    isVoiceSpeaking,
  });
  const [rightOpen, setRightOpen] = useState(true);
  const [mobileLeftOpen, setMobileLeftOpen] = useState(false);
  const [mobileRightOpen, setMobileRightOpen] = useState(false);
  const [rightTab, setRightTab] = useState<ContextPanelTab>('members');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [newChannelDefaultCatId, setNewChannelDefaultCatId] = useState<string | undefined>(undefined);
  const [dmOpen, setDmOpen] = useState(false);
  const [totpOpen, setTotpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsModalTab>('profile');
  const [optionsChannelState, setOptionsChannelState] = useState<{
    channel: ChannelDTO;
    initialTab?: ChannelOptionsTab;
    initialPurgeUser?: PublicUser | null;
  } | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [retryTrigger, setRetryTrigger] = useState(0);

  // Bootstrap snapshot & open real-time WebSocket gateway.
  useEffect(() => {
    let cancelled = false;

    if (typeof window !== 'undefined' && window.location.search) {
      const params = new URLSearchParams(window.location.search);
      const targetChannelId = params.get('channelId');
      const targetMessageId = params.get('messageId');
      if (targetChannelId) {
        useGuildStore.getState().setPendingNavigation(targetChannelId, targetMessageId);
        params.delete('channelId');
        params.delete('messageId');
        const remaining = params.toString();
        const cleanUrl = `${window.location.pathname}${remaining ? `?${remaining}` : ''}${window.location.hash}`;
        window.history.replaceState(null, '', cleanUrl);
      }
    }

    async function bootstrap() {
      try {
        const snapshot = await api.get<GuildSnapshot>('/api/guild');
        if (cancelled) return;
        setBootstrapError(null);
        applySnapshot(snapshot);

        const gw = new GatewayClient(resolveGatewayUrl());
        gatewayRef.current = gw;
        voiceController.bindGateway((f) => gw.send(f), snapshot.self.id);
        gw.onState((st, detail) => {
          setConnection(st, detail);
          if (st === 'closed' && detail) {
            voiceController.leaveRoom();
            router.replace('/login');
          }
        });
        gw.on((frame) => {
          handleFrame(frame);
          if (frame.op === 'VOICE_SIGNAL_RELAY') {
            void voiceController.handleSignalRelay(frame.d);
          }
        });
        gw.connect();
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          const info = await api.get<InstanceInfo>('/api/instance').catch(() => null);
          router.replace(info?.needsSetup ? '/register' : '/login');
          return;
        }

        const msg =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Failed to connect to the Guildly server.';
        setBootstrapError(msg);
      }
    }

    void bootstrap();

    const typingTimer = setInterval(() => {
      pruneTyping();
      pruneExpiredChannelMutes();
    }, 1000);

    return () => {
      cancelled = true;
      clearInterval(typingTimer);
      gatewayRef.current?.disconnect();
      gatewayRef.current = null;
    };
  }, [applySnapshot, handleFrame, pruneExpiredChannelMutes, pruneTyping, retryTrigger, router, setConnection]);

  // Hydrate persisted camera effects & custom backgrounds on mount.
  useEffect(() => {
    void useCameraEffectsStore.getState().hydrate();
  }, []);

  // Notify gateway when active channel changes.
  useEffect(() => {
    if (!activeChannelId) return;
    gatewayRef.current?.send({ op: 'CHANNEL_SWITCH', d: { channelId: activeChannelId } });
  }, [activeChannelId]);

  // Reconcile WebRTC peer connections whenever voice room participants change.
  useEffect(() => {
    if (self?.id && gatewayRef.current) {
      const gw = gatewayRef.current;
      voiceController.bindGateway((f) => gw.send(f), self.id);
      voiceController.syncRoomParticipants(voiceStates);
    }
  }, [voiceStates, self?.id]);

  // Allow desktop titlebar / global actions to jump directly to a User Settings tab.
  useEffect(() => {
    return subscribeOpenUserSettings((tab) => {
      setSettingsTab(tab);
      setSettingsOpen(true);
    });
  }, []);

  // Global Cmd+K / Ctrl+K (Command Palette) & Cmd+/ / Ctrl+/ (Help) shortcuts.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (useHotkeysStore.getState().isRecording) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function handleLogout() {
    gatewayRef.current?.disconnect();
    await api.post('/api/auth/logout').catch(() => undefined);
    await clearServiceWorkerCaches();
    reset();
    router.replace('/login');
  }

  function handleSendMessage(
    channelId: string,
    content: string,
    nonce: string,
    replyToId?: string | null,
    attachmentIds?: string[],
  ) {
    const sent = gatewayRef.current?.send({
      op: 'MESSAGE_SEND',
      d: { channelId, content, nonce, replyToId: replyToId ?? null, attachmentIds },
    });
    if (!sent) {
      useGuildStore.getState().failOptimistic(nonce, 'Gateway disconnected');
    }
  }

  function handleEditMessage(messageId: string, content: string) {
    gatewayRef.current?.send({ op: 'MESSAGE_EDIT', d: { messageId, content } });
  }

  function handleDeleteMessage(messageId: string) {
    gatewayRef.current?.send({ op: 'MESSAGE_DELETE', d: { messageId } });
  }

  function handlePinMessage(messageId: string, pinned: boolean) {
    gatewayRef.current?.send({ op: 'MESSAGE_PIN', d: { messageId, pinned } });
  }

  function handleReactMessage(messageId: string, emoji: string) {
    gatewayRef.current?.send({ op: 'MESSAGE_REACT', d: { messageId, emoji } });
  }

  function handleTyping(channelId: string) {
    gatewayRef.current?.send({ op: 'TYPING_START', d: { channelId } });
  }

  function handleChangeStatus(status: 'online' | 'idle' | 'dnd') {
    if (status === 'online') {
      resetActivity();
    }
    gatewayRef.current?.send({ op: 'PRESENCE_SET', d: { status } });
  }

  if (bootstrapError) {
    return (
      <main className="h-dvh md:h-screen w-screen flex items-center justify-center cosmic-backdrop p-4 sm:p-6 bg-[#0b0d12]">
        <div className="w-full max-w-md rounded-2xl border border-amber-500/30 bg-[#11141c]/95 p-6 shadow-2xl backdrop-blur-xl text-center space-y-4">
          <div className="mx-auto h-12 w-12 rounded-2xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400 font-bold text-xl">
            ⚡
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[#e6e9f0]">Connection Failure</h2>
            <p className="text-xs text-[#8b95a7] leading-relaxed">
              Unable to establish a connection with the sovereign Guildly instance.
            </p>
          </div>
          <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3 text-left">
            <p className="text-xs font-mono text-amber-300 break-words">{bootstrapError}</p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setBootstrapError(null);
                setRetryTrigger((c) => c + 1);
              }}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-medium text-white shadow-lg shadow-indigo-500/20 transition-colors cursor-pointer"
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={() => router.replace('/login')}
              className="rounded-xl border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-4 py-2 text-xs font-medium text-[#c4cad4] transition-colors cursor-pointer"
            >
              Return to Login
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!ready) {
    return (
      <main className="h-dvh md:h-screen w-screen flex items-center justify-center cosmic-backdrop">
        <div className="flex flex-col items-center gap-3">
          <div className="h-12 w-12 rounded-2xl bg-cyan-500/15 border border-cyan-400/50 glow-cyan flex items-center justify-center text-cyan-300 font-bold text-xl animate-pulse">
            G
          </div>
          <p className="text-xs text-cyan-200/70 tracking-wider font-mono uppercase">
            Establishing Sovereign TLS Session…
          </p>
        </div>
      </main>
    );
  }

  function handleToggleRightPanel() {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobileLeftOpen(false);
      setMobileRightOpen((v) => !v);
    } else {
      setRightOpen((v) => !v);
    }
  }

  return (
    <main className="h-dvh md:h-screen w-screen flex overflow-hidden cosmic-backdrop relative">
      <Sidebar
        mobileOpen={mobileLeftOpen}
        onCloseMobile={() => setMobileLeftOpen(false)}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenInvite={() => setInviteOpen(true)}
        onOpenNewChannel={(catId) => {
          setNewChannelDefaultCatId(catId);
          setNewChannelOpen(true);
        }}
        onOpenDm={() => setDmOpen(true)}
        onOpenSettings={(tab) => {
          setSettingsTab(tab ?? 'profile');
          setSettingsOpen(true);
        }}
        onChangeStatus={handleChangeStatus}
        onLogout={handleLogout}
      />

      <ChatStream
        rightOpen={rightOpen}
        mobileRightOpen={mobileRightOpen}
        onOpenMobileLeft={() => {
          setMobileRightOpen(false);
          setMobileLeftOpen(true);
        }}
        onToggleRight={handleToggleRightPanel}
        onOpenChannelOptions={(ch, opts) =>
          setOptionsChannelState({
            channel: ch,
            initialTab: opts?.initialTab,
            initialPurgeUser: opts?.initialPurgeUser ?? null,
          })
        }
        onSendMessage={handleSendMessage}
        onEditMessage={handleEditMessage}
        onDeleteMessage={handleDeleteMessage}
        onPinMessage={handlePinMessage}
        onReactMessage={handleReactMessage}
        onTyping={handleTyping}
      />

      {(rightOpen || mobileRightOpen) && (
        <ContextPanel
          desktopOpen={rightOpen}
          mobileOpen={mobileRightOpen}
          onCloseMobile={() => setMobileRightOpen(false)}
          onUnpinMessage={(messageId) => handlePinMessage(messageId, false)}
          activeTab={rightTab}
          onTabChange={setRightTab}
        />
      )}

      {cmdOpen && (
        <CommandPalette
          open={cmdOpen}
          onClose={() => setCmdOpen(false)}
          onOpenHelp={() => setHelpOpen(true)}
          onOpenInvite={() => setInviteOpen(true)}
          onOpenNewChannel={() => setNewChannelOpen(true)}
          onOpenDm={() => setDmOpen(true)}
          onOpenTotp={() => setTotpOpen(true)}
          onOpenSettings={(tab) => {
            setSettingsTab(tab ?? 'profile');
            setSettingsOpen(true);
          }}
          onOpenRightTab={(tab) => {
            if (typeof window !== 'undefined' && window.innerWidth < 768) {
              setMobileLeftOpen(false);
              setMobileRightOpen(true);
            } else {
              setRightOpen(true);
            }
            setRightTab(tab);
          }}
          onChangeStatus={handleChangeStatus}
        />
      )}

      {helpOpen && (
        <HelpModal
          open={helpOpen}
          onClose={() => setHelpOpen(false)}
          onOpenCommandPalette={() => setCmdOpen(true)}
        />
      )}
      {inviteOpen && <InviteModal open={inviteOpen} onClose={() => setInviteOpen(false)} />}
      {newChannelOpen && (
        <NewChannelModal
          open={newChannelOpen}
          onClose={() => {
            setNewChannelOpen(false);
            setNewChannelDefaultCatId(undefined);
          }}
          defaultCategoryId={newChannelDefaultCatId}
        />
      )}
      {dmOpen && <DmModal open={dmOpen} onClose={() => setDmOpen(false)} />}
      {optionsChannelState && (
        <ChannelOptionsModal
          key={`${optionsChannelState.channel.id}:${optionsChannelState.initialTab ?? 'overview'}:${optionsChannelState.initialPurgeUser?.id ?? ''}`}
          channel={optionsChannelState.channel}
          initialTab={optionsChannelState.initialTab}
          initialPurgeUser={optionsChannelState.initialPurgeUser}
          open
          onClose={() => setOptionsChannelState(null)}
        />
      )}
      {totpOpen && <TotpModal open={totpOpen} onClose={() => setTotpOpen(false)} />}
      {settingsOpen && (
        <GuildSettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          initialTab={settingsTab}
          onOpenTotp={() => {
            setSettingsOpen(false);
            setTotpOpen(true);
          }}
        />
      )}
      <SwitchVoiceModal />
      <CameraEffectsStudioModal />
      <VoiceAudioRenderer />
      <HotkeyListener />
      <NotificationToast />
    </main>
  );
}
