-- PUB-1 « Dépublier »: an unpublished chapter's « nouveau chapitre » notices are dropped by chapter id.
-- Partial (release notices only) so the largest table does not grow a full refId index.
CREATE INDEX "Notification_release_refId_idx" ON "Notification" ("refId") WHERE "type" = 'release';
