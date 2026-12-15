# Queue system — F-8

BullMQ on the existing Redis ([[F-1]]), with a dedicated worker process that shares the full NestJS module graph (NOT a microservice). Queue wiring is encapsulated in `QueueModule`; feature code only calls `QueueService.enqueue()`.

## Queues and owners

| Queue | Owner story | Status |
|-------|-------------|--------|
| `notifications-fanout` | F-8 (this story) | **Live** — `NotificationsFanoutProcessor` |
| `email` | future email story | Named seam; processor lands with owner |
| `image-processing` | F-10 (media storage) | Named seam; processor lands with F-10 |
| `stripe-events` | MR-1 (MR-3/MR-4/MR-6 extend) | **Live** — `StripeEventsProcessor` → `payments/ledger.ts` |
| `payouts` | MR-3/MR-4 | **DEFERRED to MR** — see below |
| `project-jobs` | CS-9 5F exports, CS-12 « Dupliquer » | **Live** — `ProjectJobsProcessor` (concurrency 1) |
| `dead-letter` | all | Permanent failures land here; never silently dropped |

---

## Stripe / money path (MR-1)

Built in MR-1; MR-3..MR-7 extend it, none calls Stripe directly. The seam is `payments/payment-provider.ts`
(Stripe when `STRIPE_SECRET_KEY` is set, a local fake otherwise, unavailable in production without a key).

```
POST /webhooks/stripe   (or the fake's « paiement simulé » confirm, same path)
  1. verify the signature over req.rawBody → 400 if invalid
  2. PaymentEvent createMany(skipDuplicates) on event.id (the raw event, deduped)
  3. already processedAt → 200; else enqueue('stripe-events', { eventId }, { idempotencyKey: event.id })
StripeEventsProcessor
  prisma.$transaction: claim (processedAt null → now) + applyPaymentEvent (Earning keyed on the invoice
  id, RevenueSplit version in force, subscription activated). Failure rolls both back → retry → dead-letter.
  MR-3 donations: a payment-mode `checkout.session.completed` / `async_payment_succeeded` claims the
  Donation (pending → paid) and records its Earning (kind 'donation'); `expired` / `async_payment_failed`
  mark it failed.
  MR-4 lifecycle: `invoice.paid` only moves `currentPeriodEnd` forward; a renewal (it moves it) lands the
  downgrade scheduled in `nextTierId` and brings a past_due subscription back (never a cancelled one); a
  charge inside the paid period is an upgrade's proration (metadata `upgradeTierId` names its tier);
  `invoice.payment_failed` for an unpaid period → past_due; `customer.subscription.deleted` → cancelled.
  Cancel / resume / tier change are API calls to the provider under a row lock; the API writes the row once
  the provider confirmed (no `customer.subscription.updated` mirror: no other writer exists).
  MR-4 `subscription-renewal` job (same queue, every 5 min, registered by PaymentsModule with the fake
  only): the fake charges no card, so each due active subscription gets the `invoice.paid` the provider
  would send, stored (deduped on a period-keyed event id) and applied in one transaction. past_due and
  cancelled rows are left alone.
  Stripe setting REQUIRED (see .env.example): after all retries fail, CANCEL the subscription.
```

Attribution: `applyPaymentEvent` records the RevenueSplit version in force WHEN the money was earned
(`splitAt`: latest version created at or before `earnedAt`, else the earliest). CS-10 writes a version
before and after every split change inside its own transaction (`snapshotSplit`), so queue lag, retries
and dead-letter replays never re-attribute earned money.

For MR-6 (not built): reconciliation (provider state vs ours), and a sweep of `PaymentEvent` rows with
`processedAt IS NULL` (dead-lettered or never enqueued) re-enqueued with a FRESH job id: the dead-lettered
job keeps its `jobId = event.id` in BullMQ, so re-adding with the same id is a no-op.

## Adding a new processor

1. Create `src/queue/processors/<name>.processor.ts` implementing `JobProcessor<T>`.
2. Add the class to `QueueModule` providers.
3. Extend the `QUEUE_PROCESSORS` factory: add it to `inject` and the factory return array.
4. Write a unit test + integration test.

## Running the worker

```bash
# Dev (watch mode):
pnpm --filter @encre-et-plume/api worker

# Prod:
node apps/api/dist/worker.js
```

## Environment variables

| Var | Default | Description |
|-----|---------|-------------|
| `REDIS_URL` | `redis://localhost:6379` | Redis connection (shared with BullMQ) |
| `BULLMQ_PREFIX` | `{bull}` | Queue key prefix (override in tests for isolation) |
| `JWT_SECRET` | `dev-secret-change-in-prod` | Session JWT secret |
