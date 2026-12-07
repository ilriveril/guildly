-- AlterTable
ALTER TABLE "ChannelParticipant" ADD COLUMN "hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ChannelParticipant" ADD COLUMN "clearedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "hiddenForUserIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
