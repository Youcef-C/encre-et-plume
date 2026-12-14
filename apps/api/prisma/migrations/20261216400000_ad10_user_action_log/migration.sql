-- AD-10: the user action log, actor-based and append-only.
-- RULE: a trigger migration must sort AFTER the migration that creates its table (`migrate deploy` replays in
-- name order on a fresh database). The tables created later (EditorVerificationRequest, ContestEntryAudit,
-- ContractEvent, ArticleEvent) get their triggers in 20261219000000_ad10_action_log_late_tables.
CREATE TABLE "UserActionLog" (
    "id" UUID NOT NULL,
    "actorId" UUID,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" UUID,
    "metadata" JSONB,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserActionLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "UserActionLog_actorId_createdAt_idx" ON "UserActionLog"("actorId", "createdAt");

ALTER TABLE "UserActionLog" ADD CONSTRAINT "UserActionLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Every existing audit record is mirrored by a trigger, so the log has no gap whatever code path (service,
-- seed, raw SQL, a future caller) writes the record, and it commits or rolls back with it. Triggers are
-- schema objects: nothing session-scoped (PgBouncer transaction mode is fine). The log never copies free
-- text (notes, motifs, messages): the source record keeps it and F-14 erases it there.
-- ponytail: Postgres 16 has no uuidv7(); this is the usual 48-bit ms timestamp + random tail, version 7.
CREATE FUNCTION ep_uuid_v7() RETURNS uuid AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6),
    52, 1), 53, 1), 'hex')::uuid;
$$ LANGUAGE sql VOLATILE;

-- One row; nothing when there is no actor (an erased account's past record).
CREATE FUNCTION ep_log_action(actor uuid, act text, ttype text, tid uuid, meta jsonb, at timestamp(3)) RETURNS void AS $$
  INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
  SELECT ep_uuid_v7(), actor, act, ttype, tid, meta, at WHERE actor IS NOT NULL;
$$ LANGUAGE sql VOLATILE;

-- AD-1: a role change, by the admin, on the account.
CREATE FUNCTION ep_log_role_change_audit() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."changedBy", 'role_change', 'account', NEW."userId", jsonb_build_object('oldRole', NEW."oldRole", 'newRole', NEW."newRole"), NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "RoleChangeAudit_action_log" AFTER INSERT ON "RoleChangeAudit" FOR EACH ROW EXECUTE FUNCTION ep_log_role_change_audit();

-- AD-2: a staff decision on a report.
CREATE FUNCTION ep_log_report_action() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'report_action', 'report', NEW."reportId", jsonb_build_object('action', NEW."action"), NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "ReportAction_action_log" AFTER INSERT ON "ReportAction" FOR EACH ROW EXECUTE FUNCTION ep_log_report_action();

-- AD-4/5/6: hide, unhide or delete of a comment, review, work or illustration (a ban hides row by row).
CREATE FUNCTION ep_log_moderation_action() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'moderation', NEW."targetType", NEW."targetId", jsonb_build_object('action', NEW."action"), NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "ModerationAction_action_log" AFTER INSERT ON "ModerationAction" FOR EACH ROW EXECUTE FUNCTION ep_log_moderation_action();

-- AD-6/13: a sanction issued by the staff; lifted by the staff; a warning acknowledged by its owner.
CREATE FUNCTION ep_log_sanction_insert() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'sanction_issued', 'account', NEW."userId", jsonb_build_object('level', NEW."type"), NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Sanction_action_log_insert" AFTER INSERT ON "Sanction" FOR EACH ROW EXECUTE FUNCTION ep_log_sanction_insert();

CREATE FUNCTION ep_log_sanction_update() RETURNS trigger AS $$
BEGIN
  IF OLD."liftedAt" IS NULL AND NEW."liftedAt" IS NOT NULL THEN
    PERFORM ep_log_action(NEW."liftedById", 'sanction_lifted', 'account', NEW."userId", jsonb_build_object('level', NEW."type"), NEW."liftedAt");
  END IF;
  IF OLD."acknowledgedAt" IS NULL AND NEW."acknowledgedAt" IS NOT NULL THEN
    PERFORM ep_log_action(NEW."userId", 'sanction_acknowledged', 'sanction', NEW."id", NULL, NEW."acknowledgedAt");
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Sanction_action_log_update" AFTER UPDATE OF "liftedAt", "acknowledgedAt" ON "Sanction" FOR EACH ROW EXECUTE FUNCTION ep_log_sanction_update();

-- AD-13: an appeal filed by the person; decided by the staff (lifting a sanction also closes its pending appeal).
CREATE FUNCTION ep_log_appeal_insert() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."userId", 'appeal_filed', 'sanction', NEW."sanctionId", NULL, NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Appeal_action_log_insert" AFTER INSERT ON "Appeal" FOR EACH ROW EXECUTE FUNCTION ep_log_appeal_insert();

CREATE FUNCTION ep_log_appeal_update() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'pending' AND NEW."status" <> 'pending' THEN
    PERFORM ep_log_action(NEW."decidedById", 'appeal_decided', 'account', NEW."userId", jsonb_build_object('status', NEW."status"), COALESCE(NEW."decidedAt", CURRENT_TIMESTAMP)::timestamp(3));
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Appeal_action_log_update" AFTER UPDATE OF "status" ON "Appeal" FOR EACH ROW EXECUTE FUNCTION ep_log_appeal_update();

-- CS-10/16: a group change (removal, departure, role, leadership, share, project delete / restore), on the work.
CREATE FUNCTION ep_log_group_event() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'group_change', 'work', NEW."workId", jsonb_build_object('kind', NEW."kind"), NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "GroupEvent_action_log" AFTER INSERT ON "GroupEvent" FOR EACH ROW EXECUTE FUNCTION ep_log_group_event();
