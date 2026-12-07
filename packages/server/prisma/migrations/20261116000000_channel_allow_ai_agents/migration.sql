-- AlterTable
ALTER TABLE "Channel" ADD COLUMN "allowAiAgents" BOOLEAN NOT NULL DEFAULT true;

-- DropTable
DROP TABLE IF EXISTS "_ChannelAllowedRoles";
