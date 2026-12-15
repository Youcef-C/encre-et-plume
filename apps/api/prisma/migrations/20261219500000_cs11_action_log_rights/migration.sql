-- CS-11 x AD-10: the rights agreement in the user action log. Sorts after 20261219000000_ad10_action_log_late_tables
-- (the trigger functions it replaces) and after the CS-11 tables. Idempotent like that migration (CREATE OR REPLACE,
-- DROP TRIGGER IF EXISTS, backfills guarded by NOT EXISTS), so a replay or a re-run is harmless.

-- GroupEvent: the two rights kinds get their own actions (the story's « rights_agreement_updated » / « rights_consented »)
-- with the agreement version; every other kind stays a « group_change ».
CREATE OR REPLACE FUNCTION ep_log_group_event() RETURNS trigger AS $$
BEGIN
  IF NEW."kind" IN ('rights_changed', 'rights_consented') THEN
    PERFORM ep_log_action(NEW."actorId",
      CASE NEW."kind" WHEN 'rights_changed' THEN 'rights_agreement_updated' ELSE 'rights_consented' END,
      'work', NEW."workId", jsonb_build_object('version', NEW."after"->'version'), NEW."createdAt");
  ELSE
    PERFORM ep_log_action(NEW."actorId", 'group_change', 'work', NEW."workId", jsonb_build_object('kind', NEW."kind"), NEW."createdAt");
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

-- Rights rows mirrored before this migration were logged as « group_change »: give them their own action (same row,
-- same time, same target; only the type and the version change). Idempotent: nothing left to match on a re-run.
UPDATE "UserActionLog" l SET
  "action" = CASE l."metadata"->>'kind' WHEN 'rights_changed' THEN 'rights_agreement_updated' ELSE 'rights_consented' END,
  "metadata" = jsonb_build_object('version', g."after"->'version')
FROM "GroupEvent" g
WHERE l."action" = 'group_change' AND l."metadata"->>'kind' IN ('rights_changed', 'rights_consented')
  AND g."actorId" = l."actorId" AND g."workId" = l."targetId" AND g."createdAt" = l."createdAt" AND g."kind" = l."metadata"->>'kind';

-- ContractSignature: one rights-holder's signature of a contract on a shared title (CS-11).
CREATE OR REPLACE FUNCTION ep_log_contract_signature() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."accountId", 'contract_signature', 'contract', NEW."contractId", NULL, NEW."signedAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "ContractSignature_action_log" ON "ContractSignature";
CREATE TRIGGER "ContractSignature_action_log" AFTER INSERT ON "ContractSignature" FOR EACH ROW EXECUTE FUNCTION ep_log_contract_signature();

-- Backfill: the signatures and the rights rows written before their trigger, once.
INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), s."accountId", 'contract_signature', 'contract', s."contractId", NULL, s."signedAt"
FROM "ContractSignature" s
WHERE NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."action" = 'contract_signature' AND l."actorId" = s."accountId" AND l."targetId" = s."contractId" AND l."createdAt" = s."signedAt");

INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), g."actorId", CASE g."kind" WHEN 'rights_changed' THEN 'rights_agreement_updated' ELSE 'rights_consented' END,
  'work', g."workId", jsonb_build_object('version', g."after"->'version'), g."createdAt"
FROM "GroupEvent" g
WHERE g."kind" IN ('rights_changed', 'rights_consented') AND g."actorId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."actorId" = g."actorId" AND l."targetId" = g."workId" AND l."createdAt" = g."createdAt"
                  AND l."action" IN ('rights_agreement_updated', 'rights_consented'));
