-- AD-12 fix round 1: a payout's net carries its adjustments (paid as they are, outside the commission's base), and a
-- payout of adjustments alone has no revenue: what must hold is a positive transfer that adds up.
ALTER TABLE "Payout" DROP CONSTRAINT "Payout_amounts_check";
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_amounts_check" CHECK ("netCents" > 0 AND "netCents" = "grossCents" - "commissionCents" - "vatCents" + "adjustmentCents");
