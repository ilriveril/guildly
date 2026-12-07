-- Migrate any existing AI_THREAD channels to regular TEXT channels
-- (their botRequireMention setting is preserved as-is)
UPDATE "Channel" SET "type" = 'TEXT' WHERE "type" = 'AI_THREAD';

-- AlterEnum: remove AI_THREAD from ChannelType
CREATE TYPE "ChannelType_new" AS ENUM ('TEXT', 'CANVAS_WIDGET', 'VOICE_STAGE', 'ANNOUNCEMENT', 'DM', 'GROUP_DM');
ALTER TABLE "Channel" ALTER COLUMN "type" DROP DEFAULT;
ALTER TABLE "Channel" ALTER COLUMN "type" TYPE "ChannelType_new" USING ("type"::text::"ChannelType_new");
ALTER TYPE "ChannelType" RENAME TO "ChannelType_old";
ALTER TYPE "ChannelType_new" RENAME TO "ChannelType";
DROP TYPE "ChannelType_old";
ALTER TABLE "Channel" ALTER COLUMN "type" SET DEFAULT 'TEXT';
