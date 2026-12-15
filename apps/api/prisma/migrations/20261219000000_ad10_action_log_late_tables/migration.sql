-- AD-10: the action-log triggers for the audit tables created after 20261216, their backfill, and the ip/user
-- agent retention index.
--
-- RULE: a trigger migration must sort AFTER the migration that creates its table: `migrate deploy` replays the
-- folder in name order on a fresh database, so a trigger on a table that does not exist yet fails the replay.
-- This one carries the 20261219 prefix (controller exception to the per-stream prefixes) so it sorts after
-- every stream's tables (EditorVerificationRequest, ContestEntryAudit, ContractEvent, ArticleEvent).
--
-- Idempotent on purpose (CREATE OR REPLACE FUNCTION, DROP TRIGGER IF EXISTS, a backfill guarded by NOT EXISTS):
-- a dev database ran an earlier draft that already created some of these triggers and logged their rows.

-- AD-4/5/6: a ban's content hides are not mirrored row by row: the ban's own sanction_issued row records it.
CREATE OR REPLACE FUNCTION ep_log_moderation_action() RETURNS trigger AS $$
BEGIN
  IF NEW."sanctionId" IS NULL THEN
    PERFORM ep_log_action(NEW."actorId", 'moderation', NEW."targetType", NEW."targetId", jsonb_build_object('action', NEW."action"), NEW."createdAt");
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

-- AD-3: an editor verification requested by the person; decided by an admin.
CREATE OR REPLACE FUNCTION ep_log_editor_verification_insert() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."accountId", 'editor_verification_requested', NULL, NULL, NULL, NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "EditorVerificationRequest_action_log_insert" ON "EditorVerificationRequest";
CREATE TRIGGER "EditorVerificationRequest_action_log_insert" AFTER INSERT ON "EditorVerificationRequest" FOR EACH ROW EXECUTE FUNCTION ep_log_editor_verification_insert();

CREATE OR REPLACE FUNCTION ep_log_editor_verification_update() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'pending' AND NEW."status" <> 'pending' THEN
    PERFORM ep_log_action(NEW."decidedById", 'editor_verification_decided', 'account', NEW."accountId", jsonb_build_object('status', NEW."status"), COALESCE(NEW."decidedAt", CURRENT_TIMESTAMP)::timestamp(3));
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "EditorVerificationRequest_action_log_update" ON "EditorVerificationRequest";
CREATE TRIGGER "EditorVerificationRequest_action_log_update" AFTER UPDATE OF "status" ON "EditorVerificationRequest" FOR EACH ROW EXECUTE FUNCTION ep_log_editor_verification_update();

-- PE-6/AD-9: an organizer or jury decision on a contest. The jury roster changes (reviewer-add / reviewer-remove)
-- are written here in the same transaction as the ContestReviewer row, with the person who added or removed the
-- juror as actor: they carry the juror's id. ContestReviewer itself gets no trigger (its DELETE knows no actor and
-- also fires when a contest is deleted); ContestEntryScore is not mirrored.
CREATE OR REPLACE FUNCTION ep_log_contest_entry_audit() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'contest_action', 'contest', NEW."contestId",
    jsonb_strip_nulls(jsonb_build_object('action', NEW."action", 'accountId', CASE WHEN NEW."action" LIKE 'reviewer-%' THEN NEW."detail"->>'accountId' END)),
    NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "ContestEntryAudit_action_log" ON "ContestEntryAudit";
CREATE TRIGGER "ContestEntryAudit_action_log" AFTER INSERT ON "ContestEntryAudit" FOR EACH ROW EXECUTE FUNCTION ep_log_contest_entry_audit();

-- PE-4: a contract status entered by a party.
CREATE OR REPLACE FUNCTION ep_log_contract_event() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'contract_status', 'contract', NEW."contractId", jsonb_build_object('status', NEW."status"), NEW."at");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "ContractEvent_action_log" ON "ContractEvent";
CREATE TRIGGER "ContractEvent_action_log" AFTER INSERT ON "ContractEvent" FOR EACH ROW EXECUTE FUNCTION ep_log_contract_event();

-- AD-8: what staff or an author did to an article, `update` included (an explicit save, never an autosave).
-- actorId null = the scheduler publishing a due article: skipped by ep_log_action (nobody's action).
CREATE OR REPLACE FUNCTION ep_log_article_event() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'article_action', 'article', NEW."articleId", jsonb_build_object('action', NEW."action"), NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "ArticleEvent_action_log" ON "ArticleEvent";
CREATE TRIGGER "ArticleEvent_action_log" AFTER INSERT ON "ArticleEvent" FOR EACH ROW EXECUTE FUNCTION ep_log_article_event();

-- Backfill: the rows of these tables written before their trigger, once (a row already logged is skipped).
INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), e."accountId", 'editor_verification_requested', NULL, NULL, NULL, e."createdAt"
FROM "EditorVerificationRequest" e
WHERE NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."action" = 'editor_verification_requested' AND l."actorId" = e."accountId" AND l."createdAt" = e."createdAt");

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), e."decidedById", 'editor_verification_decided', 'account', e."accountId", jsonb_build_object('status', e."status"), COALESCE(e."decidedAt", e."createdAt")
FROM "EditorVerificationRequest" e
WHERE e."decidedById" IS NOT NULL AND e."status" <> 'pending'
  AND NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."action" = 'editor_verification_decided' AND l."actorId" = e."decidedById" AND l."targetId" = e."accountId" AND l."createdAt" = COALESCE(e."decidedAt", e."createdAt"));

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), c."actorId", 'contest_action', 'contest', c."contestId",
  jsonb_strip_nulls(jsonb_build_object('action', c."action", 'accountId', CASE WHEN c."action" LIKE 'reviewer-%' THEN c."detail"->>'accountId' END)), c."createdAt"
FROM "ContestEntryAudit" c
WHERE NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."action" = 'contest_action' AND l."actorId" = c."actorId" AND l."targetId" = c."contestId" AND l."createdAt" = c."createdAt" AND l."metadata"->>'action' = c."action");

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), c."actorId", 'contract_status', 'contract', c."contractId", jsonb_build_object('status', c."status"), c."at"
FROM "ContractEvent" c
WHERE NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."action" = 'contract_status' AND l."actorId" = c."actorId" AND l."targetId" = c."contractId" AND l."createdAt" = c."at" AND l."metadata"->>'status' = c."status");

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), a."actorId", 'article_action', 'article', a."articleId", jsonb_build_object('action', a."action"), a."createdAt"
FROM "ArticleEvent" a
WHERE a."actorId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."action" = 'article_action' AND l."actorId" = a."actorId" AND l."targetId" = a."articleId" AND l."createdAt" = a."createdAt" AND l."metadata"->>'action' = a."action");

-- GDPR 5(1)(e): the nightly sweep nulls ip and userAgent older than 12 months; it only ever scans rows that still
-- hold one. Not expressible in schema.prisma (no partial indexes): keep it here.
CREATE INDEX IF NOT EXISTS "UserActionLog_createdAt_client_idx" ON "UserActionLog" ("createdAt") WHERE "ip" IS NOT NULL OR "userAgent" IS NOT NULL;
