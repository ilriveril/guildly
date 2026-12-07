-- AlterTable
ALTER TABLE "Channel" ADD COLUMN "botId" TEXT;
ALTER TABLE "Channel" ADD COLUMN "botRequireMention" BOOLEAN NOT NULL DEFAULT true;

-- Existing AI_THREAD channels default to direct auto-reply (no @mention required)
UPDATE "Channel" SET "botRequireMention" = false WHERE "type" = 'AI_THREAD';

-- CreateIndex
CREATE INDEX "Channel_botId_idx" ON "Channel"("botId");

-- AddForeignKey
ALTER TABLE "Channel" ADD CONSTRAINT "Channel_botId_fkey" FOREIGN KEY ("botId") REFERENCES "BotConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;
