'use client';

import type { ChannelType, PublicUser } from '@guildly/shared';
export { checkMessageMention, escapeRegex } from '@guildly/shared';

export interface PersonalNotification {
  id: string;
  messageId: string;
  channelId: string;
  channelName: string;
  channelType: ChannelType;
  author: PublicUser;
  content: string;
  type: 'mention' | 'everyone' | 'dm' | 'message';
  createdAt: string;
  read: boolean;
}

const STORAGE_KEY_NOTIFS = 'guildly:notifications:list';
const MAX_STORED_NOTIFICATIONS = 50;

/**
 * Loads recent notifications from localStorage.
 */
export function loadStoredNotifications(): PersonalNotification[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_NOTIFS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PersonalNotification[]).slice(0, MAX_STORED_NOTIFICATIONS) : [];
  } catch {
    return [];
  }
}

/**
 * Saves recent notifications to localStorage.
 */
export function persistNotifications(notifs: PersonalNotification[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      STORAGE_KEY_NOTIFS,
      JSON.stringify(notifs.slice(0, MAX_STORED_NOTIFICATIONS)),
    );
  } catch {}
}
