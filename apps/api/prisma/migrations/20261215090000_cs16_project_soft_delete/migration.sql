-- CS-16: soft delete of a project (grace window, then purge). Additive only.
ALTER TABLE "Project" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "Project" ADD COLUMN "deletedById" UUID;

CREATE INDEX "Project_deletedById_idx" ON "Project"("deletedById");
CREATE INDEX "Project_deletedAt_idx" ON "Project"("deletedAt");

ALTER TABLE "Project" ADD CONSTRAINT "Project_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
