-- CS-16: the append-only group history must survive a project purge. Key it on the Work too (never purged),
-- and stop cascading the delete from the Project. Additive: no column or table is dropped.
ALTER TABLE "GroupEvent" ADD COLUMN "workId" UUID;
UPDATE "GroupEvent" g SET "workId" = p."workId" FROM "Project" p WHERE p."id" = g."projectId";

ALTER TABLE "GroupEvent" ALTER COLUMN "projectId" DROP NOT NULL;
ALTER TABLE "GroupEvent" DROP CONSTRAINT "GroupEvent_projectId_fkey";
ALTER TABLE "GroupEvent" ADD CONSTRAINT "GroupEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupEvent" ADD CONSTRAINT "GroupEvent_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "GroupEvent_workId_createdAt_idx" ON "GroupEvent"("workId", "createdAt");
