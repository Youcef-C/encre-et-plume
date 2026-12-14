-- PE-1: editor verification requests (decided by AD-3).
CREATE TABLE "EditorVerificationRequest" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "houseName" TEXT NOT NULL,
    "website" TEXT,
    "message" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedById" UUID,
    "decisionNote" TEXT,
    CONSTRAINT "EditorVerificationRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EditorVerificationRequest_accountId_createdAt_idx" ON "EditorVerificationRequest"("accountId", "createdAt");
CREATE INDEX "EditorVerificationRequest_status_createdAt_idx" ON "EditorVerificationRequest"("status", "createdAt");
CREATE INDEX "EditorVerificationRequest_decidedById_idx" ON "EditorVerificationRequest"("decidedById");
-- one pending request per account
CREATE UNIQUE INDEX "EditorVerificationRequest_one_pending_key" ON "EditorVerificationRequest"("accountId") WHERE "status" = 'pending';
ALTER TABLE "EditorVerificationRequest" ADD CONSTRAINT "EditorVerificationRequest_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditorVerificationRequest" ADD CONSTRAINT "EditorVerificationRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
