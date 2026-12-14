# Stream engage: admin console, reports, comments, reviews, moderation

Worktree `.worktrees/engage`, branch `feat/stream-engage`, migration prefix `20261216`.
**Global Constraints:** `docs/superpowers/plans/2026-12-14-backlog-constraints.md` (read it first, it binds every task).
Spec: each task's story file. Admin screens are drawn in the old `Encre et Plume - Prototype.dc.html`
(grep its admin section); render them with the redesign tokens and components.

### Task 1: AD-1 Admin panel access & role management
Story: `user-stories/07-admin-moderation/AD-1-admin-panel-access-role-management.md`.
`/admin` and `/admin/queues` exist and are wrapped by `StaffGate role="admin"` in
`apps/web/app/admin/layout.tsx`; `PATCH /accounts/:id/role` exists behind `RolesGuard`. Build the
admin console shell (navigation to the moderation sections other stories fill in) and the role
management UI. The admin nav must be easy for later stories (here and in the publisher/money
streams) to extend: one list of sections in one file.

### Task 2: PUB-6 Report content « Signaler »
Story: `user-stories/04-publishing-engagement/PUB-6-report-content.md`.
One report model + endpoint for every reportable target type the story lists. Use the existing
`OverflowMenu` on the work/illustration/profile surfaces for the « Signaler » entry.

### Task 3: AD-2 Reports handling « Signalements »
Story: `user-stories/07-admin-moderation/AD-2-reports-handling-signalements.md`.
Admin queue of Task 2's reports, in the Task 1 console.

### Task 4: PUB-2 Comments
Story: `user-stories/04-publishing-engagement/PUB-2-comments.md`.
Honour `Chapter.allowComments`. Add the « Signaler » entry on comments (Task 2's endpoint).

### Task 5: PUB-3 Reviews « Avis »
Story: `user-stories/04-publishing-engagement/PUB-3-reviews-avis.md`.
A `Review` model already exists (seeded, shown on the work page): extend it, don't add a second one.

### Task 6: AD-5 Comment & review moderation
Story: `user-stories/07-admin-moderation/AD-5-comment-review-moderation.md`.

### Task 7: AD-4 Content moderation (works, illustrations)
Story: `user-stories/07-admin-moderation/AD-4-content-moderation-works-illustrations.md`.
The work page and illustration viewer already show admin moderation bars using the real
`account.role` (`components/oeuvre/WorkHero.tsx`, the illustration viewer): wire them to real,
`RolesGuard`-protected endpoints if they are not yet.

### Task 8: AD-6 User management & ban
Story: `user-stories/07-admin-moderation/AD-6-user-management-ban.md`.
A ban must end the user's sessions (session/denylist store in Redis, see the auth module).

### Task 9: AD-13 Sanctions & appeals
Story: `user-stories/07-admin-moderation/AD-13-sanctions-appeals.md`.

### Task 10: AD-10 User action log
Story: `user-stories/07-admin-moderation/AD-10-user-action-log.md`.
Prefer reading existing event sources (`Event`, `GroupEvent`, `RelayEvent`, moderation records)
over a second write path, unless the story demands an append-only log.

### Task 11: AD-11 Message oversight
Story: `user-stories/07-admin-moderation/AD-11-message-oversight.md`.
RGPD: access to private messages only through the story's stated trigger (e.g. a report), logged.

### Task 12: AD-14 Support ticket triage
Story: `user-stories/07-admin-moderation/AD-14-support-ticket-triage.md`.
`SupportTicket` exists (F-21): extend it.

### Task 13: AD-7 Platform stats
Story: `user-stories/07-admin-moderation/AD-7-platform-stats.md`.
Read the existing `DailyStat` / `Event` aggregates (F-23, DR-13); no second analytics pipeline.
