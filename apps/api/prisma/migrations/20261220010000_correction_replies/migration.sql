-- Studio 1D « Répondre » (owner 2026-12-15): the thread under a correction. Additive.
-- CreateTable
CREATE TABLE "CorrectionReply" (
    "id" UUID NOT NULL,
    "correctionId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorrectionReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CorrectionReply_correctionId_createdAt_idx" ON "CorrectionReply"("correctionId", "createdAt");

-- CreateIndex
CREATE INDEX "CorrectionReply_authorId_idx" ON "CorrectionReply"("authorId");

-- AddForeignKey
ALTER TABLE "CorrectionReply" ADD CONSTRAINT "CorrectionReply_correctionId_fkey" FOREIGN KEY ("correctionId") REFERENCES "Correction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorrectionReply" ADD CONSTRAINT "CorrectionReply_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
