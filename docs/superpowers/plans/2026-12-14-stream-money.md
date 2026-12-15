# Stream money: support tiers, funding goals, donations, subscriptions, revenue, payouts

Worktree `.worktrees/money`, branch `feat/stream-money`, migration prefix `20261218`.
**Global Constraints:** `docs/superpowers/plans/2026-12-14-backlog-constraints.md` (read it first, it binds every task).
Spec: each task's story file, plus the CLAUDE.md « Payments are queue + DB-transaction + idempotent »
and « membership change affects the future » sections, which are binding.

## Stream-wide ruling: the payment provider
`STRIPE_SECRET_KEY` is empty in this environment. Task 1 introduces the one payments seam: a
Stripe-backed implementation (the official `stripe` SDK; add it if not installed) used when
`STRIPE_SECRET_KEY` is set, and a local fake used when it is not (dev, CI, e2e) that walks the same
flow: checkout → signed webhook-shaped event → stored raw event (dedup on event id) → queue → worker
money write in one transaction with an idempotency key. Every later task goes through that seam;
none calls Stripe directly. Never store card data; checkout is the provider's hosted page (the fake
shows a local « paiement simulé » confirmation page, clearly marked as such, only when no key is set).
Premium chapters: `Chapter.premium` exists; the studio stream owns the creator's free/premium choice;
this stream owns unlocking.

### Task 1: MR-1 Support a creator or a work (tiers)
Story: `user-stories/06-monetization-revenue/MR-1-support-creator-subscription-tiers.md`.
Also builds the payments seam above, the webhook endpoint, the raw-event table and the worker
processor. Revenue attribution records the `RevenueSplit` version in force (CS-10) on every earning.

### Task 2: MR-2 Funding goals « Objectifs de financement »
Story: `user-stories/06-monetization-revenue/MR-2-funding-goals.md`. `FundingGoal` exists: extend it.

### Task 3: MR-3 Donations + thank-you « Dons »
Story: `user-stories/06-monetization-revenue/MR-3-donations-and-thank-you.md`.

### Task 4: MR-4 Subscriptions management
Story: `user-stories/06-monetization-revenue/MR-4-subscriptions-management.md`.

### Task 5: MR-5 Revenue dashboard « Revenus »
Story: `user-stories/06-monetization-revenue/MR-5-revenue-dashboard.md`.
Read-side over the earnings ledger; per-member shares from the version recorded on each earning.

### Task 6: MR-6 Payouts « Versements »
Story: `user-stories/06-monetization-revenue/MR-6-payouts.md`.
Payouts settle against the recorded split versions, never the live split. Queue + transaction +
idempotency. With no provider key, the fake marks payouts paid. Add the reconciliation job.

### Task 7: MR-7 Refunds & receipts « Reçus & remboursements »
Story: `user-stories/06-monetization-revenue/MR-7-refunds-receipts.md`.
Receipts via the transactional e-mail catalog (F-16) on the queue.

### Task 8: AD-12 Financial administration
Story: `user-stories/07-admin-moderation/AD-12-financial-administration.md`.
Admin console section; the console shell (nav list) comes from the engage stream's AD-1, merged into
`feat/backlog` by then: extend its nav list.
