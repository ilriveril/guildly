import type { PrismaClient } from '@prisma/client';
import type { AppConfig } from './config';
import type { EventBus } from './realtime/bus';
import type { PresenceStore } from './realtime/presence';
import type { VoiceRoomManager } from './realtime/voice';
import type { VoiceMusicManager } from './realtime/music';
import type { VoiceWhiteboardManager } from './realtime/whiteboard';
import type { VoiceSoundboardManager } from './realtime/soundboard';
import type { MusicLibraryService } from './services/music-library';
import type { GuildService } from './services/guild';
import type { BackupService } from './services/backup/backup-service';
import type { SessionService } from './auth/session';
import type { PushNotificationService } from './services/push-notification';
import type { SemanticMemoryService } from './services/semantic-memory';
import type { KlipyService } from './services/klipy';
import type { CalendarReminderService } from './services/calendar-reminders';

export interface AppKeys {
  invite: Buffer;
  totp: Buffer;
  botVault: Buffer;
}

/** Dependencies shared by routes, the gateway and (later) AI workers. */
export interface AppContext {
  config: AppConfig;
  prisma: PrismaClient;
  keys: AppKeys;
  bus: EventBus;
  presence: PresenceStore;
  voice: VoiceRoomManager;
  music: VoiceMusicManager;
  whiteboard: VoiceWhiteboardManager;
  soundboard: VoiceSoundboardManager;
  musicLib: MusicLibraryService;
  guild: GuildService;
  backup: BackupService;
  sessions: SessionService;
  pushNotifications: PushNotificationService;
  semanticMemory: SemanticMemoryService;
  klipy: KlipyService;
  calendarReminders: CalendarReminderService;
}
