-- MR-7 fix round 1 (C. conso L221-28 13°): a subscription gives access at once, so the supporter asks for immediate
-- access and waives the right of withdrawal at checkout; when, on the subscription (with its checkout) and on each
-- payment it makes (its record). Null before this was asked.
ALTER TABLE "Subscription" ADD COLUMN "withdrawalWaivedAt" TIMESTAMP(3);
ALTER TABLE "Payment" ADD COLUMN "withdrawalWaivedAt" TIMESTAMP(3);
