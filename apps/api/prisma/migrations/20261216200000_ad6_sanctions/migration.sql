-- AD-6: bans. Account.bannedAt is the flag, Sanction the append-only record (who, why, when, lifted by).
ALTER TABLE "Account" ADD COLUMN "bannedAt" TIMESTAMP(3);
CREATE INDEX "Account_bannedAt_idx" ON "Account"("bannedAt");

CREATE TABLE "Sanction" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "type" TEXT NOT NULL DEFAULT 'ban',
    "reason" TEXT NOT NULL,
    "sourceContext" TEXT,
    "sourceId" UUID,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3),
    "actorId" UUID,
    "reportId" UUID,
    "liftedById" UUID,
    "liftedAt" TIMESTAMP(3),
    "liftReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Sanction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Sanction_userId_startsAt_idx" ON "Sanction"("userId", "startsAt");
CREATE INDEX "Sanction_actorId_idx" ON "Sanction"("actorId");
CREATE INDEX "Sanction_liftedById_idx" ON "Sanction"("liftedById");
CREATE INDEX "Sanction_reportId_idx" ON "Sanction"("reportId");
-- One active ban per account: a double submit or a race cannot create two.
CREATE UNIQUE INDEX "Sanction_active_ban" ON "Sanction"("userId") WHERE "type" = 'ban' AND "liftedAt" IS NULL;
ALTER TABLE "Sanction" ADD CONSTRAINT "Sanction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Sanction" ADD CONSTRAINT "Sanction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Sanction" ADD CONSTRAINT "Sanction_liftedById_fkey" FOREIGN KEY ("liftedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Sanction" ADD CONSTRAINT "Sanction_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ModerationAction" ADD COLUMN "sanctionId" UUID;
CREATE INDEX "ModerationAction_sanctionId_idx" ON "ModerationAction"("sanctionId");
ALTER TABLE "ModerationAction" ADD CONSTRAINT "ModerationAction_sanctionId_fkey" FOREIGN KEY ("sanctionId") REFERENCES "Sanction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
