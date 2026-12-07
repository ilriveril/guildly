-- CreateEnum
CREATE TYPE "NotificationLevel" AS ENUM ('DEFAULT', 'ALL', 'MENTIONS', 'NONE');

-- CreateTable
CREATE TABLE "ChannelNotificationSetting" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "level" "NotificationLevel" NOT NULL DEFAULT 'DEFAULT',
    "mutedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelNotificationSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChannelNotificationSetting_userId_channelId_key" ON "ChannelNotificationSetting"("userId", "channelId");

-- CreateIndex
CREATE INDEX "ChannelNotificationSetting_channelId_idx" ON "ChannelNotificationSetting"("channelId");

-- CreateIndex
CREATE INDEX "ChannelNotificationSetting_userId_idx" ON "ChannelNotificationSetting"("userId");

-- AddForeignKey
ALTER TABLE "ChannelNotificationSetting" ADD CONSTRAINT "ChannelNotificationSetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelNotificationSetting" ADD CONSTRAINT "ChannelNotificationSetting_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
