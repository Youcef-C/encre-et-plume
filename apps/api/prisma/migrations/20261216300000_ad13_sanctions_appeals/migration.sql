-- AD-13: graduated sanctions (Sanction.type = warning | suspension | ban) and appeals (one per sanction).
ALTER TABLE "Sanction" ADD COLUMN "acknowledgedAt" TIMESTAMP(3);
CREATE INDEX "Sanction_userId_endsAt_idx" ON "Sanction"("userId", "endsAt");

CREATE TABLE "Appeal" (
    "id" UUID NOT NULL,
    "sanctionId" UUID NOT NULL,
    "userId" UUID,
    "message" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedById" UUID,
    "decisionNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "previousEndsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Appeal_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Appeal_sanctionId_key" ON "Appeal"("sanctionId");
CREATE INDEX "Appeal_status_createdAt_idx" ON "Appeal"("status", "createdAt");
CREATE INDEX "Appeal_userId_idx" ON "Appeal"("userId");
CREATE INDEX "Appeal_decidedById_idx" ON "Appeal"("decidedById");
ALTER TABLE "Appeal" ADD CONSTRAINT "Appeal_sanctionId_fkey" FOREIGN KEY ("sanctionId") REFERENCES "Sanction"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Appeal" ADD CONSTRAINT "Appeal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Appeal" ADD CONSTRAINT "Appeal_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
