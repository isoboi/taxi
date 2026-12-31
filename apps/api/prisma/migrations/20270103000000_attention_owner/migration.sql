-- CreateTable
CREATE TABLE "AttentionOwner" (
    "type" TEXT NOT NULL,
    "caseId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "takenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttentionOwner_pkey" PRIMARY KEY ("type","caseId")
);

-- AddForeignKey
ALTER TABLE "AttentionOwner" ADD CONSTRAINT "AttentionOwner_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
