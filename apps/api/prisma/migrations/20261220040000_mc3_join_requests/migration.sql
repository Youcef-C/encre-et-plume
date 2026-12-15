-- MC-3 Mode B « Rejoindre ce projet »: a person asks to join a project's team. Additive only.
--  - `kind` tells a direct proposal (a named recipient) from a join request (the whole team, decided by its leaders);
--  - a join request has no single recipient: `toUserId` becomes nullable, and the CHECK keeps it set for every
--    direct row (the only kind that existed until now) and empty for a join;
--  - a join request always names its project (the team, the toggle, the membership it grants).
CREATE TYPE "InvitationKind" AS ENUM ('direct', 'join');

ALTER TABLE "Invitation" ADD COLUMN "kind" "InvitationKind" NOT NULL DEFAULT 'direct';
ALTER TABLE "Invitation" ALTER COLUMN "toUserId" DROP NOT NULL;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_kind_recipient_check"
  CHECK (("kind" = 'direct' AND "toUserId" IS NOT NULL) OR ("kind" = 'join' AND "toUserId" IS NULL AND "projectId" IS NOT NULL));

-- One pending join request per (person, project): the race-proof form of the story's duplicate rule.
CREATE UNIQUE INDEX "Invitation_join_pending_key" ON "Invitation" ("fromUserId", "projectId") WHERE "kind" = 'join' AND "status" = 'pending';

-- The per-leader acceptance record (CS-10 « leadership decisions require every leader's consent »): one row per
-- leader who answered a join request. Append-only; the request itself carries the outcome.
CREATE TABLE "InvitationDecision" (
    "id" UUID NOT NULL,
    "invitationId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "decision" "InvitationStatus" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvitationDecision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InvitationDecision_decision_check" CHECK ("decision" IN ('accepted', 'declined'))
);

CREATE UNIQUE INDEX "InvitationDecision_invitationId_accountId_key" ON "InvitationDecision"("invitationId", "accountId");
CREATE INDEX "InvitationDecision_accountId_idx" ON "InvitationDecision"("accountId");

-- CS-16 purges a project's invitations: their decisions go with them.
ALTER TABLE "InvitationDecision" ADD CONSTRAINT "InvitationDecision_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "Invitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Accounts are tombstoned, never deleted (F-14); CASCADE only keeps test teardowns simple.
ALTER TABLE "InvitationDecision" ADD CONSTRAINT "InvitationDecision_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
