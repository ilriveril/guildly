'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  CAMERA_FPS_OPTIONS,
  CAMERA_RESOLUTIONS,
  DEFAULT_GUILD_LIMITS,
  GUILD_LIMITS_BOUNDS,
  Permissions,
  SCREEN_SHARE_FPS_OPTIONS,
  SCREEN_SHARE_RESOLUTIONS,
  hasPermission,
  type AuditLogDTO,
  type CameraFps,
  type CameraResolution,
  type GuildMemberAccountDTO,
  type GuildDTO,
  type GuildLimitsDTO,
  type MemberDTO,
  type PasswordResetLinkDTO,
  type ScreenShareFps,
  type ScreenShareResolution,
  type SelfUser,
} from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { useGuildStore } from '@/stores/guild-store';
import { soundFx } from '@/lib/sound-fx';
import {
  useAppearanceStore,
  FONT_OPTIONS,
  CUSTOM_COLOR_SLOTS,
  ensureGoogleFontLoaded,
} from '@/stores/appearance-store';
import { useCameraEffectsStore } from '@/stores/camera-effects-store';
import { usePwa } from '@/lib/pwa';
import { useDesktopBridge, type SettingsModalTab } from '@/lib/desktop-bridge';
import { compressImageForUpload } from '@/lib/files';
import { DesktopSettingsTab } from '@/components/desktop/desktop-settings-modal';
import { RoleManagerPanel } from './role-manager-modal';
import { BotStudioPanel } from './bot-studio-modal';
import { WebhooksPanel } from './webhooks-modal';
import { VaultBackupsTab } from './vault-backups-tab';
import { HotkeysSettingsTab } from './hotkeys-settings-tab';
import { NotificationSoundsTab } from './notification-sounds-tab';
import { EmojisSettingsTab } from './emojis-settings-tab';
import { ModalBackdrop } from './modal-backdrop';

