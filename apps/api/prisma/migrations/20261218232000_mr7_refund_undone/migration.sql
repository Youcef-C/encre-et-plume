-- MR-7 fix round 1: a refund the provider reports failed after it succeeded is undone by an entry of its own
-- (reason 'refund_failed', reversing the original earning again: the payees' shares come back).
ALTER TABLE "Earning" DROP CONSTRAINT "Earning_reason_check";
ALTER TABLE "Earning" ADD CONSTRAINT "Earning_reason_check" CHECK ("reason" IN ('first', 'renewal', 'upgrade', 'refund', 'refund_failed', 'dispute', 'dispute_release'));
