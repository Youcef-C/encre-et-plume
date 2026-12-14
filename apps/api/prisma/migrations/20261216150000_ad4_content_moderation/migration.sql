-- AD-4: moderation visibility of works and illustrations. Reversible: a revoked row, its credits and its
-- earnings stay; only public reads stop serving it. Who, when and the motif live in "ModerationAction".
CREATE TYPE "ContentVisibility" AS ENUM ('visible', 'hidden');

ALTER TABLE "Work" ADD COLUMN "moderationStatus" "ContentVisibility" NOT NULL DEFAULT 'visible';
ALTER TABLE "Illustration" ADD COLUMN "moderationStatus" "ContentVisibility" NOT NULL DEFAULT 'visible';

ALTER TABLE "ModerationAction" ADD COLUMN "note" TEXT;
