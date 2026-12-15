-- AD-11 retention: the nightly sweep deletes the staff message-oversight reads (`message_oversight_view`) older than
-- MESSAGE_OVERSIGHT_LOG_RETENTION_MONTHS; this partial index keeps that scan to those rows. Not expressible in
-- schema.prisma (no partial indexes): kept here, like UserActionLog_createdAt_client_idx.
CREATE INDEX IF NOT EXISTS "UserActionLog_oversight_createdAt_idx" ON "UserActionLog" ("createdAt") WHERE "action" = 'message_oversight_view';
