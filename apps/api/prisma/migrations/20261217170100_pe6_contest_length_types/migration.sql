-- PE-6: « Format / longueur » of a contest.
ALTER TABLE "Contest" ADD COLUMN "lengthTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
