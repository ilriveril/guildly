-- CreateEnum
CREATE TYPE "PermissionOverwriteTargetType" AS ENUM ('ROLE', 'MEMBER');

-- CreateTable
CREATE TABLE "ChannelPermissionOverwrite" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "targetType" "PermissionOverwriteTargetType" NOT NULL,
    "targetId" TEXT NOT NULL,
    "allow" BIGINT NOT NULL DEFAULT 0,
    "deny" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelPermissionOverwrite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChannelPermissionOverwrite_channelId_targetType_targetId_key" ON "ChannelPermissionOverwrite"("channelId", "targetType", "targetId");

-- CreateIndex
CREATE INDEX "ChannelPermissionOverwrite_channelId_idx" ON "ChannelPermissionOverwrite"("channelId");

-- CreateIndex
CREATE INDEX "ChannelPermissionOverwrite_targetType_targetId_idx" ON "ChannelPermissionOverwrite"("targetType", "targetId");

-- AddForeignKey
ALTER TABLE "ChannelPermissionOverwrite" ADD CONSTRAINT "ChannelPermissionOverwrite_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
