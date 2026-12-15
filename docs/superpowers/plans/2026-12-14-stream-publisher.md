# Stream publisher: follow, share, news, contests, editor space, licensing

Worktree `.worktrees/publisher`, branch `feat/stream-publisher`, migration prefix `20261217`.
**Global Constraints:** `docs/superpowers/plans/2026-12-14-backlog-constraints.md` (read it first, it binds every task).
Spec: each task's story file. The redesign draws `ESPACE ÉDITEUR` (Plateforme file): the editor space
tasks replicate it. The admin console shell (nav list of sections) is built by the engage stream's
AD-1: the admin tasks here come late so it has merged into `feat/backlog` by then; extend its nav.

### Task 1: PUB-4 Follow a creator
Story: `user-stories/04-publishing-engagement/PUB-4-follow-a-creator.md`.
Check the profile actions (`components/ProfileActions.tsx`) and `Connection` (MC-8, contacts):
following is a separate, one-way relation, not a connection.

### Task 2: PUB-5 Share
Story: `user-stories/04-publishing-engagement/PUB-5-share.md`.
Prefer the Web Share API with a copy-link fallback; sharing to a contact reuses messaging (MC-9).

### Task 3: PUB-8 News feed & article « Actualités »
Story: `user-stories/04-publishing-engagement/PUB-8-news-feed-and-article.md`.
The header links « Actualités » (check `Header.tsx` for the href); the route does not exist yet.
`Announcement` exists (home banner): decide whether articles extend it or need their own model, and
say why in the report.

### Task 4: PUB-7 Contest participation
Story: `user-stories/04-publishing-engagement/PUB-7-contest-participation.md`.
`Contest` exists (seeded, home): extend it.

### Task 5: PE-1 Editor space access
Story: `user-stories/05-publisher-space/PE-1-editor-space-access.md`.
`/espace-editeur` is already gated by `StaffGate role="editor"` (verified editors only) and the
account menu hides the link otherwise. Close the remaining criteria (e.g. the « demande de
vérification » path for an unverified editor) without weakening the gate.

### Task 6: AD-3 Editor-account verification
Story: `user-stories/07-admin-moderation/AD-3-editor-account-verification-comptes-editeurs.md`.
Admin side of Task 5's request. Lives in the admin console (extend its nav list).

### Task 7: PE-2 Talent radar « Radar de talents »
Story: `user-stories/05-publisher-space/PE-2-talent-radar.md`. Replicate the `ESPACE ÉDITEUR` frame.

### Task 8: PE-3 Shortlist talents
Story: `user-stories/05-publisher-space/PE-3-shortlist-talents.md`.

### Task 9: PE-4 Propose a contract
Story: `user-stories/05-publisher-space/PE-4-propose-a-contract.md`.
Contract proposals reach the creator through notifications + messaging (MC-9). No e-signature
provider: the story's acceptance flow in-app.

### Task 10: PE-5 Trends « Tendances »
Story: `user-stories/05-publisher-space/PE-5-trends.md`. Read existing aggregates (`DailyStat`).

### Task 11: PE-6 Contests « Lancer un concours »
Story: `user-stories/05-publisher-space/PE-6-branded-contests.md`. Builds on Task 4's `Contest`.

### Task 12: AD-9 Contest administration
Story: `user-stories/07-admin-moderation/AD-9-contest-administration.md`. Admin console section.

### Task 13: AD-8 Article & news management
Story: `user-stories/07-admin-moderation/AD-8-article-news-management.md`. Builds on Task 3.

### Task 14: PE-7 Editorial board « Rédaction »
Story: `user-stories/05-publisher-space/PE-7-editorial-board.md`. `/espace-redaction` is the
maintainer stub (already gated by `StaffGate role="maintainer"`).

### Task 15: CS-11 Collaboration rights & licensing agreement
Story: `user-stories/03-creation-studio/CS-11-collaboration-rights-licensing.md`.
Builds on Task 9 (contracts) and CS-10 (group roles, revenue split, `GroupEvent`). CLAUDE.md
invariants apply in full (droit de paternité, consent, append-only history).
