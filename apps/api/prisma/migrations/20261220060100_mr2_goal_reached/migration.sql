-- MR-2: when a goal crossed 100 % (announced once: the guarded claim on this column). Reset by a new target.
ALTER TABLE "FundingGoal" ADD COLUMN "reachedAt" TIMESTAMP(3);
