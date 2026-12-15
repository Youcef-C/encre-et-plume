-- PE-6: « présenté par » — the editor's verified house, snapshotted when they brand the contest (null = no house banner;
-- a platform contest carries the Encre & Plume banner).
ALTER TABLE "Contest" ADD COLUMN "branding" TEXT;
