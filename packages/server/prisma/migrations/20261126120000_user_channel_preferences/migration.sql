-- CreateTable
CREATE TABLE "UserChannelPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserChannelPreference_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserChannelPreference_userId_channelId_key" ON "UserChannelPreference"("userId", "channelId");

-- CreateIndex
CREATE INDEX "UserChannelPreference_userId_idx" ON "UserChannelPreference"("userId");

-- CreateIndex
CREATE INDEX "UserChannelPreference_channelId_idx" ON "UserChannelPreference"("channelId");

-- AddForeignKey
ALTER TABLE "UserChannelPreference" ADD CONSTRAINT "UserChannelPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserChannelPreference" ADD CONSTRAINT "UserChannelPreference_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
