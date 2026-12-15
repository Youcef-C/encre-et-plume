-- AD-12 × F-14: where an erased account acted as admin (a financial action, a balance adjustment, a payout freeze),
-- the rows are kept (the record of what was done, accounting) and its id is nulled, like every other staff audit row
-- (RefundRequest.decidedById, Refund.actorId, UserActionLog.actorId). The AD-10 trigger already skips a null actor.
ALTER TABLE "FinanceAudit" ALTER COLUMN "actorId" DROP NOT NULL;
ALTER TABLE "BalanceAdjustment" ALTER COLUMN "adminId" DROP NOT NULL;
ALTER TABLE "PayoutFreeze" ALTER COLUMN "frozenById" DROP NOT NULL;
