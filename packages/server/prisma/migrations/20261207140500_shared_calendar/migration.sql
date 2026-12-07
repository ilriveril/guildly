-- AlterEnum
ALTER TYPE "ChannelType" ADD VALUE IF NOT EXISTS 'CALENDAR';

-- CreateEnum
CREATE TYPE "CalendarRecurrenceFreq" AS ENUM ('NONE', 'DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "CalendarRsvpStatus" AS ENUM ('GOING', 'MAYBE', 'DECLINED');

-- CreateTable
CREATE TABLE "CalendarEvent" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "allDay" BOOLEAN NOT NULL DEFAULT false,
    "startDate" TEXT,
    "endDate" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "color" TEXT NOT NULL DEFAULT '#6366f1',
    "locationText" TEXT,
    "linkedChannelId" TEXT,
    "maxAttendees" INTEGER,
    "recurrenceFreq" "CalendarRecurrenceFreq" NOT NULL DEFAULT 'NONE',
    "recurrenceUntil" TEXT,
    "recurrenceCount" INTEGER,
    "reminderMinutes" INTEGER[] DEFAULT ARRAY[15]::INTEGER[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CalendarEventException" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "occurrenceDate" TEXT NOT NULL,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "title" TEXT,
    "description" TEXT,
    "hasDescriptionOverride" BOOLEAN NOT NULL DEFAULT false,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "allDay" BOOLEAN,
    "startDate" TEXT,
    "endDate" TEXT,
    "color" TEXT,
    "locationText" TEXT,
    "hasLocationOverride" BOOLEAN NOT NULL DEFAULT false,
    "linkedChannelId" TEXT,
    "hasLinkedChannelOverride" BOOLEAN NOT NULL DEFAULT false,
    "maxAttendees" INTEGER,
    "hasMaxAttendeesOverride" BOOLEAN NOT NULL DEFAULT false,
    "reminderMinutes" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "hasReminderOverride" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarEventException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CalendarEventRsvp" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "occurrenceDate" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "CalendarRsvpStatus" NOT NULL,
    "remindersMuted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarEventRsvp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CalendarReminderDelivery" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "occurrenceDate" TEXT NOT NULL,
    "minutesBefore" INTEGER NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CalendarReminderDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CalendarEvent_channelId_startAt_idx" ON "CalendarEvent"("channelId", "startAt");

-- CreateIndex
CREATE INDEX "CalendarEvent_channelId_recurrenceFreq_idx" ON "CalendarEvent"("channelId", "recurrenceFreq");

-- CreateIndex
CREATE INDEX "CalendarEvent_creatorId_idx" ON "CalendarEvent"("creatorId");

-- CreateIndex
CREATE INDEX "CalendarEvent_linkedChannelId_idx" ON "CalendarEvent"("linkedChannelId");

-- CreateIndex
CREATE INDEX "CalendarEventException_eventId_idx" ON "CalendarEventException"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "CalendarEventException_eventId_occurrenceDate_key" ON "CalendarEventException"("eventId", "occurrenceDate");

-- CreateIndex
CREATE INDEX "CalendarEventRsvp_eventId_occurrenceDate_idx" ON "CalendarEventRsvp"("eventId", "occurrenceDate");

-- CreateIndex
CREATE INDEX "CalendarEventRsvp_userId_idx" ON "CalendarEventRsvp"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CalendarEventRsvp_eventId_occurrenceDate_userId_key" ON "CalendarEventRsvp"("eventId", "occurrenceDate", "userId");

-- CreateIndex
CREATE INDEX "CalendarReminderDelivery_sentAt_idx" ON "CalendarReminderDelivery"("sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "CalendarReminderDelivery_eventId_occurrenceDate_minutesBefo_key" ON "CalendarReminderDelivery"("eventId", "occurrenceDate", "minutesBefore");

-- AddForeignKey
ALTER TABLE "CalendarEvent" ADD CONSTRAINT "CalendarEvent_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalendarEvent" ADD CONSTRAINT "CalendarEvent_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalendarEvent" ADD CONSTRAINT "CalendarEvent_linkedChannelId_fkey" FOREIGN KEY ("linkedChannelId") REFERENCES "Channel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalendarEventException" ADD CONSTRAINT "CalendarEventException_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "CalendarEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalendarEventRsvp" ADD CONSTRAINT "CalendarEventRsvp_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "CalendarEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalendarEventRsvp" ADD CONSTRAINT "CalendarEventRsvp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalendarReminderDelivery" ADD CONSTRAINT "CalendarReminderDelivery_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "CalendarEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
