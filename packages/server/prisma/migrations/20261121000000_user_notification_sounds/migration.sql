-- CreateTable
CREATE TABLE IF NOT EXISTS "UserNotificationSound" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "durationSec" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserNotificationSound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "UserNotificationSoundPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "selection" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserNotificationSoundPreference_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UserNotificationSound_storageKey_key" ON "UserNotificationSound"("storageKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserNotificationSound_userId_idx" ON "UserNotificationSound"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UserNotificationSoundPreference_userId_event_key" ON "UserNotificationSoundPreference"("userId", "event");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserNotificationSoundPreference_userId_idx" ON "UserNotificationSoundPreference"("userId");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserNotificationSound_userId_fkey') THEN
        ALTER TABLE "UserNotificationSound" ADD CONSTRAINT "UserNotificationSound_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserNotificationSoundPreference_userId_fkey') THEN
        ALTER TABLE "UserNotificationSoundPreference" ADD CONSTRAINT "UserNotificationSoundPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
