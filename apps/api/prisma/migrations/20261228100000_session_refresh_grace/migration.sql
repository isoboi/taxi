-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "prevRefreshHash" TEXT,
ADD COLUMN     "rotatedAt" TIMESTAMPTZ(3);
