-- AD-10 x AD-14: mirror the staff's support ticket triage (SupportTicketEvent) into UserActionLog.
-- Sorts after 20261219000000_ad10_action_log_late_tables (ep_log_action, and SupportTicketEvent from
-- 20261215150000_ad14_support_triage, both exist by then).
--
-- The log holds no personal content: the actor, the ticket id, the kind, the status move (from/to) and the new
-- assignee's id. Never a reply or note body, never the assignee's name (SupportTicketEvent keeps them, and the
-- ticket's own retention and erasure apply there). Only INSERT is mirrored: the one update an event ever gets
-- (the reply's delivery flag) is not an action.
-- Idempotent like 20261219000000: CREATE OR REPLACE, DROP TRIGGER IF EXISTS, a backfill guarded by NOT EXISTS.
CREATE OR REPLACE FUNCTION ep_support_ticket_event_meta(kind text, detail jsonb) RETURNS jsonb AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'kind', kind,
    'from', CASE WHEN kind = 'status' THEN detail->>'from' END,
    'to', CASE WHEN kind = 'status' THEN detail->>'to' END,
    'assigneeId', CASE WHEN kind = 'assign' THEN detail->>'to' END));
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION ep_log_support_ticket_event() RETURNS trigger AS $$
BEGIN
  PERFORM ep_log_action(NEW."actorId", 'support_ticket_action', 'support_ticket', NEW."ticketId", ep_support_ticket_event_meta(NEW."kind", NEW."detail"), NEW."createdAt");
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "SupportTicketEvent_action_log" ON "SupportTicketEvent";
CREATE TRIGGER "SupportTicketEvent_action_log" AFTER INSERT ON "SupportTicketEvent" FOR EACH ROW EXECUTE FUNCTION ep_log_support_ticket_event();

-- Backfill: the events written before the trigger, once (an event already logged is skipped).
INSERT INTO "UserActionLog" ("id", "actorId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT ep_uuid_v7(), e."actorId", 'support_ticket_action', 'support_ticket', e."ticketId", ep_support_ticket_event_meta(e."kind", e."detail"), e."createdAt"
FROM "SupportTicketEvent" e
WHERE e."actorId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "UserActionLog" l WHERE l."action" = 'support_ticket_action' AND l."actorId" = e."actorId" AND l."targetId" = e."ticketId" AND l."createdAt" = e."createdAt" AND l."metadata"->>'kind' = e."kind");
