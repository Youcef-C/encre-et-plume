-- MC-10 × AD-5: a reported message removed by the editorial staff. Never a hard delete: the row stays (AD-11
-- retention, AD-13 appeal), participants read a tombstone; a restore clears both columns. Additive.
ALTER TABLE "Message" ADD COLUMN "removedAt" TIMESTAMP(3),
ADD COLUMN "removalReportId" UUID;

CREATE INDEX "Message_removalReportId_idx" ON "Message"("removalReportId");

ALTER TABLE "Message" ADD CONSTRAINT "Message_removalReportId_fkey" FOREIGN KEY ("removalReportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;
