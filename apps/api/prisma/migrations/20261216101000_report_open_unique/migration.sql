-- PUB-6: one open report per reporter and target (a double submit cannot create two).
CREATE UNIQUE INDEX "Report_open_unique" ON "Report"("reporterId", "targetType", "targetId") WHERE "status" IN ('queued', 'reviewing');
