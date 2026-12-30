-- CreateTable
CREATE TABLE "OfferSkip" (
    "tripId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfferSkip_pkey" PRIMARY KEY ("tripId","requestId")
);

-- CreateIndex
CREATE INDEX "OfferSkip_requestId_idx" ON "OfferSkip"("requestId");

-- AddForeignKey
ALTER TABLE "OfferSkip" ADD CONSTRAINT "OfferSkip_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferSkip" ADD CONSTRAINT "OfferSkip_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "Request"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
