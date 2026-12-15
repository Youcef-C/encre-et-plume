-- AD-9: a contest that closes on its own at the deadline is announced like an explicit close.
ALTER TABLE "Contest" ADD COLUMN "closedAnnouncedAt" TIMESTAMP(3);
-- Contests already closed before this ships are not announced retroactively.
UPDATE "Contest" SET "closedAnnouncedAt" = now() WHERE "endsAt" IS NOT NULL AND "endsAt" < now();
