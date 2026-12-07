import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { canViewChannel, computePermissions } from '@guildly/shared';
import type { EventBus } from '../realtime/bus';
import type { GuildService } from './guild';
import type { PushNotificationService } from './push-notification';
import { expandCalendarEventOccurrences } from './calendar-recurrence';

const POLL_INTERVAL_MS = 30_000;
const LOOKAHEAD_MS = 25 * 60 * 60 * 1000; // Covers up to 1440m (24h) reminder offset
const LATE_GRACE_MS = 5 * 60 * 1000; // Deliver reminders up to 5 min past trigger time

function formatReminderOffset(minutesBefore: number): string {
  if (minutesBefore >= 1440) {
    const days = Math.round(minutesBefore / 1440);
    return days === 1 ? 'in 1 day' : `in ${days} days`;
  }
  if (minutesBefore >= 60) {
    const hours = Math.round(minutesBefore / 60);
    return hours === 1 ? 'in 1 hour' : `in ${hours} hours`;
  }
  return `in ${minutesBefore} min`;
}

export class CalendarReminderService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly bus: EventBus,
    private readonly guild: GuildService,
    private readonly pushNotifications: PushNotificationService,
    private readonly log?: FastifyBaseLogger,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, POLL_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let deliveredCount = 0;

    try {
      const nowMs = now.getTime();
      const windowStart = new Date(nowMs - LATE_GRACE_MS);
      const windowEnd = new Date(nowMs + LOOKAHEAD_MS);

      // Load events that might have an occurrence starting within [now - 5m, now + 25h]
      const events = await this.prisma.calendarEvent.findMany({
        where: {
          OR: [
            {
              recurrenceFreq: 'NONE',
              startAt: { gte: windowStart, lte: windowEnd },
            },
            {
              recurrenceFreq: { not: 'NONE' },
              startAt: { lte: windowEnd },
            },
          ],
        },
        include: {
          exceptions: true,
          rsvps: {
            where: {
              status: { in: ['GOING', 'MAYBE'] },
              remindersMuted: false,
            },
          },
          channel: {
            select: { id: true, name: true, type: true },
          },
        },
      });

      for (const event of events) {
        if (event.channel.type !== 'CALENDAR') continue;
        if (event.rsvps.length === 0) continue;

        const occurrences = expandCalendarEventOccurrences(event, windowStart, windowEnd);
        for (const occ of occurrences) {
          if (occ.allDay) continue;
          if (!occ.reminderMinutes || occ.reminderMinutes.length === 0) continue;

          const startMs = new Date(occ.startAt).getTime();
          if (startMs < nowMs - LATE_GRACE_MS) continue;

          const eligibleRsvps = occ.rsvps.filter(
            (r) => (r.status === 'GOING' || r.status === 'MAYBE') && !r.remindersMuted,
          );
          if (eligibleRsvps.length === 0) continue;

          for (const minutesBefore of occ.reminderMinutes) {
            const triggerMs = startMs - minutesBefore * 60_000;
            if (nowMs < triggerMs || nowMs > triggerMs + LATE_GRACE_MS) {
              continue;
            }

            // Atomically claim this reminder delivery so restarts/duplicates don't double-send
            try {
              await this.prisma.calendarReminderDelivery.create({
                data: {
                  eventId: event.id,
                  occurrenceDate: occ.occurrenceDate,
                  minutesBefore,
                },
              });
            } catch (err: unknown) {
              const code = (err as { code?: string })?.code;
              if (code === 'P2002') {
                continue; // Already delivered
              }
              throw err;
            }

            const recipientIds = await this.filterEligibleRecipients(
              event.channelId,
              eligibleRsvps.map((r) => r.userId),
              now,
            );
            if (recipientIds.length === 0) continue;

            const payload = {
              channelId: event.channelId,
              channelName: event.channel.name,
              eventId: event.id,
              occurrenceDate: occ.occurrenceDate,
              title: occ.title,
              startAt: occ.startAt,
              minutesBefore,
              linkedChannelId: occ.linkedChannelId,
            };

            await this.bus.publish({
              op: 'CALENDAR_REMINDER',
              d: payload,
              audience: { type: 'users', userIds: recipientIds },
            });

            await this.pushNotifications.sendToUsers(recipientIds, {
              title: `📅 ${occ.title} (${formatReminderOffset(minutesBefore)})`,
              body: `Scheduled in #${event.channel.name}`,
              tag: `calendar-reminder-${event.id}-${occ.occurrenceDate}-${minutesBefore}`,
              data: {
                url: '/',
                channelId: event.channelId,
                eventId: event.id,
                occurrenceDate: occ.occurrenceDate,
              },
            });

            deliveredCount++;
          }
        }
      }
    } catch (err) {
      this.log?.warn({ err }, 'Calendar reminder tick failed');
    } finally {
      this.running = false;
    }

    return deliveredCount;
  }

  private async filterEligibleRecipients(
    channelId: string,
    candidateUserIds: string[],
    now: Date,
  ): Promise<string[]> {
    const channel = await this.guild.getChannelDTO(channelId);
    if (!channel) return [];

    const uniqueIds = Array.from(new Set(candidateUserIds));
    const [members, notifSettings, defaultRole] = await Promise.all([
      this.prisma.guildMember.findMany({
        where: { userId: { in: uniqueIds } },
        include: { roles: { select: { id: true, permissions: true } } },
      }),
      this.prisma.channelNotificationSetting.findMany({
        where: { channelId, userId: { in: uniqueIds } },
      }),
      this.prisma.role.findFirst({
        where: { isDefault: true },
        select: { id: true },
      }),
    ]);

    const notifByUser = new Map(notifSettings.map((s) => [s.userId, s]));
    const eligible: string[] = [];

    for (const member of members) {
      if (member.notificationsMuted) continue;
      const chSetting = notifByUser.get(member.userId);
      if (chSetting) {
        if (chSetting.level === 'NONE') continue;
        if (chSetting.mutedUntil && chSetting.mutedUntil.getTime() > now.getTime()) continue;
      }
      const perms = computePermissions(member.roles.map((r) => r.permissions));
      const viewer = {
        userId: member.userId,
        roleIds: member.roles.map((r) => r.id),
        defaultRoleId: defaultRole?.id,
      };
      if (!canViewChannel(perms, channel, viewer)) continue;
      eligible.push(member.userId);
    }

    return eligible;
  }
}
