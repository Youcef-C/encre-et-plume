-- CS-11: a proposal the platform closes as void (its addressee's account was erased and no one can sign it any more)
-- is recorded as itself: status `void`, an event with no actor (the platform, not a person) and its reason. The AD-10
-- ContractEvent trigger already handles a null actor (ep_log_action writes nothing: nobody's action), no change needed.
ALTER TABLE "ContractEvent" ALTER COLUMN "actorId" DROP NOT NULL;
ALTER TABLE "ContractEvent" ADD COLUMN "reason" TEXT;
