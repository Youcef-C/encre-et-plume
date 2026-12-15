-- CS-11: a due scheduled chapter held because a rights-holder has not accepted the agreement in force. The group is
-- told once (the guarded write of this column); the every-minute release sweep skips held chapters, the agreement's
-- completion clears the column, and a 10-minute paged sweep re-checks the rest.
ALTER TABLE "Chapter" ADD COLUMN "rightsHeldAt" TIMESTAMP(3);
-- Only held chapters are ever scanned by it (not expressible in schema.prisma: partial index).
CREATE INDEX "Chapter_rightsHeldAt_idx" ON "Chapter"("rightsHeldAt") WHERE "rightsHeldAt" IS NOT NULL;