export function GuildSettingsModal({
  open,
  onClose,
  initialTab = 'profile',
  onOpenTotp,
}: {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsModalTab;
  onOpenTotp?: () => void;
}) {
  const guild = useGuildStore((s) => s.guild);
  const self = useGuildStore((s) => s.self);
  const members = useGuildStore((s) => s.members);
  const channels = useGuildStore((s) => s.channels);
  const permissions = useGuildStore((s) => s.permissions);
  const setSelf = useGuildStore((s) => s.setSelf);
  const setGuild = useGuildStore((s) => s.setGuild);
  const guildMuted = useGuildStore((s) => s.guildMuted);
  const setGuildMuted = useGuildStore((s) => s.setGuildMuted);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const userBannerInputRef = useRef<HTMLInputElement | null>(null);
  const bannerInputRef = useRef<HTMLInputElement | null>(null);

  const canManageGuild = hasPermission(permissions, Permissions.MANAGE_GUILD);
  const canManageChannels = hasPermission(permissions, Permissions.MANAGE_CHANNELS);
  const canManageRoles = hasPermission(permissions, Permissions.MANAGE_ROLES);
  const canManageEmojis = hasPermission(permissions, Permissions.MANAGE_EMOJIS);
  const canManageBots = hasPermission(permissions, Permissions.MANAGE_BOTS);
  const canManageWebhooks = hasPermission(permissions, Permissions.MANAGE_WEBHOOKS);
  const canModerateMembers = hasPermission(permissions, Permissions.MODERATE_MEMBERS);
  const canGovernMembers = canModerateMembers || canManageGuild || (self?.isInstanceAdmin ?? false);
  const canAdminister =
    (self?.isInstanceAdmin ?? false) || hasPermission(permissions, Permissions.ADMINISTRATOR);
  const hasAnyGuildMgmt =
    canManageGuild ||
    canManageChannels ||
    canManageRoles ||
    canManageEmojis ||
    canManageBots ||
    canManageWebhooks ||
    canGovernMembers ||
    self?.isInstanceAdmin === true;
  const isOwner = self?.isInstanceAdmin === true;
  const activeLimits = guild?.limits ?? DEFAULT_GUILD_LIMITS;
  const maxAvatarBytes = activeLimits.maxAvatarMb * 1024 * 1024;
  const maxBannerBytes = activeLimits.maxBannerMb * 1024 * 1024;

  const resolvedInitialTab: SettingsModalTab = initialTab === 'bans' ? 'members' : initialTab;
  const [tab, setTab] = useState<SettingsModalTab>(resolvedInitialTab);
  const [prevOpen, setPrevOpen] = useState(open);
  const [disbandStage, setDisbandStage] = useState<'idle' | 'warn1' | 'warn2'>('idle');
  const [disbandPhrase, setDisbandPhrase] = useState('');
  const [disbandBusy, setDisbandBusy] = useState(false);
  const [disbandError, setDisbandError] = useState<string | null>(null);
  const [disbandSuccess, setDisbandSuccess] = useState(false);

  const [draftLimits, setDraftLimits] = useState<GuildLimitsDTO | null>(null);
  const currentLimits = draftLimits ?? activeLimits;
  const [limitsBusy, setLimitsBusy] = useState(false);
  const [limitsNotice, setLimitsNotice] = useState<string | null>(null);

  // Draft overrides (null means use current store value)
  const [draftDisplayName, setDraftDisplayName] = useState<string | null>(null);
  const [draftBio, setDraftBio] = useState<string | null>(null);
  const [draftGuildName, setDraftGuildName] = useState<string | null>(null);
  const [draftGuildDesc, setDraftGuildDesc] = useState<string | null>(null);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setTab(resolvedInitialTab);
      setDisbandStage('idle');
      setDisbandPhrase('');
      setDisbandError(null);
      setDisbandSuccess(false);
      setDraftLimits(null);
      setLimitsNotice(null);
      setDraftDisplayName(null);
      setDraftBio(null);
    }
  }

  const currentTheme = useAppearanceStore((s) => s.theme);
  const setTheme = useAppearanceStore((s) => s.setTheme);
  const themePresets = useAppearanceStore((s) => s.themePresets);
  const setPresetColor = useAppearanceStore((s) => s.setPresetColor);

  useEffect(() => {
    if (open && tab === 'appearance') {
      for (const font of FONT_OPTIONS) {
        ensureGoogleFontLoaded(font.id);
      }
    }
  }, [open, tab]);
  const currentFontFamily = useAppearanceStore((s) => s.fontFamily);
  const currentFontSize = useAppearanceStore((s) => s.fontSize);
  const currentChatFontSize = useAppearanceStore((s) => s.chatFontSize);
  const currentSidebarFontSize = useAppearanceStore((s) => s.sidebarFontSize);
  const currentWorkspaceFontSize = useAppearanceStore((s) => s.workspaceFontSize);
  const currentModalFontSize = useAppearanceStore((s) => s.modalFontSize);
  const setFontFamily = useAppearanceStore((s) => s.setFontFamily);
  const setFontSize = useAppearanceStore((s) => s.setFontSize);
  const setChatFontSize = useAppearanceStore((s) => s.setChatFontSize);
  const setSidebarFontSize = useAppearanceStore((s) => s.setSidebarFontSize);
  const setWorkspaceFontSize = useAppearanceStore((s) => s.setWorkspaceFontSize);
  const setModalFontSize = useAppearanceStore((s) => s.setModalFontSize);
  const syncAllFontSizes = useAppearanceStore((s) => s.syncAllFontSizes);
  const resetAppearanceDefaults = useAppearanceStore((s) => s.resetDefaults);

  const [fineTuneOpen, setFineTuneOpen] = useState(false);
  const isAllFontSizesSynced =
    currentChatFontSize === currentFontSize &&
    currentWorkspaceFontSize === currentFontSize &&
    currentSidebarFontSize === currentFontSize &&
    currentModalFontSize === currentFontSize;

  const [confirmDeleteChannelId, setConfirmDeleteChannelId] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogDTO[]>([]);
  const [auditQuery, setAuditQuery] = useState('');
  const [auditCategory, setAuditCategory] = useState<
    'ALL' | 'MODERATION' | 'ROLES' | 'CHANNELS' | 'BOTS_WEBHOOKS' | 'GUILD'
  >('ALL');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const [governanceMembers, setGovernanceMembers] = useState<GuildMemberAccountDTO[] | null>(null);
  const [memberFilter, setMemberFilter] = useState<'ALL' | 'ACTIVE' | 'KICKED' | 'BANNED'>('ALL');
  const [memberQuery, setMemberQuery] = useState('');
  const [governanceBusyId, setGovernanceBusyId] = useState<string | null>(null);

  const [confirmPurgeMember, setConfirmPurgeMember] = useState<GuildMemberAccountDTO | null>(null);
  const [confirmKickMember, setConfirmKickMember] = useState<GuildMemberAccountDTO | null>(null);
  const [confirmBanMember, setConfirmBanMember] = useState<GuildMemberAccountDTO | null>(null);
  const [banReason, setBanReason] = useState('');
  const [resetTargetMember, setResetTargetMember] = useState<GuildMemberAccountDTO | null>(null);
  const [resetExpiresInMinutes, setResetExpiresInMinutes] = useState<number>(30);
  const [resetClearTotp, setResetClearTotp] = useState(false);
  const [generatedResetLinks, setGeneratedResetLinks] = useState<Record<string, PasswordResetLinkDTO>>({});
  const [copiedResetUserId, setCopiedResetUserId] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const { isStandalone, canInstall, swActive, pushSubscribed, triggerInstall, togglePushSubscription } = usePwa();
  const desktopBridge = useDesktopBridge();
  const [installing, setInstalling] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default',
  );

  const loadGovernanceMembers = () => {
    api
      .get<{ members: GuildMemberAccountDTO[] }>('/api/guild/members/governance')
      .then((res) => {
        setGovernanceMembers(res.members);
      })
      .catch((err) => {
        setError(err instanceof ApiError ? err.message : 'Failed to load member governance list');
      });
  };

  useEffect(() => {
    if (!open || (tab !== 'members' && tab !== 'bans') || !canGovernMembers) return;
    loadGovernanceMembers();
  }, [open, tab, canGovernMembers]);

  useEffect(() => {
    if (!open || tab !== 'audit' || !canManageGuild) return;
    api
      .get<{ logs: AuditLogDTO[] }>('/api/audit-logs')
      .then((res) => setAuditLogs(res.logs))
      .catch(() => undefined);
  }, [open, tab, canManageGuild]);

  if (!open || !self) return null;

  const myMember = members[self.id];
  const currentDisplayName = draftDisplayName ?? (myMember?.nickname || self.displayName);
  const currentBio = draftBio ?? self.bio ?? '';
  const currentGuildName = draftGuildName ?? guild?.name ?? '';
  const currentGuildDesc = draftGuildDesc ?? guild?.description ?? '';

  const guildChannels = channels.filter((c) => c.type !== 'DM' && c.type !== 'GROUP_DM');

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.patch<{ self: SelfUser; member: MemberDTO }>('/api/profile', {
        displayName: currentDisplayName.trim() || self!.displayName,
        nickname: null,
        bio: currentBio.trim() || null,
      });
      setSelf(res.self, res.member);
      setDraftDisplayName(null);
      setDraftBio(null);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update profile');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveGuild(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.patch<{ guild: GuildDTO }>('/api/guild', {
        name: currentGuildName.trim() || guild?.name,
        description: currentGuildDesc.trim() || null,
      });
      setGuild(res.guild);
      setDraftGuildName(null);
      setDraftGuildDesc(null);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update guild settings');
    } finally {
      setBusy(false);
    }
  }

  async function handleAvatarUpload(file: File) {
    setError(null);
    if (!(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
      setError('Unsupported image format. Please use PNG, JPG, WebP, or GIF.');
      return;
    }
    if (file.size > maxAvatarBytes) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
      setError(`Profile picture exceeds the ${activeLimits.maxAvatarMb} MB limit (selected file: ${sizeMb} MB).`);
      return;
    }

    setBusy(true);
    try {
      const prepared = await compressImageForUpload(file, { maxWidth: 512, maxHeight: 512, quality: 0.86 });
      const res = await api.post<{ avatarUrl: string; self: SelfUser; member: MemberDTO }>(
        '/api/profile/avatar',
        {
          filename: prepared.filename,
          mimeType: prepared.mimeType,
          dataBase64: prepared.dataBase64,
        },
      );
      setSelf(res.self);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload profile picture');
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveAvatar() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.patch<{ self: SelfUser; member: MemberDTO }>('/api/profile', {
        avatarUrl: null,
      });
      setSelf(res.self);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove profile picture');
    } finally {
      setBusy(false);
    }
  }

  async function handleUserBannerUpload(file: File) {
    setError(null);
    if (!(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
      setError('Unsupported banner format. Please use PNG, JPG, WebP, or GIF.');
      return;
    }
    if (file.size > maxBannerBytes) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
      setError(`Profile banner exceeds the ${activeLimits.maxBannerMb} MB limit (selected file: ${sizeMb} MB).`);
      return;
    }

    setBusy(true);
    try {
      const prepared = await compressImageForUpload(file, { maxWidth: 1600, maxHeight: 640, quality: 0.85 });
      const res = await api.post<{ bannerUrl: string; self: SelfUser; member: MemberDTO }>(
        '/api/profile/banner',
        {
          filename: prepared.filename,
          mimeType: prepared.mimeType,
          dataBase64: prepared.dataBase64,
        },
      );
      setSelf(res.self);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload profile banner');
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveUserBanner() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.patch<{ self: SelfUser; member: MemberDTO }>('/api/profile', {
        bannerUrl: null,
      });
      setSelf(res.self);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove profile banner');
    } finally {
      setBusy(false);
    }
  }

  async function handleBannerUpload(file: File) {
    setError(null);
    if (!(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
      setError('Unsupported banner format. Please use PNG, JPG, WebP, or GIF.');
      return;
    }
    if (file.size > maxBannerBytes) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
      setError(`Guild banner exceeds the ${activeLimits.maxBannerMb} MB limit (selected file: ${sizeMb} MB).`);
      return;
    }

    setBusy(true);
    try {
      const prepared = await compressImageForUpload(file, { maxWidth: 1600, maxHeight: 640, quality: 0.85 });
      const res = await api.post<{ iconUrl: string; guild: GuildDTO }>('/api/guild/banner', {
        filename: prepared.filename,
        mimeType: prepared.mimeType,
        dataBase64: prepared.dataBase64,
      });
      setGuild(res.guild);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload guild banner');
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveBanner() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.patch<{ guild: GuildDTO }>('/api/guild', {
        iconUrl: null,
      });
      setGuild(res.guild);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove guild banner');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveLimits(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLimitsNotice(null);
    setLimitsBusy(true);
    try {
      const clampInt = (val: number, min: number, max: number, fallback: number) =>
        Math.min(max, Math.max(min, Math.round(Number.isFinite(val) ? val : fallback)));
      const payloadLimits: GuildLimitsDTO = {
        ...currentLimits,
        maxAttachmentMb: clampInt(
          currentLimits.maxAttachmentMb,
          GUILD_LIMITS_BOUNDS.maxAttachmentMb.min,
          GUILD_LIMITS_BOUNDS.maxAttachmentMb.max,
          DEFAULT_GUILD_LIMITS.maxAttachmentMb,
        ),
        maxAttachmentsPerMessage: clampInt(
          currentLimits.maxAttachmentsPerMessage,
          GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.min,
          GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.max,
          DEFAULT_GUILD_LIMITS.maxAttachmentsPerMessage,
        ),
        maxAvatarMb: clampInt(
          currentLimits.maxAvatarMb,
          GUILD_LIMITS_BOUNDS.maxAvatarMb.min,
          GUILD_LIMITS_BOUNDS.maxAvatarMb.max,
          DEFAULT_GUILD_LIMITS.maxAvatarMb,
        ),
        maxBannerMb: clampInt(
          currentLimits.maxBannerMb,
          GUILD_LIMITS_BOUNDS.maxBannerMb.min,
          GUILD_LIMITS_BOUNDS.maxBannerMb.max,
          DEFAULT_GUILD_LIMITS.maxBannerMb,
        ),
        maxSoundboardKb: clampInt(
          currentLimits.maxSoundboardKb,
          GUILD_LIMITS_BOUNDS.maxSoundboardKb.min,
          GUILD_LIMITS_BOUNDS.maxSoundboardKb.max,
          DEFAULT_GUILD_LIMITS.maxSoundboardKb,
        ),
        maxCustomEmojiKb: clampInt(
          currentLimits.maxCustomEmojiKb,
          GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.min,
          GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.max,
          DEFAULT_GUILD_LIMITS.maxCustomEmojiKb,
        ),
        maxCustomEmojis: clampInt(
          currentLimits.maxCustomEmojis,
          GUILD_LIMITS_BOUNDS.maxCustomEmojis.min,
          GUILD_LIMITS_BOUNDS.maxCustomEmojis.max,
          DEFAULT_GUILD_LIMITS.maxCustomEmojis,
        ),
        maxSoundboardDurationSec: Math.min(
          GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.max,
          Math.max(
            GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.min,
            Math.round(
              (Number.isFinite(currentLimits.maxSoundboardDurationSec)
                ? currentLimits.maxSoundboardDurationSec
                : DEFAULT_GUILD_LIMITS.maxSoundboardDurationSec) * 10,
            ) / 10,
          ),
        ),
        maxEntrySoundKb: clampInt(
          currentLimits.maxEntrySoundKb,
          GUILD_LIMITS_BOUNDS.maxEntrySoundKb.min,
          GUILD_LIMITS_BOUNDS.maxEntrySoundKb.max,
          DEFAULT_GUILD_LIMITS.maxEntrySoundKb,
        ),
        maxEntrySoundDurationSec: Math.min(
          GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.max,
          Math.max(
            GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.min,
            Math.round(
              (Number.isFinite(currentLimits.maxEntrySoundDurationSec)
                ? currentLimits.maxEntrySoundDurationSec
                : DEFAULT_GUILD_LIMITS.maxEntrySoundDurationSec) * 10,
            ) / 10,
          ),
        ),
        maxNotificationSoundKb: clampInt(
          currentLimits.maxNotificationSoundKb,
          GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.min,
          GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.max,
          DEFAULT_GUILD_LIMITS.maxNotificationSoundKb,
        ),
        maxNotificationSoundDurationSec: Math.min(
          GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.max,
          Math.max(
            GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.min,
            Math.round(
              (Number.isFinite(currentLimits.maxNotificationSoundDurationSec)
                ? currentLimits.maxNotificationSoundDurationSec
                : DEFAULT_GUILD_LIMITS.maxNotificationSoundDurationSec) * 10,
            ) / 10,
          ),
        ),
        maxNotificationSoundsPerUser: clampInt(
          currentLimits.maxNotificationSoundsPerUser,
          GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.min,
          GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.max,
          DEFAULT_GUILD_LIMITS.maxNotificationSoundsPerUser,
        ),
        maxMessageLength: clampInt(
          currentLimits.maxMessageLength,
          GUILD_LIMITS_BOUNDS.maxMessageLength.min,
          GUILD_LIMITS_BOUNDS.maxMessageLength.max,
          DEFAULT_GUILD_LIMITS.maxMessageLength,
        ),
        maxBackupUploadMb: clampInt(
          currentLimits.maxBackupUploadMb,
          GUILD_LIMITS_BOUNDS.maxBackupUploadMb.min,
          GUILD_LIMITS_BOUNDS.maxBackupUploadMb.max,
          DEFAULT_GUILD_LIMITS.maxBackupUploadMb,
        ),
      };
      const res = await api.patch<{ guild: GuildDTO }>('/api/guild', {
        limits: payloadLimits,
      });
      setGuild(res.guild);
      setDraftLimits(null);
      setLimitsNotice('Saved & applied across guild ✓');
      setTimeout(() => setLimitsNotice(null), 2500);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update guild limits');
    } finally {
      setLimitsBusy(false);
    }
  }

  async function handleDeleteChannel(channelId: string) {
    setError(null);
    setBusy(true);
    try {
      await api.del(`/api/channels/${channelId}`);
      setConfirmDeleteChannelId(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete channel');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisbandGuild() {
    if (!guild) return;
    setDisbandBusy(true);
    setDisbandError(null);
    try {
      await api.post('/api/guild/disband', { confirmPhrase: disbandPhrase.trim() });
      setDisbandSuccess(true);
      soundFx.play('leave', true);
      useGuildStore.getState().reset();
      setTimeout(() => {
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = '/';
      }, 900);
    } catch (err) {
      setDisbandError(err instanceof ApiError ? err.message : 'Failed to disband guild');
      setDisbandBusy(false);
    }
  }

  async function handlePurgeAccount(userId: string) {
    setGovernanceBusyId(userId);
    setError(null);
    try {
      await api.del(`/api/members/${userId}/purge`);
      setGovernanceMembers((prev) => (prev ? prev.filter((m) => m.id !== userId) : []));
      setConfirmPurgeMember(null);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to purge user account');
    } finally {
      setGovernanceBusyId(null);
    }
  }

  async function handleRestoreMember(userId: string) {
    setGovernanceBusyId(userId);
    setError(null);
    try {
      await api.post(`/api/members/${userId}/restore`);
      loadGovernanceMembers();
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to restore member to guild');
    } finally {
      setGovernanceBusyId(null);
    }
  }

  async function handleKickMember(userId: string) {
    setGovernanceBusyId(userId);
    setError(null);
    try {
      await api.del(`/api/members/${userId}/kick`);
      loadGovernanceMembers();
      setConfirmKickMember(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to kick member');
    } finally {
      setGovernanceBusyId(null);
    }
  }

  async function handleBanMember(userId: string) {
    setGovernanceBusyId(userId);
    setError(null);
    try {
      await api.post(`/api/members/${userId}/ban`, {
        reason: banReason.trim() ? banReason.trim() : undefined,
      });
      loadGovernanceMembers();
      setConfirmBanMember(null);
      setBanReason('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to ban member');
    } finally {
      setGovernanceBusyId(null);
    }
  }

  async function handleUnban(userId: string) {
    setGovernanceBusyId(userId);
    setError(null);
    try {
      await api.del(`/api/guild/bans/${userId}`);
      loadGovernanceMembers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to unban member');
    } finally {
      setGovernanceBusyId(null);
    }
  }

  async function handleCreatePasswordReset(userId: string) {
    setGovernanceBusyId(userId);
    setError(null);
    try {
      const link = await api.post<PasswordResetLinkDTO>(`/api/members/${userId}/password-reset`, {
        expiresInMinutes: resetExpiresInMinutes,
        clearTotp: resetClearTotp,
      });
      setGeneratedResetLinks((prev) => ({ ...prev, [userId]: link }));
      setResetTargetMember(null);
      setResetClearTotp(false);
      loadGovernanceMembers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to generate password reset link');
    } finally {
      setGovernanceBusyId(null);
    }
  }

  async function handleRevokePasswordReset(userId: string) {
    setGovernanceBusyId(userId);
    setError(null);
    try {
      await api.del(`/api/members/${userId}/password-reset`);
      setGeneratedResetLinks((prev) => {
        const next = { ...prev };
        delete next[userId];
        return next;
      });
      setResetTargetMember((prev) => (prev?.id === userId ? null : prev));
      loadGovernanceMembers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke password reset link');
    } finally {
      setGovernanceBusyId(null);
    }
  }

  async function copyResetLink(userId: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedResetUserId(userId);
      setTimeout(() => {
        setCopiedResetUserId((curr) => (curr === userId ? null : curr));
      }, 2500);
    } catch {
      setError('Could not access clipboard. Select and copy the link manually.');
    }
  }

  const allAccounts = governanceMembers ?? [];
  const activeCount = allAccounts.filter((m) => m.status === 'active').length;
  const kickedCount = allAccounts.filter((m) => m.status === 'kicked').length;
  const bannedCount = allAccounts.filter((m) => m.status === 'banned').length;

  const filteredMembers = allAccounts.filter((m) => {
    if (memberFilter === 'ACTIVE' && m.status !== 'active') return false;
    if (memberFilter === 'KICKED' && m.status !== 'kicked') return false;
    if (memberFilter === 'BANNED' && m.status !== 'banned') return false;

    if (!memberQuery.trim()) return true;
    const q = memberQuery.toLowerCase().trim();
    return (
      m.username.toLowerCase().includes(q) ||
      m.displayName.toLowerCase().includes(q) ||
      (m.nickname && m.nickname.toLowerCase().includes(q)) ||
      (m.ban?.reason && m.ban.reason.toLowerCase().includes(q))
    );
  });

  const filteredLogs = auditLogs.filter((log) => {
    if (auditCategory === 'MODERATION') {
      if (
        ![
          'MEMBER_BAN',
          'MEMBER_UNBAN',
          'MEMBER_KICK',
          'MEMBER_PURGE',
          'MEMBER_RESTORE',
          'MEMBER_PASSWORD_RESET_LINK_CREATE',
          'MEMBER_PASSWORD_RESET_LINK_REVOKE',
          'PASSWORD_RESET_COMPLETE',
          'CLI_PASSWORD_RESET_LINK_CREATE',
        ].includes(log.action)
      ) {
        return false;
      }
    } else if (auditCategory === 'ROLES') {
      if (!['ROLE_CREATE', 'ROLE_UPDATE', 'ROLE_DELETE', 'MEMBER_ROLE_UPDATE'].includes(log.action)) return false;
    } else if (auditCategory === 'CHANNELS') {
      if (!['CHANNEL_CREATE', 'CHANNEL_UPDATE', 'CHANNEL_DELETE'].includes(log.action)) return false;
    } else if (auditCategory === 'BOTS_WEBHOOKS') {
      if (!['BOT_CREATE', 'BOT_UPDATE', 'BOT_DELETE', 'WEBHOOK_CREATE', 'WEBHOOK_DELETE'].includes(log.action)) return false;
    } else if (auditCategory === 'GUILD') {
      if (!['GUILD_UPDATE', 'INVITE_CREATE', 'INVITE_REVOKE', 'EMOJI_CREATE', 'EMOJI_UPDATE', 'EMOJI_DELETE'].includes(log.action)) return false;
    }

    if (!auditQuery.trim()) return true;
    const q = auditQuery.toLowerCase();
    return (
      log.action.toLowerCase().includes(q) ||
      log.target.toLowerCase().includes(q) ||
      log.actor.username.toLowerCase().includes(q) ||
      (log.ipAddress && log.ipAddress.includes(q))
    );
  });

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2.5 sm:p-4"
      onClose={onClose}
    >
      <div
        className="w-full max-w-6xl h-[880px] max-h-[94dvh] rounded-2xl border border-[#232a3b] bg-[#11141c] shadow-2xl flex flex-col md:flex-row overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Navigation */}
        <div className="w-full md:w-56 shrink-0 border-b md:border-b-0 md:border-r border-[#232a3b] bg-[#0d1017] p-2.5 md:p-3 flex flex-row md:flex-col gap-1 overflow-x-auto md:overflow-y-auto">
          <div className="hidden md:block px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#6e778c]">
            User Settings
          </div>
          <button
            type="button"
            onClick={() => {
              setTab('profile');
              setError(null);
            }}
            className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
              tab === 'profile'
                ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
            }`}
          >
            <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">👤</span>
            <span>My Profile</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab('appearance');
              setError(null);
            }}
            className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
              tab === 'appearance'
                ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
            }`}
          >
            <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">🎨</span>
            <span>Themes &amp; Appearance</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab('audio');
              setError(null);
            }}
            className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
              tab === 'audio'
                ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
            }`}
          >
            <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">🔊</span>
            <span>Audio &amp; Video</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab('hotkeys');
              setError(null);
            }}
            className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
              tab === 'hotkeys'
                ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
            }`}
          >
            <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">⌨️</span>
            <span>Hotkeys</span>
          </button>

          {desktopBridge && (
            <button
              type="button"
              onClick={() => {
                setTab('desktop');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'desktop'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">🖥️</span>
              <span>Desktop &amp; Window</span>
            </button>
          )}

          {hasAnyGuildMgmt && (
            <div className="hidden md:block mt-3 pt-3 border-t border-[#1e2433] px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#6e778c]">
              Guild Management
            </div>
          )}

          {(canManageGuild || canManageChannels) && (
            <button
              type="button"
              onClick={() => {
                setTab('guild');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'guild'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">🏛️</span>
              <span>Guild &amp; Channels</span>
            </button>
          )}

          {canManageRoles && (
            <button
              type="button"
              onClick={() => {
                setTab('roles');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'roles'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">🛡️</span>
              <span>Roles &amp; Permissions</span>
            </button>
          )}

          {canManageBots && (
            <button
              type="button"
              onClick={() => {
                setTab('bots');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'bots'
                  ? 'bg-purple-600/20 text-white border-purple-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">✦</span>
              <span>AI Bot Studio</span>
            </button>
          )}

          {canManageWebhooks && (
            <button
              type="button"
              onClick={() => {
                setTab('webhooks');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'webhooks'
                  ? 'bg-cyan-600/20 text-white border-cyan-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">⚡</span>
              <span>Incoming Webhooks</span>
            </button>
          )}

          {canManageEmojis && (
            <button
              type="button"
              onClick={() => {
                setTab('emojis');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'emojis'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">😀</span>
              <span>Custom Emojis</span>
            </button>
          )}

          {canManageGuild && (
            <button
              type="button"
              onClick={() => {
                setTab('limits');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'limits'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">🎚️</span>
              <span>Media &amp; Limits</span>
            </button>
          )}

          {canManageGuild && (
            <button
              type="button"
              onClick={() => {
                setTab('audit');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'audit'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">📜</span>
              <span>Security Audit Log</span>
            </button>
          )}

          {canGovernMembers && (
            <button
              type="button"
              onClick={() => {
                setTab('members');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'members' || tab === 'bans'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">👥</span>
              <span>Members &amp; Accounts</span>
            </button>
          )}

          {isOwner && (
            <button
              type="button"
              onClick={() => {
                setTab('backups');
                setError(null);
              }}
              className={`shrink-0 flex items-center gap-2 whitespace-nowrap md:whitespace-normal md:w-full rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer border ${
                tab === 'backups'
                  ? 'bg-indigo-600/20 text-white border-indigo-500/30'
                  : 'border-transparent text-[#9aa3b5] hover:bg-[#161a24]'
              }`}
            >
              <span className="inline-flex w-5 shrink-0 items-center justify-center leading-none" aria-hidden="true">🔐</span>
              <span>Vault &amp; Backups</span>
            </button>
          )}
        </div>

        {/* Right Content */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="h-12 md:h-14 px-4 sm:px-5 border-b border-[#232a3b] flex items-center justify-between shrink-0">
            <h2 className="text-sm font-semibold text-white">
              {tab === 'profile'
                ? 'Member Profile Settings'
                : tab === 'appearance'
                  ? 'Interface Font & Typography Preferences'
                  : tab === 'audio'
                    ? 'Audio & Video'
                    : tab === 'hotkeys'
                        ? 'Keyboard Shortcuts & Hotkeys'
                        : tab === 'desktop'
                          ? 'Desktop Server, Tray & Window Behavior'
                          : tab === 'guild'
                            ? 'Sovereign Guild & Channel Management'
                            : tab === 'roles'
                              ? 'Guild Roles & Permissions'
                              : tab === 'bots'
                                ? 'AI Bot Studio'
                                : tab === 'webhooks'
                                  ? 'Incoming Webhooks Studio'
                                  : tab === 'emojis'
                                    ? 'Guild Custom Emojis'
                                    : tab === 'limits'
                                    ? 'Media, Uploads & Quality Limits'
                                    : tab === 'members' || tab === 'bans'
                                      ? 'Guild Members & Account Governance'
                                      : tab === 'backups'
                                        ? 'Sovereign Vault & Disaster Recovery Backups'
                                        : 'Tamper-Evident Security Audit Log'}
            </h2>
            <button onClick={onClose} className="text-[#8b95a7] hover:text-white text-sm cursor-pointer">
              ✕
            </button>
          </div>

          {error && (
            <div className="mx-5 mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {tab === 'profile' && (
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-5">
                {/* Profile Picture Section */}
              <div className="rounded-xl border border-cyan-500/25 bg-[#0a1320]/85 p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <div className="relative h-16 w-16 rounded-full overflow-hidden bg-[#161329] ring-2 ring-pink-500/85 glow-magenta flex items-center justify-center text-lg font-extrabold text-pink-100 shrink-0">
                    {self.avatarUrl ? (
                      <img
                        src={self.avatarUrl}
                        alt={self.displayName}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      self.displayName.slice(0, 2).toUpperCase()
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">Profile Picture</div>
                    <p className="text-[11px] text-[#8ba1bd] mt-0.5">
                      PNG, JPG, WebP, or GIF · Strictly limited to <strong className="text-cyan-300">{activeLimits.maxAvatarMb} MB max</strong>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept={ALLOWED_IMAGE_MIME_TYPES.join(',')}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleAvatarUpload(f);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => avatarInputRef.current?.click()}
                    className="rounded-lg border border-cyan-400/50 bg-cyan-500/20 hover:bg-cyan-500/30 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:text-white transition-colors cursor-pointer"
                  >
                    {busy ? 'Uploading…' : 'Upload Avatar'}
                  </button>
                  {self.avatarUrl && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRemoveAvatar()}
                      className="rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 px-2.5 py-1.5 text-xs text-rose-300 cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>

              {/* Profile Banner Section */}
              <div className="rounded-xl border border-cyan-500/25 bg-[#0a1320]/85 p-4 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">Profile Banner</div>
                    <p className="text-[11px] text-[#8ba1bd] mt-0.5">
                      Personal banner displayed in sidebar · PNG, JPG, WebP, or GIF ·{' '}
                      <strong className="text-cyan-300">{activeLimits.maxBannerMb} MB max</strong>
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      ref={userBannerInputRef}
                      type="file"
                      accept={ALLOWED_IMAGE_MIME_TYPES.join(',')}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUserBannerUpload(f);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => userBannerInputRef.current?.click()}
                      className="rounded-lg border border-cyan-400/50 bg-cyan-500/20 hover:bg-cyan-500/30 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:text-white transition-colors cursor-pointer"
                    >
                      {busy ? 'Uploading…' : self.bannerUrl ? 'Change Banner' : 'Upload Banner'}
                    </button>
                    {self.bannerUrl && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRemoveUserBanner()}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 px-2.5 py-1.5 text-xs text-rose-300 cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {/* Banner Preview */}
                <div className="relative h-20 w-full rounded-lg overflow-hidden border border-cyan-500/20 bg-gradient-to-r from-[#071320] via-[#0b1929] to-[#08121f]">
                  <img
                    src={self.bannerUrl || '/default-banner.svg'}
                    alt="Banner preview"
                    className="h-full w-full object-cover"
                  />
                  {!self.bannerUrl && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-[1px]">
                      <span className="rounded bg-black/70 border border-cyan-500/30 px-2.5 py-1 text-[11px] font-mono text-cyan-200">
                        Default Banner Active
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs text-[#8b95a7] mb-1">Username (Immutable Handle)</label>
                <input
                  type="text"
                  disabled
                  value={`@${self.username}`}
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] opacity-60 px-3 py-2 text-xs text-white font-mono"
                />
              </div>

              <div>
                <label className="block text-xs text-[#8b95a7] mb-1">Display Name</label>
                <input
                  type="text"
                  value={currentDisplayName}
                  onChange={(e) => setDraftDisplayName(e.target.value)}
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs text-[#8b95a7]">Bio</label>
                  <span className="text-[10px] font-mono text-[#6e778c]">
                    {currentBio.length}/500
                  </span>
                </div>
                <textarea
                  rows={4}
                  maxLength={500}
                  value={currentBio}
                  onChange={(e) => setDraftBio(e.target.value)}
                  placeholder="Write a paragraph about yourself…"
                  className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white leading-relaxed resize-y min-h-[84px] focus:border-cyan-400 focus:outline-none"
                />
              </div>

                <div className="pt-2 flex items-center justify-end gap-3">
                  {savedNotice && <span className="text-xs text-emerald-400">Saved ✓</span>}
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
                  >
                    {busy ? 'Saving…' : 'Save Profile'}
                  </button>
                </div>
              </form>

              {/* Security & Studio Quick Access */}
              <div className="rounded-xl border border-[#232a3b] bg-[#0d1017] p-4 space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                  Security &amp; Studio
                </div>
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white flex items-center gap-2">
                      <span>Two-Factor Authentication (TOTP 2FA)</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded ${
                          self.totpEnabled
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                            : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                        }`}
                      >
                        {self.totpEnabled ? 'ON' : 'OFF'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8b95a7] mt-0.5">
                      Protect your sovereign account with an authenticator app code.
                    </p>
                  </div>
                  {onOpenTotp && (
                    <button
                      type="button"
                      onClick={() => onOpenTotp()}
                      className="shrink-0 rounded-lg border border-cyan-500/30 bg-[#121e2e] hover:bg-[#1a2b42] px-3 py-1.5 text-xs font-medium text-cyan-200 hover:text-white transition-colors cursor-pointer"
                    >
                      {self.totpEnabled ? 'Manage 2FA' : 'Configure 2FA'}
                    </button>
                  )}
                </div>

                <div className="border-t border-[#1e2433] pt-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">Camera &amp; Effects Studio</div>
                    <p className="text-[11px] text-[#8b95a7] mt-0.5">
                      Configure background blur, virtual backdrops, and video framing before joining Voice Stage.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      useCameraEffectsStore.getState().setStudioOpen(true);
                      onClose();
                    }}
                    className="shrink-0 rounded-lg border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/30 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:text-white transition-colors cursor-pointer"
                  >
                    Open Studio
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'limits' && canManageGuild && (
            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* Media, Uploads & Quality Limits Card */}
              <form
                onSubmit={handleSaveLimits}
                className="rounded-xl border border-[#232a3b] bg-[#0d1017] p-4 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
                      Media, Uploads &amp; Quality Limits
                    </div>
                    <p className="text-[11px] text-[#8b95a7] mt-0.5">
                      Control attachment ceilings, profile assets, soundboard caps, message length, and Voice Stage streaming limits across the guild. Changes sync live.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={limitsBusy}
                    onClick={() => setDraftLimits({ ...DEFAULT_GUILD_LIMITS })}
                    className="shrink-0 rounded-lg border border-[#2b3449] bg-[#161b26] hover:bg-[#1e2535] px-2.5 py-1 text-[11px] font-medium text-[#b5bfd1] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Reset to Defaults
                  </button>
                </div>

                {/* Chat & File Uploads */}
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-[#b5bfd1]">Chat &amp; File Attachments</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Max File Size (MB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxAttachmentMb.min}–{GUILD_LIMITS_BOUNDS.maxAttachmentMb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxAttachmentMb.min}
                        max={GUILD_LIMITS_BOUNDS.maxAttachmentMb.max}
                        value={currentLimits.maxAttachmentMb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxAttachmentMb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Files / Message <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.min}–{GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.min}
                        max={GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.max}
                        value={currentLimits.maxAttachmentsPerMessage}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxAttachmentsPerMessage: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Max Message Chars <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxMessageLength.min}–{GUILD_LIMITS_BOUNDS.maxMessageLength.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxMessageLength.min}
                        max={GUILD_LIMITS_BOUNDS.maxMessageLength.max}
                        step={100}
                        value={currentLimits.maxMessageLength}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxMessageLength: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Profiles, Soundboard & Backups */}
                <div className="space-y-2 pt-2 border-t border-[#1e2433]">
                  <div className="text-[11px] font-semibold text-[#b5bfd1]">Profiles, Soundboard &amp; Vault Backups</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Max Avatar (MB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxAvatarMb.min}–{GUILD_LIMITS_BOUNDS.maxAvatarMb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxAvatarMb.min}
                        max={GUILD_LIMITS_BOUNDS.maxAvatarMb.max}
                        value={currentLimits.maxAvatarMb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxAvatarMb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Max Banner (MB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxBannerMb.min}–{GUILD_LIMITS_BOUNDS.maxBannerMb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxBannerMb.min}
                        max={GUILD_LIMITS_BOUNDS.maxBannerMb.max}
                        value={currentLimits.maxBannerMb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxBannerMb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Backup Upload (MB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxBackupUploadMb.min}–{GUILD_LIMITS_BOUNDS.maxBackupUploadMb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxBackupUploadMb.min}
                        max={GUILD_LIMITS_BOUNDS.maxBackupUploadMb.max}
                        step={10}
                        value={currentLimits.maxBackupUploadMb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxBackupUploadMb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Soundboard Size (KB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxSoundboardKb.min}–{GUILD_LIMITS_BOUNDS.maxSoundboardKb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxSoundboardKb.min}
                        max={GUILD_LIMITS_BOUNDS.maxSoundboardKb.max}
                        step={64}
                        value={currentLimits.maxSoundboardKb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxSoundboardKb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Soundboard Clip (sec) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.min}–{GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.min}
                        max={GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.max}
                        step={0.5}
                        value={currentLimits.maxSoundboardDurationSec}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxSoundboardDurationSec: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Custom Emojis */}
                <div className="space-y-2 pt-2 border-t border-[#1e2433]">
                  <div className="text-[11px] font-semibold text-[#b5bfd1]">Custom Emojis</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Max Emoji Size (KB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.min}–{GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.min}
                        max={GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.max}
                        step={64}
                        value={currentLimits.maxCustomEmojiKb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxCustomEmojiKb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Max Custom Emojis <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxCustomEmojis.min}–{GUILD_LIMITS_BOUNDS.maxCustomEmojis.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxCustomEmojis.min}
                        max={GUILD_LIMITS_BOUNDS.maxCustomEmojis.max}
                        step={10}
                        value={currentLimits.maxCustomEmojis}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxCustomEmojis: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Room Entry Sound Clips */}
                <div className="space-y-2 pt-2 border-t border-[#1e2433]">
                  <div className="text-[11px] font-semibold text-[#b5bfd1]">Room Entry Sound Clips</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Entry Clip Size (KB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxEntrySoundKb.min}–{GUILD_LIMITS_BOUNDS.maxEntrySoundKb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxEntrySoundKb.min}
                        max={GUILD_LIMITS_BOUNDS.maxEntrySoundKb.max}
                        step={64}
                        value={currentLimits.maxEntrySoundKb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxEntrySoundKb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Entry Clip Duration (sec) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.min}–{GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.min}
                        max={GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.max}
                        step={0.5}
                        value={currentLimits.maxEntrySoundDurationSec}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxEntrySoundDurationSec: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Personal Notification Sounds */}
                <div className="space-y-2 pt-2 border-t border-[#1e2433]">
                  <div className="text-[11px] font-semibold text-[#b5bfd1]">Personal Notification Sounds</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Sound Size (KB) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.min}–{GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.min}
                        max={GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.max}
                        step={64}
                        value={currentLimits.maxNotificationSoundKb}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxNotificationSoundKb: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Clip Duration (sec) <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.min}–{GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.min}
                        max={GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.max}
                        step={0.5}
                        value={currentLimits.maxNotificationSoundDurationSec}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxNotificationSoundDurationSec: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Custom Sounds / User <span className="text-[#5e6778]">({GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.min}–{GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.max})</span>
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.min}
                        max={GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.max}
                        step={1}
                        value={currentLimits.maxNotificationSoundsPerUser}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxNotificationSoundsPerUser: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Voice Stage Quality Ceilings */}
                <div className="space-y-2 pt-2 border-t border-[#1e2433]">
                  <div className="text-[11px] font-semibold text-[#b5bfd1]">Voice Stage Quality Ceilings</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">Max Screen Res</label>
                      <select
                        value={currentLimits.maxScreenShareResolution}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxScreenShareResolution: e.target.value as ScreenShareResolution,
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      >
                        {SCREEN_SHARE_RESOLUTIONS.map((r) => (
                          <option key={r} value={r}>
                            {r === 'source' ? '4K / Source' : r}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">Max Screen FPS</label>
                      <select
                        value={currentLimits.maxScreenShareFps}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxScreenShareFps: Number(e.target.value) as ScreenShareFps,
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      >
                        {SCREEN_SHARE_FPS_OPTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f} FPS
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">Max Camera Res</label>
                      <select
                        value={currentLimits.maxCameraResolution}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxCameraResolution: e.target.value as CameraResolution,
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      >
                        {CAMERA_RESOLUTIONS.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">Max Camera FPS</label>
                      <select
                        value={currentLimits.maxCameraFps}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxCameraFps: Number(e.target.value) as CameraFps,
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      >
                        {CAMERA_FPS_OPTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f} FPS
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-[11px] text-[#8b95a7] mb-1">
                        Max Concurrent Streams / Room ({GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.min}–{GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.max})
                      </label>
                      <input
                        type="number"
                        min={GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.min}
                        max={GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.max}
                        value={currentLimits.maxConcurrentStreamsPerRoom}
                        onChange={(e) =>
                          setDraftLimits({
                            ...currentLimits,
                            maxConcurrentStreamsPerRoom: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                      <p className="text-[10px] text-[#7f8aa0] mt-1">
                        Caps simultaneous cameras + screen shares per voice room to keep P2P mesh bandwidth smooth.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-1">
                  {limitsNotice && <span className="text-xs text-emerald-400">{limitsNotice}</span>}
                  <button
                    type="submit"
                    disabled={limitsBusy}
                    className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
                  >
                    {limitsBusy ? 'Saving…' : 'Save Media & Quality Limits'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {tab === 'guild' && (
            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {canManageGuild && (
                <>
                  {/* Top-Left Guild Banner Upload Section */}
                  <div className="rounded-xl border border-cyan-500/25 bg-[#0a1320]/85 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-white">
                          Guild Top-Left Banner (Owner / Admin)
                        </div>
                        <p className="text-[11px] text-[#8ba1bd] mt-0.5">
                          Displayed in the top-left sidebar header · PNG, JPG, WebP, or GIF ·{' '}
                          <strong className="text-cyan-300">{activeLimits.maxBannerMb} MB max</strong>
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          ref={bannerInputRef}
                          type="file"
                          accept={ALLOWED_IMAGE_MIME_TYPES.join(',')}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleBannerUpload(f);
                            e.target.value = '';
                          }}
                          className="hidden"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => bannerInputRef.current?.click()}
                          className="rounded-lg border border-cyan-400/50 bg-cyan-500/20 hover:bg-cyan-500/30 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:text-white transition-colors cursor-pointer"
                        >
                          {busy ? 'Uploading…' : guild?.iconUrl ? 'Change Banner' : 'Upload Banner'}
                        </button>
                        {guild?.iconUrl && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRemoveBanner()}
                            className="rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 px-2.5 py-1.5 text-xs text-rose-300 cursor-pointer"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Live Top-Left Banner Preview */}
                    <div className="relative h-24 w-full max-w-64 rounded-xl border border-cyan-500/30 bg-[#080e17] overflow-hidden flex flex-col items-center justify-center p-2">
                      <img
                        src={guild?.iconUrl || '/default-guild-banner.svg'}
                        alt="Guild banner preview"
                        className="absolute inset-0 w-full h-full object-cover opacity-80"
                      />
                      <div className="absolute inset-0 bg-gradient-to-b from-[#060b12]/25 via-[#070d16]/45 to-[#080e17]/80" />
                      {guild?.iconUrl ? (
                        <span className="relative z-10 rounded-md border border-cyan-400/40 bg-[#071824]/90 px-2 py-0.5 text-[10px] font-semibold text-cyan-200">
                          {guild.name} · Banner Active
                        </span>
                      ) : (
                        <span className="relative z-10 rounded bg-black/70 border border-cyan-500/30 px-2.5 py-1 text-[11px] font-mono text-cyan-200">
                          Default Banner Active
                        </span>
                      )}
                    </div>
                  </div>

                  <form onSubmit={(e) => void handleSaveGuild(e)} className="space-y-3.5">
                    <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                      Sovereign Guild Identity
                    </div>
                    <div>
                      <label className="block text-xs text-[#8b95a7] mb-1">Guild Name</label>
                      <input
                        type="text"
                        value={currentGuildName}
                        onChange={(e) => setDraftGuildName(e.target.value)}
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#8b95a7] mb-1">Description</label>
                      <input
                        type="text"
                        value={currentGuildDesc}
                        onChange={(e) => setDraftGuildDesc(e.target.value)}
                        className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-3">
                      {savedNotice && <span className="text-xs text-emerald-400">Saved ✓</span>}
                      <button
                        type="submit"
                        disabled={busy}
                        className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
                      >
                        Save Guild Info
                      </button>
                    </div>
                  </form>
                </>
              )}

              {canManageChannels && (
                <div className="space-y-2 border-t border-[#232a3b] pt-4">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                    Guild Channels ({guildChannels.length})
                  </div>
                  <div className="space-y-1.5">
                    {guildChannels.map((ch) => (
                      <div
                        key={ch.id}
                        className="flex items-center justify-between rounded-xl border border-[#232a3b] bg-[#0b0d12] px-3.5 py-2"
                      >
                        <div>
                          <span className="text-xs font-medium text-white">#{ch.name}</span>
                          <span className="ml-2 rounded bg-[#161a24] px-1.5 py-0.5 text-[10px] font-mono text-[#8b95a7]">
                            {ch.type}
                          </span>
                        </div>
                        {ch.name === 'general' ? (
                          <span className="text-[10px] font-mono text-[#6e778c]">default</span>
                        ) : confirmDeleteChannelId === ch.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteChannel(ch.id)}
                              className="rounded bg-rose-600 hover:bg-rose-500 px-2 py-0.5 text-[11px] text-white cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteChannelId(null)}
                              className="rounded border border-[#232a3b] bg-[#161a24] px-2 py-0.5 text-[11px] text-[#9aa3b5] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteChannelId(ch.id)}
                            className="rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-0.5 text-[11px] text-rose-300 cursor-pointer"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {isOwner && (
                <div className="space-y-3 border-t border-rose-500/25 pt-5 mt-6">
                  <div className="flex items-center gap-2">
                    <span className="flex h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
                    <div className="text-xs font-semibold uppercase tracking-wider text-rose-400">
                      Danger Zone · Sovereign Instance Owner
                    </div>
                  </div>

                  {disbandError && (
                    <div className="rounded-lg border border-rose-500/50 bg-rose-500/10 p-3 text-xs text-rose-300">
                      {disbandError}
                    </div>
                  )}

                  {disbandSuccess ? (
                    <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 p-4 text-center space-y-2">
                      <div className="text-sm font-semibold text-emerald-300">
                        Guild Disbanded Successfully
                      </div>
                      <p className="text-xs text-emerald-400/80">
                        The instance has been wiped clean. Reloading into initial setup...
                      </p>
                      <div className="inline-block animate-spin text-emerald-400 text-sm">⟳</div>
                    </div>
                  ) : disbandStage === 'idle' ? (
                    <div className="rounded-xl border border-rose-500/30 bg-[#160b11]/70 p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-white flex items-center gap-2">
                          <span>Disband Guild &amp; Start From Scratch</span>
                          <span className="rounded bg-rose-500/20 text-rose-300 px-1.5 py-0.5 text-[10px] font-mono border border-rose-500/30">
                            Permanent
                          </span>
                        </div>
                        <p className="text-[11px] text-[#9ba8bc] max-w-md leading-relaxed">
                          Permanently delete <strong className="text-white">{guild?.name}</strong> and all channels, messages, uploads, and member accounts. Wipes the instance clean back to its initial setup state.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setDisbandStage('warn1');
                          setDisbandError(null);
                          setDisbandPhrase('');
                        }}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/30 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:text-white transition-all cursor-pointer shrink-0"
                      >
                        Disband Guild...
                      </button>
                    </div>
                  ) : disbandStage === 'warn1' ? (
                    <div className="rounded-xl border-2 border-amber-500/60 bg-[#181105]/80 p-4 space-y-3 animate-in fade-in duration-200">
                      <div className="flex items-center gap-2 text-amber-300">
                        <svg className="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                        <span className="text-xs font-bold tracking-wide uppercase">
                          Warning 1 of 2: Are you completely sure?
                        </span>
                      </div>
                      <p className="text-xs text-amber-200/90 leading-relaxed">
                        You are about to disband <strong className="text-white">{guild?.name}</strong>. This will permanently destroy all channels, direct messages, attachments, AI configurations, and user accounts.
                      </p>
                      <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 p-2.5 text-[11px] text-amber-300/80">
                        ⚠️ <strong>This operation cannot be undone.</strong> Once deleted, all chat history and sovereign vault media are gone forever.
                      </div>
                      <div className="flex items-center justify-end gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setDisbandStage('idle');
                            setDisbandPhrase('');
                          }}
                          className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1f2637] px-3 py-1.5 text-xs text-[#9aa3b5] hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => setDisbandStage('warn2')}
                          className="rounded-lg border border-amber-500/50 bg-amber-500/20 hover:bg-amber-500/30 px-3.5 py-1.5 text-xs font-semibold text-amber-200 hover:text-white transition-colors cursor-pointer"
                        >
                          I Understand, Continue to Final Warning →
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border-2 border-rose-500/80 bg-[#1f0a10]/90 p-4 space-y-3.5 shadow-lg shadow-rose-950/40 animate-in fade-in duration-200">
                      <div className="flex items-center gap-2 text-rose-400">
                        <svg className="h-5 w-5 shrink-0 animate-pulse text-rose-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                        <span className="text-xs font-bold tracking-wide uppercase text-rose-200">
                          Final Warning (2 of 2): Confirm Factory Reset
                        </span>
                      </div>
                      <p className="text-xs text-rose-200/90 leading-relaxed">
                        To permanently disband this guild and reset this homelab instance to its original clean setup, please type <strong className="text-white underline decoration-rose-500">{guild?.name}</strong> below:
                      </p>
                      <div>
                        <input
                          type="text"
                          value={disbandPhrase}
                          onChange={(e) => setDisbandPhrase(e.target.value)}
                          placeholder={`Type "${guild?.name}" to confirm`}
                          disabled={disbandBusy}
                          className="w-full rounded-lg border border-rose-500/40 bg-[#0d0609] px-3 py-2 text-xs text-white placeholder:text-rose-500/30 focus:border-rose-400 focus:outline-none font-mono"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-3 pt-1">
                        <button
                          type="button"
                          disabled={disbandBusy}
                          onClick={() => {
                            setDisbandStage('idle');
                            setDisbandPhrase('');
                            setDisbandError(null);
                          }}
                          className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1f2637] px-3 py-1.5 text-xs text-[#9aa3b5] hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={
                            disbandBusy ||
                            (disbandPhrase.trim().toLowerCase() !== guild?.name?.trim().toLowerCase() &&
                              disbandPhrase.trim() !== 'DISBAND')
                          }
                          onClick={() => void handleDisbandGuild()}
                          className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:hover:bg-rose-600 px-4 py-1.5 text-xs font-bold text-white transition-all cursor-pointer shadow-md shadow-rose-950/60"
                        >
                          {disbandBusy ? 'Disbanding Instance...' : 'Permanently Disband & Start From Scratch'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'audit' && (
            <div className="flex-1 flex flex-col min-h-0 p-5 space-y-3">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder="Filter audit log by action, actor, target, or IP…"
                  className="flex-1 rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                />
              </div>

              {/* Action Category Filter Pills */}
              <div className="flex flex-wrap gap-1.5 pb-1 border-b border-[#232a3b]/60">
                {(
                  [
                    ['ALL', 'All Events'],
                    ['MODERATION', 'Moderation'],
                    ['ROLES', 'Roles & RBAC'],
                    ['CHANNELS', 'Channels'],
                    ['BOTS_WEBHOOKS', 'Bots & Webhooks'],
                    ['GUILD', 'Guild & Invites'],
                  ] as const
                ).map(([catKey, label]) => (
                  <button
                    key={catKey}
                    type="button"
                    onClick={() => setAuditCategory(catKey)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-all cursor-pointer ${
                      auditCategory === catKey
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'bg-[#161a24] text-[#8b95a7] hover:bg-[#1e2330] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {filteredLogs.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#6e778c]">
                    No security audit events match your filter.
                  </div>
                ) : (
                  filteredLogs.map((log) => {
                    const isExpanded = expandedLogId === log.id;
                    const hasDetails = log.details && Object.keys(log.details).length > 0;
                    const isDestructive =
                      log.action.includes('DELETE') ||
                      log.action === 'MEMBER_BAN' ||
                      log.action === 'MEMBER_KICK';
                    const isUpdate = log.action.includes('UPDATE');

                    const badgeClass = isDestructive
                      ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                      : isUpdate
                        ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                        : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';

                    return (
                      <div
                        key={log.id}
                        onClick={() => hasDetails && setExpandedLogId(isExpanded ? null : log.id)}
                        className={`rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3 text-xs transition-all ${
                          hasDetails ? 'cursor-pointer hover:border-indigo-500/40' : ''
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badgeClass}`}>
                                {log.action}
                              </span>
                              <span className="font-semibold text-white truncate">{log.target}</span>
                              {hasDetails && (
                                <span className="text-[10px] text-indigo-400 opacity-75">
                                  {isExpanded ? '▲ Hide details' : '▼ View details'}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#8b95a7] mt-1 flex items-center gap-2 flex-wrap">
                              <span>
                                by <strong className="text-white">@{log.actor.username}</strong>
                              </span>
                              {log.ipAddress && (
                                <span className="font-mono text-[#6e778c]">· IP {log.ipAddress}</span>
                              )}
                            </div>
                          </div>
                          <span className="text-[10px] font-mono text-[#6e778c] shrink-0 whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleString()}
                          </span>
                        </div>

                        {/* Expandable JSON payload details */}
                        {isExpanded && hasDetails && (
                          <div className="mt-2.5 rounded-lg border border-[#1e2538] bg-[#07090e] p-2.5 font-mono text-[11px] text-[#9aa3b5] overflow-x-auto">
                            <pre className="whitespace-pre-wrap">{JSON.stringify(log.details, null, 2)}</pre>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {(tab === 'members' || tab === 'bans') && (
            <div className="flex-1 flex flex-col min-h-0 p-5 space-y-4">
              {/* Header and Filter Controls */}
              <div className="space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 bg-[#0b0d12] p-1 rounded-xl border border-[#232a3b]">
                    {(['ALL', 'ACTIVE', 'KICKED', 'BANNED'] as const).map((filter) => {
                      const count =
                        filter === 'ALL'
                          ? allAccounts.length
                          : filter === 'ACTIVE'
                            ? activeCount
                            : filter === 'KICKED'
                              ? kickedCount
                              : bannedCount;
                      const active = memberFilter === filter;
                      return (
                        <button
                          key={filter}
                          type="button"
                          onClick={() => setMemberFilter(filter)}
                          className={`px-3 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                            active
                              ? 'bg-indigo-600 text-white shadow-sm'
                              : 'text-[#8b95a7] hover:text-white hover:bg-[#161a24]'
                          }`}
                        >
                          {filter === 'ALL' && `All (${count})`}
                          {filter === 'ACTIVE' && `Active (${count})`}
                          {filter === 'KICKED' && `Kicked (${count})`}
                          {filter === 'BANNED' && `Banned (${count})`}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={loadGovernanceMembers}
                    className="text-xs text-indigo-400 hover:text-indigo-300 px-2 py-1 rounded bg-indigo-500/10 border border-indigo-500/20 cursor-pointer"
                  >
                    ↻ Refresh
                  </button>
                </div>

                <div>
                  <input
                    type="text"
                    value={memberQuery}
                    onChange={(e) => setMemberQuery(e.target.value)}
                    placeholder="Search accounts by display name, @username, nickname…"
                    className="w-full rounded-lg border border-[#232a3b] bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Accounts List */}
              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {governanceMembers === null ? (
                  <div className="py-12 text-center text-xs text-[#6e778c]">Loading account records…</div>
                ) : filteredMembers.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#6e778c]">
                    {memberQuery.trim()
                      ? 'No member accounts match your search filter.'
                      : memberFilter === 'KICKED'
                        ? 'No kicked or orphaned accounts found on this instance.'
                        : memberFilter === 'BANNED'
                          ? 'No members are currently banned.'
                          : 'No accounts found.'}
                  </div>
                ) : (
                  filteredMembers.map((m) => {
                    const isMe = m.id === self.id;
                    const isProtected = m.isInstanceAdmin;
                    const isBusy = governanceBusyId === m.id;
                    const canResetPassword =
                      canAdminister &&
                      !isMe &&
                      !m.isInstanceAdmin &&
                      m.status !== 'banned' &&
                      (isOwner || !m.hasAdminPermission);
                    const generatedReset = generatedResetLinks[m.id];

                    const cardBorder =
                      m.status === 'banned'
                        ? 'border-rose-500/25 bg-[#0e1017]'
                        : m.status === 'kicked'
                          ? 'border-amber-500/25 bg-[#0e1017]'
                          : 'border-[#232a3b] bg-[#0b0d12]';

                    const avatarRing =
                      m.status === 'banned'
                        ? 'ring-rose-500/40 text-rose-300 bg-rose-500/10'
                        : m.status === 'kicked'
                          ? 'ring-amber-500/40 text-amber-300 bg-amber-500/10'
                          : 'ring-emerald-500/40 text-emerald-300 bg-emerald-500/10';

                    return (
                      <div
                        key={m.id}
                        className={`rounded-xl border ${cardBorder} p-3 text-xs space-y-2 transition-all`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          {/* Member Details */}
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`h-10 w-10 rounded-full overflow-hidden shrink-0 flex items-center justify-center text-xs font-bold ring-1 ${avatarRing}`}
                            >
                              {m.avatarUrl ? (
                                <img src={m.avatarUrl} alt={m.displayName} className="h-full w-full object-cover" />
                              ) : (
                                m.displayName.slice(0, 2).toUpperCase()
                              )}
                            </div>

                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-white truncate">{m.displayName}</span>
                                <span className="text-[11px] text-[#7f95b0]">@{m.username}</span>

                                {m.isInstanceAdmin && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-rose-500/20 border border-rose-500/40 text-rose-300">
                                    👑 Owner
                                  </span>
                                )}
                                {!m.isInstanceAdmin && m.hasAdminPermission && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-indigo-500/20 border border-indigo-500/40 text-indigo-300">
                                    Admin
                                  </span>
                                )}
                                {m.totpEnabled && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
                                    2FA
                                  </span>
                                )}
                                {m.activePasswordResetExpiresAt && (
                                  <span
                                    className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-amber-500/15 border border-amber-500/30 text-amber-300"
                                    title={`One-time reset link active until ${new Date(m.activePasswordResetExpiresAt).toLocaleString()}`}
                                  >
                                    Reset Link Active
                                  </span>
                                )}

                                {m.status === 'active' && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                                    ● Active Member
                                  </span>
                                )}
                                {m.status === 'kicked' && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-amber-500/15 border border-amber-500/30 text-amber-300">
                                    ● Kicked / Inactive
                                  </span>
                                )}
                                {m.status === 'banned' && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-rose-500/15 border border-rose-500/30 text-rose-300">
                                    ● Banned
                                  </span>
                                )}
                              </div>

                              <div className="text-[11px] text-[#8b95a7] mt-1 flex items-center gap-2 flex-wrap">
                                {m.status === 'active' && (
                                  <span>
                                    {m.nickname && (
                                      <span className="text-white mr-1.5">Nick: &quot;{m.nickname}&quot; ·</span>
                                    )}
                                    Joined {new Date(m.joinedAt || m.createdAt).toLocaleDateString()}
                                  </span>
                                )}
                                {m.status === 'kicked' && (
                                  <span className="text-amber-300/80">
                                    No guild membership · Registered {new Date(m.createdAt).toLocaleDateString()} · Username reserved
                                  </span>
                                )}
                                {m.status === 'banned' && m.ban && (
                                  <span>
                                    {m.ban.reason ? (
                                      <span className="text-rose-300">Reason: &quot;{m.ban.reason}&quot;</span>
                                    ) : (
                                      <span className="italic text-[#6e778c]">No reason specified</span>
                                    )}
                                    <span className="text-[#6e778c]">
                                      {' '}· Banned by @{m.ban.bannedBy.username} on{' '}
                                      {new Date(m.ban.createdAt).toLocaleDateString()}
                                    </span>
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Action Buttons */}
                          <div className="flex items-center gap-1.5 shrink-0">
                            {isMe ? (
                              <span className="text-[11px] text-[#6e778c] px-2 py-1 italic">(You)</span>
                            ) : isProtected ? (
                              <span className="text-[11px] text-[#6e778c] px-2 py-1 italic">(Protected)</span>
                            ) : (
                              <>
                                {m.status === 'active' && (
                                  <>
                                    {canModerateMembers && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setConfirmPurgeMember(null);
                                          setConfirmBanMember(null);
                                          setResetTargetMember(null);
                                          setConfirmKickMember(m);
                                        }}
                                        className="rounded-lg border border-[#3b4356] bg-[#161a24] hover:bg-[#1f2637] hover:border-amber-500/50 px-2 py-1 text-xs text-[#9aa3b5] hover:text-amber-300 disabled:opacity-50 transition-all cursor-pointer"
                                        title={`Kick @${m.username} from guild`}
                                      >
                                        Kick
                                      </button>
                                    )}
                                    {canModerateMembers && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setConfirmPurgeMember(null);
                                          setConfirmKickMember(null);
                                          setResetTargetMember(null);
                                          setBanReason('');
                                          setConfirmBanMember(m);
                                        }}
                                        className="rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2 py-1 text-xs text-rose-300 disabled:opacity-50 transition-all cursor-pointer"
                                        title={`Ban @${m.username} from guild`}
                                      >
                                        Ban
                                      </button>
                                    )}
                                  </>
                                )}

                                {m.status === 'kicked' && (
                                  <>
                                    {canModerateMembers && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleRestoreMember(m.id)}
                                        className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/30 px-2.5 py-1 text-xs font-medium text-emerald-300 disabled:opacity-50 transition-all cursor-pointer"
                                        title={`Re-admit @${m.username} back into the guild`}
                                      >
                                        {isBusy ? 'Restoring…' : 'Restore to Guild'}
                                      </button>
                                    )}
                                    {canModerateMembers && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setConfirmPurgeMember(null);
                                          setConfirmKickMember(null);
                                          setResetTargetMember(null);
                                          setBanReason('');
                                          setConfirmBanMember(m);
                                        }}
                                        className="rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2 py-1 text-xs text-rose-300 disabled:opacity-50 transition-all cursor-pointer"
                                        title={`Ban @${m.username}`}
                                      >
                                        Ban
                                      </button>
                                    )}
                                  </>
                                )}

                                {m.status === 'banned' && canModerateMembers && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleUnban(m.id)}
                                    className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/25 px-2.5 py-1 text-xs font-medium text-emerald-300 disabled:opacity-50 transition-all cursor-pointer"
                                  >
                                    {isBusy ? 'Revoking…' : 'Revoke Ban'}
                                  </button>
                                )}

                                {canResetPassword && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setConfirmPurgeMember(null);
                                      setConfirmKickMember(null);
                                      setConfirmBanMember(null);
                                      setResetExpiresInMinutes(30);
                                      setResetClearTotp(false);
                                      setResetTargetMember((prev) => (prev?.id === m.id ? null : m));
                                    }}
                                    className="rounded-lg border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 px-2 py-1 text-xs font-medium text-indigo-300 disabled:opacity-50 transition-all cursor-pointer"
                                    title={`Generate a one-time password reset link for @${m.username}`}
                                  >
                                    Reset Password
                                  </button>
                                )}

                                {(canManageGuild || self.isInstanceAdmin) && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setConfirmKickMember(null);
                                      setConfirmBanMember(null);
                                      setResetTargetMember(null);
                                      setConfirmPurgeMember(m);
                                    }}
                                    className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-600 hover:text-white px-2 py-1 text-xs font-medium text-rose-300 disabled:opacity-50 transition-all cursor-pointer"
                                    title={`Permanently delete @${m.username}'s account and free the username`}
                                  >
                                    Purge Account
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {/* Inline Confirmation: Purge Account */}
                        {confirmPurgeMember?.id === m.id && (
                          <div className="rounded-xl border border-rose-500/50 bg-rose-950/30 p-3 space-y-2 animate-in fade-in duration-150">
                            <div className="text-xs text-rose-200">
                              <strong>Permanently delete account @{m.username}?</strong> This will erase all user records, sessions, and messages from the database, and immediately free the username for registration.
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handlePurgeAccount(m.id)}
                                className="rounded bg-rose-600 hover:bg-rose-500 px-3 py-1 text-xs font-semibold text-white transition-colors cursor-pointer"
                              >
                                {isBusy ? 'Purging…' : 'Yes, Purge Account'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmPurgeMember(null)}
                                className="rounded border border-[#232a3b] bg-[#161a24] hover:bg-[#1d2331] px-3 py-1 text-xs text-[#c2c9d6] transition-colors cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Inline Confirmation: Kick Member */}
                        {confirmKickMember?.id === m.id && (
                          <div className="rounded-xl border border-amber-500/50 bg-amber-950/30 p-3 space-y-2 animate-in fade-in duration-150">
                            <div className="text-xs text-amber-200">
                              <strong>Kick @{m.username} from guild?</strong> Their active sessions and real-time connections will be terminated. Their account remains registered and can be restored or purged later.
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleKickMember(m.id)}
                                className="rounded bg-amber-600 hover:bg-amber-500 px-3 py-1 text-xs font-semibold text-white transition-colors cursor-pointer"
                              >
                                {isBusy ? 'Kicking…' : 'Confirm Kick'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmKickMember(null)}
                                className="rounded border border-[#232a3b] bg-[#161a24] hover:bg-[#1d2331] px-3 py-1 text-xs text-[#c2c9d6] transition-colors cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Inline Confirmation: Ban Member */}
                        {confirmBanMember?.id === m.id && (
                          <div className="rounded-xl border border-rose-500/50 bg-rose-950/30 p-3 space-y-2 animate-in fade-in duration-150">
                            <div className="text-xs text-rose-200">
                              <strong>Permanently Ban @{m.username}?</strong> All sessions will be revoked and they will be barred from re-entering the guild.
                            </div>
                            <input
                              type="text"
                              value={banReason}
                              onChange={(e) => setBanReason(e.target.value)}
                              placeholder="Reason for ban (optional)"
                              className="w-full rounded border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-rose-500"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleBanMember(m.id)}
                                className="rounded bg-rose-600 hover:bg-rose-500 px-3 py-1 text-xs font-semibold text-white transition-colors cursor-pointer"
                              >
                                {isBusy ? 'Banning…' : 'Confirm Ban'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmBanMember(null)}
                                className="rounded border border-[#232a3b] bg-[#161a24] hover:bg-[#1d2331] px-3 py-1 text-xs text-[#c2c9d6] transition-colors cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Inline Panel: Generate One-Time Password Reset Link */}
                        {resetTargetMember?.id === m.id && (
                          <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/25 p-3 space-y-2.5 animate-in fade-in duration-150">
                            <div className="text-xs text-indigo-100">
                              <strong>Generate a one-time password reset link for @{m.username}</strong>
                              <p className="text-[11px] text-[#9ca6ba] mt-0.5">
                                Share this link privately with the user. Generating a new link replaces any previous unused link, and completing the reset signs out all of their active sessions.
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                              <label className="flex items-center gap-2 text-[11px] text-[#c2c9d6]">
                                <span>Expires in</span>
                                <select
                                  value={resetExpiresInMinutes}
                                  onChange={(e) => setResetExpiresInMinutes(Number(e.target.value))}
                                  className="rounded border border-[#232a3b] bg-[#0b0d12] px-2 py-1 text-xs text-white focus:border-indigo-500 focus:outline-none"
                                >
                                  <option value={15}>15 minutes</option>
                                  <option value={30}>30 minutes</option>
                                  <option value={60}>1 hour</option>
                                  <option value={24 * 60}>24 hours</option>
                                </select>
                              </label>

                              {m.totpEnabled && (
                                <label className="flex items-center gap-1.5 text-[11px] text-amber-200 cursor-pointer select-none">
                                  <input
                                    type="checkbox"
                                    checked={resetClearTotp}
                                    onChange={(e) => setResetClearTotp(e.target.checked)}
                                    className="rounded border-[#3b4356] bg-[#0b0d12] accent-amber-500"
                                  />
                                  <span>Also disable 2FA (TOTP)</span>
                                </label>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleCreatePasswordReset(m.id)}
                                className="rounded bg-indigo-600 hover:bg-indigo-500 px-3 py-1 text-xs font-semibold text-white transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                {isBusy ? 'Generating…' : 'Generate Reset Link'}
                              </button>
                              {m.activePasswordResetExpiresAt && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleRevokePasswordReset(m.id)}
                                  className="rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-3 py-1 text-xs font-medium text-amber-200 transition-colors disabled:opacity-50 cursor-pointer"
                                >
                                  Revoke Active Link
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setResetTargetMember(null)}
                                className="rounded border border-[#232a3b] bg-[#161a24] hover:bg-[#1d2331] px-3 py-1 text-xs text-[#c2c9d6] transition-colors cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Inline Banner: Newly Generated One-Time Password Reset Link */}
                        {generatedReset && (
                          <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3 space-y-2 animate-in fade-in duration-150">
                            <div className="flex items-center justify-between gap-2">
                              <div className="text-xs text-emerald-200 font-medium">
                                One-time reset link for @{generatedReset.username}
                                {generatedReset.clearTotp && (
                                  <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] bg-amber-500/20 border border-amber-500/40 text-amber-200">
                                    Will disable 2FA
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setGeneratedResetLinks((prev) => {
                                    const next = { ...prev };
                                    delete next[m.id];
                                    return next;
                                  })
                                }
                                className="text-[11px] text-[#8b95a7] hover:text-white cursor-pointer"
                              >
                                Dismiss
                              </button>
                            </div>

                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                readOnly
                                value={generatedReset.url}
                                onFocus={(e) => e.currentTarget.select()}
                                className="flex-1 min-w-0 rounded border border-[#232a3b] bg-[#0b0d12] px-2.5 py-1.5 font-mono text-[11px] text-emerald-200 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => void copyResetLink(m.id, generatedReset.url)}
                                className="shrink-0 rounded bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors cursor-pointer"
                              >
                                {copiedResetUserId === m.id ? 'Copied!' : 'Copy Link'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRevokePasswordReset(m.id)}
                                className="shrink-0 rounded border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1.5 text-xs text-rose-300 transition-colors cursor-pointer"
                              >
                                Revoke
                              </button>
                            </div>

                            <p className="text-[11px] text-[#9ca6ba]">
                              Single-use · Expires {new Date(generatedReset.expiresAt).toLocaleString()} · Shown once (generate a new link if lost).
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {tab === 'audio' && (
            <NotificationSoundsTab
              guildMuted={guildMuted}
              setGuildMuted={setGuildMuted}
              browserPerm={browserPerm}
              setBrowserPerm={setBrowserPerm}
              pushSubscribed={pushSubscribed}
              pushBusy={pushBusy}
              setPushBusy={setPushBusy}
              togglePushSubscription={togglePushSubscription}
              isStandalone={isStandalone}
              canInstall={canInstall}
              swActive={swActive}
              installing={installing}
              setInstalling={setInstalling}
              triggerInstall={triggerInstall}
              desktopBridge={desktopBridge}
              onOpenHotkeys={() => setTab('hotkeys')}
              onOpenDesktopPreferences={desktopBridge ? () => setTab('desktop') : undefined}
            />
          )}

          {tab === 'hotkeys' && (
            <HotkeysSettingsTab
              onOpenDesktopPreferences={desktopBridge ? () => setTab('desktop') : undefined}
            />
          )}

          {tab === 'desktop' && desktopBridge && <DesktopSettingsTab />}

          {tab === 'roles' && canManageRoles && <RoleManagerPanel active embedded />}

          {tab === 'bots' && canManageBots && <BotStudioPanel active embedded />}

          {tab === 'webhooks' && canManageWebhooks && <WebhooksPanel active embedded />}

          {tab === 'emojis' && canManageEmojis && <EmojisSettingsTab />}

          {tab === 'appearance' && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
              {/* Top Banner */}
              <div className="flex items-center justify-between pb-3 border-b border-[#1c2230]">
                <div>
                  <h3 className="text-sm font-semibold text-white">Visual Themes, Atmosphere &amp; Typography</h3>
                  <p className="text-xs text-[#8b95a7] mt-0.5">
                    Customize your spatial theme environment, typeface stack, interface density, and chat font size. Settings persist in local storage.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={resetAppearanceDefaults}
                  className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1f2533] px-3 py-1 text-xs text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
                  title="Reset theme, typography and scale to defaults"
                >
                  ↺ Reset Defaults
                </button>
              </div>

              {/* Theme Selection */}
              <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-white flex items-center gap-2">
                      <span>Theme Presets</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-normal">
                        8-Color Editable · Auto-Saved
                      </span>
                    </div>
                    <div className="text-[11px] text-[#8b95a7]">
                      Click any color swatch on a preset to customize it. Changes save automatically.
                    </div>
                  </div>
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-mono border border-cyan-500/30 bg-cyan-950/40 text-cyan-300">
                    {themePresets.find((p) => p.id === currentTheme)?.name ?? 'Preset 2'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
                  {themePresets.map((preset) => {
                    const isSelected = currentTheme === preset.id;
                    return (
                      <div
                        key={preset.id}
                        className={`rounded-xl p-3 border transition-all duration-200 flex flex-col justify-between gap-3 ${
                          isSelected
                            ? 'border-cyan-400 bg-cyan-950/30 shadow-[0_0_16px_rgba(6,182,212,0.22)] ring-1 ring-cyan-400/50'
                            : 'border-[#232a3b] bg-[#0f131c] hover:border-cyan-500/40 hover:bg-[#131924]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-white flex items-center gap-1.5">
                            {preset.name}
                            {isSelected && <span className="text-cyan-400 text-[10px]">✓</span>}
                          </span>
                          <button
                            type="button"
                            onClick={() => setTheme(preset.id)}
                            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/50'
                                : 'border border-[#232a3b] bg-[#161a24] text-[#c2c9d6] hover:text-white hover:border-cyan-500/40 hover:bg-[#1c2333]'
                            }`}
                          >
                            {isSelected ? 'Selected' : 'Select'}
                          </button>
                        </div>

                        {/* Interactive 8-Color Palette Swatch Bar */}
                        <div className="w-full h-8 rounded-lg overflow-hidden flex border border-white/10 shadow-inner">
                          {CUSTOM_COLOR_SLOTS.map((slot) => {
                            const color = preset.colors[slot.key];
                            return (
                              <label
                                key={slot.key}
                                className="relative flex-1 h-full transition-transform hover:scale-105 hover:z-10 cursor-pointer"
                                style={{ backgroundColor: color }}
                                title={`${slot.label}: ${color.toUpperCase()} — Click to change`}
                              >
                                <input
                                  type="color"
                                  value={color}
                                  onClick={() => {
                                    if (!isSelected) setTheme(preset.id);
                                  }}
                                  onChange={(e) => setPresetColor(preset.id, slot.key, e.target.value)}
                                  aria-label={`${preset.name} ${slot.label} color`}
                                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Font Family Selection */}
              <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-white">Font Family</div>
                    <div className="text-[11px] text-[#8b95a7]">
                      Choose the primary typeface for UI elements, messages, and sidebars.
                    </div>
                  </div>
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-mono border border-cyan-500/30 bg-cyan-950/40 text-cyan-300">
                    {FONT_OPTIONS.find((f) => f.id === currentFontFamily)?.name ?? 'Custom'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  {FONT_OPTIONS.map((f) => {
                    const isSelected = currentFontFamily === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setFontFamily(f.id)}
                        className={`text-left rounded-xl p-3 border transition-all cursor-pointer flex flex-col justify-between gap-1.5 ${
                          isSelected
                            ? 'border-cyan-400 bg-cyan-950/30 shadow-[0_0_12px_rgba(6,182,212,0.18)]'
                            : 'border-[#232a3b] bg-[#0f131c] hover:border-cyan-500/40 hover:bg-[#131924]'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span
                            className="text-xs font-semibold text-white"
                            style={{ fontFamily: f.fontFamily }}
                          >
                            {f.name}
                          </span>
                          <span
                            className={`text-[9px] px-1.5 py-0.5 rounded font-medium ${
                              isSelected
                                ? 'bg-cyan-500/30 text-cyan-200 border border-cyan-400/40'
                                : 'bg-[#182130] text-[#7f94b0] border border-[#26354a]'
                            }`}
                          >
                            {f.tag}
                          </span>
                        </div>
                        <div
                          className="text-xs text-[#a0aec0] line-clamp-1 italic"
                          style={{ fontFamily: f.fontFamily }}
                        >
                          &ldquo;{f.sample}&rdquo;
                        </div>
                        <div className="text-[10px] text-[#6b7b95] line-clamp-1">
                          {f.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Unified Master Font & UI Scale + Collapsible Fine-Tune Drawer */}
              <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-white">Master Font &amp; UI Scale</div>
                    <div className="text-[11px] text-[#8b95a7]">
                      Sets a unified text and interface size across chat, channel headers, Kanban boards, sidebars, and modals.
                    </div>
                  </div>
                  <span className="font-mono text-xs text-cyan-300 font-semibold px-2 py-0.5 rounded bg-cyan-950/50 border border-cyan-500/30 shrink-0">
                    {isAllFontSizesSynced
                      ? `${currentFontSize}px (${currentFontSize === 14 ? 'Default' : currentFontSize < 14 ? 'Compact' : 'Enlarged'})`
                      : `Base ${currentFontSize}px · Custom`}
                  </span>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] text-[#6e778c] font-mono">11px</span>
                    <input
                      type="range"
                      min={11}
                      max={22}
                      step={1}
                      value={currentFontSize}
                      onChange={(e) => setFontSize(parseInt(e.target.value, 10))}
                      className="flex-1 accent-cyan-400 h-1.5 rounded bg-[#232a3b] cursor-pointer"
                    />
                    <span className="text-[11px] text-[#6e778c] font-mono">22px</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      { label: 'Compact', size: 11 },
                      { label: 'Small', size: 12 },
                      { label: 'Snug', size: 13 },
                      { label: 'Default', size: 14 },
                      { label: 'Medium', size: 15 },
                      { label: 'Large', size: 17 },
                      { label: 'Extra Large', size: 19 },
                      { label: 'Huge', size: 21 },
                    ].map((p) => (
                      <button
                        key={p.size}
                        type="button"
                        onClick={() => setFontSize(p.size)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                          currentFontSize === p.size && isAllFontSizesSynced
                            ? 'bg-cyan-600 text-white shadow-[0_0_8px_rgba(6,182,212,0.4)]'
                            : 'border border-[#232a3b] bg-[#161a24] text-[#9aa3b5] hover:text-white hover:bg-[#1d2331]'
                        }`}
                      >
                        {p.label} ({p.size}px)
                      </button>
                    ))}
                  </div>
                </div>

                {/* Collapsible Fine-Tune Individual Areas Drawer */}
                <div className="rounded-xl border border-[#1d2433] bg-[#080b10] overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => setFineTuneOpen((v) => !v)}
                      className="flex items-center gap-2 text-left text-xs font-medium text-[#d8dde8] hover:text-white transition-colors cursor-pointer"
                    >
                      <span className="text-[10px] text-cyan-400 font-mono">
                        {fineTuneOpen ? '▾' : '▸'}
                      </span>
                      <span>Fine-Tune Individual Areas</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                          isAllFontSizesSynced
                            ? 'border-cyan-500/30 bg-cyan-950/40 text-cyan-300'
                            : 'border-amber-500/35 bg-amber-950/40 text-amber-300'
                        }`}
                      >
                        {isAllFontSizesSynced
                          ? `All Areas Synced (${currentFontSize}px)`
                          : 'Custom Area Overrides'}
                      </span>
                    </button>

                    {!isAllFontSizesSynced && (
                      <button
                        type="button"
                        onClick={syncAllFontSizes}
                        className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition-colors cursor-pointer"
                      >
                        Sync All to {currentFontSize}px
                      </button>
                    )}
                  </div>

                  {fineTuneOpen && (
                    <div className="border-t border-[#1d2433] p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                      {[
                        {
                          label: 'Chat Stream & Messages',
                          description: 'Messages, author headers, widgets & composer',
                          value: currentChatFontSize,
                          onChange: setChatFontSize,
                          accent: 'accent-cyan-400',
                          badgeClass: 'text-cyan-300 bg-cyan-950/50 border-cyan-500/30',
                        },
                        {
                          label: 'Channel Headers, Kanban & Top Panes',
                          description: 'Channel top bar, Kanban boards, Canvas notes & Voice stage',
                          value: currentWorkspaceFontSize,
                          onChange: setWorkspaceFontSize,
                          accent: 'accent-indigo-400',
                          badgeClass: 'text-indigo-300 bg-indigo-950/50 border-indigo-500/30',
                        },
                        {
                          label: 'Sidebars & Member Lists',
                          description: 'Left channel list, categories & right member roster',
                          value: currentSidebarFontSize,
                          onChange: setSidebarFontSize,
                          accent: 'accent-purple-400',
                          badgeClass: 'text-purple-300 bg-purple-950/50 border-purple-500/30',
                        },
                        {
                          label: 'Popups, Modals & Menus',
                          description: 'Settings, Ctrl+K Command Palette, Studios & popovers',
                          value: currentModalFontSize,
                          onChange: setModalFontSize,
                          accent: 'accent-emerald-400',
                          badgeClass: 'text-emerald-300 bg-emerald-950/50 border-emerald-500/30',
                        },
                      ].map((area) => (
                        <div
                          key={area.label}
                          className="rounded-lg border border-[#232a3b] bg-[#0b0d12] p-3 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white">{area.label}</div>
                              <div className="text-[10px] text-[#8b95a7]">{area.description}</div>
                            </div>
                            <span
                              className={`font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${area.badgeClass}`}
                            >
                              {area.value}px
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <span className="text-[10px] text-[#6e778c] font-mono">11</span>
                            <input
                              type="range"
                              min={11}
                              max={22}
                              step={1}
                              value={area.value}
                              onChange={(e) => area.onChange(parseInt(e.target.value, 10))}
                              className={`flex-1 ${area.accent} h-1.5 rounded bg-[#232a3b] cursor-pointer`}
                            />
                            <span className="text-[10px] text-[#6e778c] font-mono">22</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              </div>

              {/* Frozen Live Typography & Theme Preview Dock */}
              <div className="shrink-0 border-t border-[#232a3b] bg-[#0b0e16]/95 px-5 py-3">
                <div className="rounded-xl border border-cyan-500/30 bg-[#08101a] p-3 space-y-2 glow-cyan">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8ba1bd] pb-1.5 border-b border-cyan-500/20">
                    <span className="font-semibold text-cyan-300">Live Typography Preview</span>
                    <span className="font-mono text-[11px] text-[#7f94b0]">
                      Font: {FONT_OPTIONS.find((f) => f.id === currentFontFamily)?.name} · Master: {currentFontSize}px · Headers/Kanban: {currentWorkspaceFontSize}px · Sidebars: {currentSidebarFontSize}px · Popups: {currentModalFontSize}px · Chat: {currentChatFontSize}px
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-0.5">
                    {/* Sidebar Preview */}
                    <div className="rounded-lg border border-cyan-500/20 bg-[#060b12] p-2 space-y-1.5 sidebar-panel">
                      <div className="text-[10px] font-bold uppercase tracking-widest text-[#7f95b0] flex items-center justify-between">
                        <span>Sidebars</span>
                        <span className="text-purple-300 font-mono">{currentSidebarFontSize}px</span>
                      </div>

                      <div className="flex items-center gap-2 rounded-lg bg-cyan-950/40 px-2 py-1 text-xs text-white font-medium border border-cyan-400/30">
                        <span className="text-cyan-400 font-mono font-semibold">#</span>
                        <span className="truncate">general-discussion</span>
                      </div>

                      <div className="flex items-center gap-2 rounded-lg bg-[#0b1320] px-2 py-1 border border-cyan-500/20">
                        <div className="h-6 w-6 rounded-full bg-purple-500/30 ring-1 ring-purple-400 flex items-center justify-center text-[10px] font-bold text-white shrink-0">
                          MO
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white truncate">Mogwai</div>
                          <div className="text-[10px] text-[#7f95b0] truncate">@mogwai_agent</div>
                        </div>
                      </div>
                    </div>

                    {/* Headers & Kanban Preview */}
                    <div className="rounded-lg border border-cyan-500/20 bg-[#060b12] p-2 space-y-1.5 workspace-panel">
                      <div className="text-[10px] font-bold uppercase tracking-widest text-[#7f95b0] flex items-center justify-between">
                        <span>Headers &amp; Kanban</span>
                        <span className="text-indigo-300 font-mono">{currentWorkspaceFontSize}px</span>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-lg border border-cyan-500/20 bg-[#080f1a] px-2 py-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-cyan-400 font-mono text-sm">◈</span>
                          <span className="text-xs font-bold text-white truncate">project-board</span>
                        </div>
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-200 shrink-0">
                          Split
                        </span>
                      </div>

                      <div className="rounded-lg border border-cyan-500/20 bg-[#071019] p-1.5 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-white truncate">Ship scale sync</span>
                          <span className="rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase bg-amber-500/20 text-amber-300 shrink-0">
                            medium
                          </span>
                        </div>
                        <div className="text-[10px] text-[#6e778c]">by Mogwai</div>
                      </div>
                    </div>

                    {/* Chat Preview */}
                    <div className="rounded-lg border border-cyan-500/20 bg-[#060b12] p-2 space-y-1.5 flex flex-col justify-center chat-panel">
                      <div className="text-[10px] font-bold uppercase tracking-widest text-[#7f95b0] flex items-center justify-between">
                        <span>Chat Stream</span>
                        <span className="text-cyan-300 font-mono">{currentChatFontSize}px</span>
                      </div>

                      <div className="flex items-start gap-2 rounded-lg p-1.5 chat-message-bubble-bot">
                        <div className="relative shrink-0">
                          <div className="h-6 w-6 rounded-full bg-[#161a24] ring-1 ring-purple-500/75 flex items-center justify-center text-[10px] font-bold text-white">
                            MO
                          </div>
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-xs font-semibold text-[#a855f7]">Mogwai</span>
                            <span className="text-[9px] text-[#6e778c]">Just now</span>
                          </div>
                          <div
                            className="text-[#e6eef8] leading-snug break-words"
                            style={{ fontSize: `${currentChatFontSize}px` }}
                          >
                            Unified typography scale test.
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'backups' && isOwner && (
            <VaultBackupsTab
              guildName={guild?.name || 'Guildly'}
            />
          )}
        </div>
      </div>
    </ModalBackdrop>
  );
}
