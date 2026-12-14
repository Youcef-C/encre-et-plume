-- AD-1: append-only role change history.
CREATE TABLE "RoleChangeAudit" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "oldRole" "Role" NOT NULL,
    "newRole" "Role" NOT NULL,
    "changedBy" UUID,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoleChangeAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RoleChangeAudit_userId_createdAt_idx" ON "RoleChangeAudit"("userId", "createdAt");

CREATE INDEX "RoleChangeAudit_changedBy_idx" ON "RoleChangeAudit"("changedBy");

ALTER TABLE "RoleChangeAudit" ADD CONSTRAINT "RoleChangeAudit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RoleChangeAudit" ADD CONSTRAINT "RoleChangeAudit_changedBy_fkey" FOREIGN KEY ("changedBy") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
