-- AD-5 fix: remember whether the moderator was staff when acting. Additive only.
ALTER TABLE "ModerationAction" ADD COLUMN "actorWasStaff" BOOLEAN NOT NULL DEFAULT false;
