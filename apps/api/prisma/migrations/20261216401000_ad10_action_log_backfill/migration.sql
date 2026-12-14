-- AD-10: the audit records written before the triggers existed, once, so the log has no gap in the past either.
-- Same mapping as the triggers (20261216400000_ad10_user_action_log); rows without an actor are skipped.
-- Only what is older than the triggers (the finish of that migration): anything later already has its row.
INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "changedBy", 'role_change', 'account', "userId", jsonb_build_object('oldRole', "oldRole", 'newRole', "newRole"), "createdAt"
FROM "RoleChangeAudit" WHERE "changedBy" IS NOT NULL AND "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "actorId", 'report_action', 'report', "reportId", jsonb_build_object('action', "action"), "createdAt"
FROM "ReportAction" WHERE "actorId" IS NOT NULL AND "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "actorId", 'moderation', "targetType", "targetId", jsonb_build_object('action', "action"), "createdAt"
FROM "ModerationAction" WHERE "actorId" IS NOT NULL AND "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "actorId", 'sanction_issued', 'account', "userId", jsonb_build_object('level', "type"), "createdAt"
FROM "Sanction" WHERE "actorId" IS NOT NULL AND "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "liftedById", 'sanction_lifted', 'account', "userId", jsonb_build_object('level', "type"), "liftedAt"
FROM "Sanction" WHERE "liftedById" IS NOT NULL AND "liftedAt" IS NOT NULL AND "liftedAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "userId", 'sanction_acknowledged', 'sanction', "id", NULL, "acknowledgedAt"
FROM "Sanction" WHERE "userId" IS NOT NULL AND "acknowledgedAt" IS NOT NULL AND "acknowledgedAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "userId", 'appeal_filed', 'sanction', "sanctionId", NULL, "createdAt"
FROM "Appeal" WHERE "userId" IS NOT NULL AND "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "decidedById", 'appeal_decided', 'account', "userId", jsonb_build_object('status', "status"), COALESCE("decidedAt", "createdAt")
FROM "Appeal" WHERE "decidedById" IS NOT NULL AND "status" <> 'pending' AND COALESCE("decidedAt", "createdAt") < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "accountId", 'editor_verification_requested', NULL, NULL, NULL, "createdAt"
FROM "EditorVerificationRequest" WHERE "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "decidedById", 'editor_verification_decided', 'account', "accountId", jsonb_build_object('status', "status"), COALESCE("decidedAt", "createdAt")
FROM "EditorVerificationRequest" WHERE "decidedById" IS NOT NULL AND "status" <> 'pending' AND COALESCE("decidedAt", "createdAt") < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "actorId", 'contest_action', 'contest', "contestId", jsonb_build_object('action', "action"), "createdAt"
FROM "ContestEntryAudit" WHERE "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "actorId", 'group_change', 'work', "workId", jsonb_build_object('kind', "kind"), "createdAt"
FROM "GroupEvent" WHERE "actorId" IS NOT NULL AND "createdAt" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), "actorId", 'contract_status', 'contract', "contractId", jsonb_build_object('status', "status"), "at"
FROM "ContractEvent" WHERE "at" < (SELECT finished_at AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE migration_name = '20261216400000_ad10_user_action_log');
