-- CS-10 « Protection contre les changements abusifs »: a change that takes from someone needs their consent. Additive.
--  - `split`: a new revenue split. It applies when every member whose share it REDUCES accepted (at once when it
--    reduces nobody but the proposer); any of them refusing closes it. Applying appends a RevenueSplit version.
--  - `demote` / `revoke`: a leader or co-leader is demoted / removed with their own consent OR every other leader's.
-- `expiresAt` is set only when the proposal waited for consent (an immediate one is born `applied`); a pending row past
-- it reads as expired. Never deleted: refused, expired and cancelled proposals stay in the history.
CREATE TABLE "GroupProposal" (
    "id" UUID NOT NULL,
    "projectId" UUID,
    "workId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "proposerId" UUID,
    "subjectId" UUID,
    "toGroupRole" TEXT,
    "before" JSONB,
    "shares" JSONB,
    "baseVersion" INTEGER,
    "appliedVersion" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "GroupProposal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GroupProposal_kind_check" CHECK ("kind" IN ('split', 'demote', 'revoke')),
    CONSTRAINT "GroupProposal_status_check" CHECK ("status" IN ('pending', 'applied', 'refused', 'expired', 'cancelled')),
    CONSTRAINT "GroupProposal_payload_check" CHECK (
      ("kind" = 'split' AND "shares" IS NOT NULL AND "before" IS NOT NULL)
      OR ("kind" = 'demote' AND "toGroupRole" IN ('coleader', 'member'))
      OR "kind" = 'revoke'
    )
);

-- One pending split per work, one pending leadership proposal per person concerned: the race-proof guard.
CREATE UNIQUE INDEX "GroupProposal_split_pending_key" ON "GroupProposal" ("workId") WHERE "kind" = 'split' AND "status" = 'pending';
CREATE UNIQUE INDEX "GroupProposal_leader_pending_key" ON "GroupProposal" ("workId", "subjectId") WHERE "kind" <> 'split' AND "status" = 'pending';
CREATE INDEX "GroupProposal_workId_createdAt_idx" ON "GroupProposal"("workId", "createdAt");
CREATE INDEX "GroupProposal_projectId_idx" ON "GroupProposal"("projectId");
CREATE INDEX "GroupProposal_proposerId_idx" ON "GroupProposal"("proposerId");
CREATE INDEX "GroupProposal_subjectId_idx" ON "GroupProposal"("subjectId");

-- One answer per person and proposal. Append-only.
CREATE TABLE "GroupProposalConsent" (
    "id" UUID NOT NULL,
    "proposalId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "decision" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupProposalConsent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GroupProposalConsent_decision_check" CHECK ("decision" IN ('accept', 'refuse'))
);

CREATE UNIQUE INDEX "GroupProposalConsent_proposalId_accountId_key" ON "GroupProposalConsent"("proposalId", "accountId");
CREATE INDEX "GroupProposalConsent_accountId_idx" ON "GroupProposalConsent"("accountId");

-- Keyed on the Work like GroupEvent (CS-16: the history outlives a project purge). Accounts are tombstoned, never
-- deleted (F-14): SET NULL / CASCADE on Account only keep test teardowns simple.
ALTER TABLE "GroupProposal" ADD CONSTRAINT "GroupProposal_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupProposal" ADD CONSTRAINT "GroupProposal_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupProposal" ADD CONSTRAINT "GroupProposal_proposerId_fkey" FOREIGN KEY ("proposerId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupProposal" ADD CONSTRAINT "GroupProposal_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupProposalConsent" ADD CONSTRAINT "GroupProposalConsent_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "GroupProposal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupProposalConsent" ADD CONSTRAINT "GroupProposalConsent_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
