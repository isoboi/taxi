-- AlterEnum
ALTER TYPE "NotificationStatus" ADD VALUE 'skipped';

-- AlterTable: устройств ещё нет, метод PUT /me/device появился вместе с этой миграцией
ALTER TABLE "Device" ADD COLUMN "sessionId" UUID NOT NULL;

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "tickets" JSONB;

-- DropIndex
DROP INDEX "Notification_status_createdAt_idx";

-- CreateIndex
CREATE INDEX "Notification_status_nextAttemptAt_idx" ON "Notification"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Device_sessionId_key" ON "Device"("sessionId");

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
