# Stream studio: Studio leftovers, scheduling, publishing, calendar

Worktree `.worktrees/studio`, branch `feat/stream-studio`, migration prefix `20261215`.
**Global Constraints:** `docs/superpowers/plans/2026-12-14-backlog-constraints.md` (read it first, it binds every task).
Spec: each task's story file. No separate design spec.

### Task 1: CS-14 Œuvre completion status
Story: `user-stories/03-creation-studio/CS-14-oeuvre-completion-status.md`.
`Work.complete` already exists and feeds the STATUT filter. The INFOS editor is the redesign Studio
frame `8 · INFOS` (`/projet/[slug]` Infos tab). « Enregistré ✓ » → the saved indicator the INFOS tab
already uses (check icon, not a text glyph).

### Task 2: CS-17 Zoom in the editor
Story: `user-stories/03-creation-studio/CS-17-editor-zoom.md`.
Editor = `/projet/[slug]/editeur/[pageId]` (redesign Studio frame `3 · ÉDITEUR`) and the Atelier
(`2 · ATELIER`, revision route). Client-only unless the story asks to persist.

### Task 3: CS-16 Delete a project
Story: `user-stories/03-creation-studio/CS-16-delete-project.md`.
Two-step danger buttons (`.ep-btn-danger-outline` then `.ep-btn-danger`). Mind the CLAUDE.md
invariants: published works, earned revenue and credits are never destroyed by a project delete;
media deletion through the queue. Reuse the group consent machinery (CS-10, `GroupEvent`) if the
story requires co-author consent.

### Task 4: CS-18 Scenario version comparison
Story: `user-stories/03-creation-studio/CS-18-scenario-version-comparison.md`.
Scenario data lives in `ScenarioDocument` / `ScenarioUpdate` (CS-4, CS-21 compaction). Prefer an
existing diff dependency if one is installed; otherwise a small word-level diff.

### Task 5: CS-19 Version merge validation
Story: `user-stories/03-creation-studio/CS-19-version-merge-validation.md` (long story, read all of it).
Builds on Task 4's comparison view. Relates to CS-24/25/26 (corrections, triage, VALIDÉ gate) which
are built: reuse them.

### Task 6: CS-9 Publish scheduling & cadence
Story: `user-stories/03-creation-studio/CS-9-publish-scheduling-cadence.md`.
Much exists: `Chapter.status` (`scheduled`), `Chapter.publishAt`, the redesign `PUBLIER` frame
(5F, `/projet/[slug]/publier`), `ScheduledReleases.tsx` (« Sorties programmées »). Find what is
missing against the story (cadence, the job that flips scheduled chapters live, follower
notifications) and add only that. The flip-to-published job runs on the queue (BullMQ repeatable
job or delayed job), idempotent.

### Task 7: PUB-1 Publish a chapter
Story: `user-stories/04-publishing-engagement/PUB-1-publish-a-chapter.md`.
Largely covered by Task 6 + the existing publish flow and `Chapter.premium`. Close the gaps only.
Premium **unlock/purchase** belongs to the money stream (MR-1/MR-4): here, only the creator's
free/premium choice and the reader-side locked state that already exists. PUB-4 (follow) is built in
another stream: notify followers through whatever follow relation exists after your
`git merge feat/backlog`; if none exists yet, notify the work's watchlist/favorites and note it.

### Task 8: DR-15 Release calendar « Calendrier »
Story: `user-stories/01-discovery-reading/DR-15-release-calendar-calendrier.md`.
The header already links « Calendrier » (check `apps/web/components/Header.tsx` for the href); the
route does not exist yet. Reads scheduled chapters (Task 6). Paginated / windowed query, indexed.
