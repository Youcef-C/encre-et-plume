# Backlog build (2026-12-14): global constraints for every stream

Four streams build the rest of the backlog in parallel, each in its own git worktree and branch,
all merging into the integration branch `feat/backlog`:

| Stream | Worktree | Branch | Migration timestamp prefix |
|---|---|---|---|
| studio | `.worktrees/studio` | `feat/stream-studio` | `20261215` |
| engage | `.worktrees/engage` | `feat/stream-engage` | `20261216` |
| publisher | `.worktrees/publisher` | `feat/stream-publisher` | `20261217` |
| money | `.worktrees/money` | `feat/stream-money` | `20261218` |

## The spec
- **The story file is the spec** (`user-stories/<epic>/<ID>-*.md`). Read it whole, including Notes.
- **The repo `CLAUDE.md` binds and overrides the story** where they disagree. In particular:
  - French UI copy; inclusive writing with **no point médian** (« un·e », « dessinateur·rice »),
    gender-neutral first (« personne », « membre », « artiste », crafts « Scénario » / « Dessin »),
    never masculine-only nouns. **No em dashes** « — » in anything shown. **No « · » separators**
    (use `<Parts>` from `apps/web/components/Parts.tsx`). Story copy such as « Enregistré ✓ » or
    « Trouver un·e partenaire » is rewritten to these rules.
  - **No emojis; check/cross marks are icons** from `apps/web/components/icons.tsx` (extend it if needed).
  - **Buttons** use one intent class (`.ep-btn-primary` / `-secondary` / `-dark` / `-success` /
    `-danger` / `-danger-outline`, `.ep-btn-compact--<intent>` for dense UI). Never inline colors.
    Destructive = danger.
  - **On-brand controls only**: `components/form/OnBrandCheckbox.tsx`, `OnBrandSelect.tsx`,
    `OnBrandMultiSelect.tsx`; genres via `GenreChip` + `GenreSuggestInput`. No native select/checkbox.
  - **Floating layers** (menus, popovers, pickers) anchored like `OverflowMenu.tsx` /
    `OnBrandSelect.tsx` (reuse them); never `position:absolute` in flow, never `overflow:visible` fixes.
  - Design tokens of the redesign (4px radius, 1px `--line`, `--surface` cards, flat, red only for
    states + main CTA). Page wrappers never paint a background. Responsive at 375 / 768 / 1280
    (no horizontal overflow, 44px tap targets). Accessibility basics (labels, focus, keyboard).
  - **Replica rule**: if the redesign (`Manga creator collaboration platform/Redesign/*.dc.html`)
    draws the screen, replicate that section. Admin, rédaction, news, calendar, monetization screens
    are not in the redesign: use the old `Encre et Plume - Prototype.dc.html` section if it draws one,
    else the nearest redesign patterns, with the same tokens/components.
- **Inferred stories**: implement the acceptance criteria conservatively. Where the story leaves a
  question open, take the simplest reading that satisfies the criteria and write the ruling in your
  report. Do not build speculative extras.
- **Dependencies on unbuilt stories**: build only what this story needs. If the story references a
  surface another story will build (e.g. a « Signaler » button before reports exist), leave it out
  or use the seam that exists, and note it in the report. Never block on it.

## Before writing code
- **Look first.** Much already exists: Prisma models (`Review`, `Contest`, `EditorPick`,
  `Announcement`, `FundingGoal`, `Work.complete`, `Notification`, `SupportTicket`, `Event`/`DailyStat`,
  `RelayEvent`, `GroupEvent`...), API modules in `apps/api/src/*`, pages in `apps/web/app/*`,
  components in `apps/web/components/*`, shared types in `packages/shared/src`. Extend what exists;
  never duplicate a helper, type, label map or component that lives a few files over.
- Staff pages are gated client-side by `apps/web/components/StaffGate.tsx` (already wraps
  `/admin/*`, `/espace-editeur`, `/espace-redaction`). The real boundary is the API:
  `RolesGuard` (`apps/api/src/auth/guards/roles.guard.ts`) reads role + verified from the DB;
  `editor` requires `verified`. Every staff/owner endpoint is enforced server-side.

## Visibility gates (every new read of user content: reviews keep catching misses)
Any endpoint that serves or accepts content attached to a work, chapter, illustration, profile,
comment or message applies ALL of these, through the existing helpers (never a copy):
- published / public only (`publishedAt` not null, chapter status + `publishAt`), unknown and
  non-public both answer the same 404;
- not revoked by moderation (AD-4): never write `publishedAt: { not: null }` by hand for a work or an
  illustration, spread `PUBLIC_CONTENT` from `apps/api/src/moderation/visibility.ts` into the `where`
  (a chapter: `work: PUBLIC_CONTENT`; a row already loaded: `isPublicContent(row)`; raw SQL: `publicContentSql(alias)`). Only the work page
  and the illustration detail read a revoked row, for its current creators and the staff
  (`mayViewHidden`, with the notice), plus the staff console `GET /admin/content`;
- the DR-10 18+ gate: `AgeGateService.assertMayView18Plus(accountId, req.identityDegraded)` when the
  target is 18+ (illustration genres via `hasPlus18Genre`, works/chapters via `isWork18Plus`);
  degraded identity → 503, never a leak;
- premium chapters: the reader's access decision (`reader.service.ts`), not a re-implementation;
- MC-10 blocks/mutes between the viewer and the author;
- soft-deleted accounts (F-14 tombstone, `Account.deletedAt`): their content and names are not served.

## Backend rules (from CLAUDE.md, restated because reviewers grade them)
- Modular monolith: one Nest module per domain. Paginate every list; index every foreign key;
  UUIDv7 PKs in native `uuid` columns (copy the existing models' pattern); no N+1.
  No session-scoped Postgres state (PgBouncer transaction mode).
- Slow/bursty work (email, notification fan-out, image processing, webhooks, payouts) goes through
  the existing `QueueService.enqueue()`; notifications through the existing notifications service.
- **Membership change affects the future, never the past** (see CLAUDE.md): revenue attributed when
  earned against the split version then in force; `WorkCreator` retired, never deleted; nothing
  consequential is unilateral or silent; credits can never be removed (only AD-5 moderation).
- Money (MR-*): webhook verifies signature, stores the raw event deduped on `event.id`, returns 200
  fast, enqueues; the worker writes money inside one Postgres transaction with an idempotency key.
- Never log secrets or PII.

## Migrations
- Hand-write `apps/api/prisma/migrations/<YYYYMMDDHHMMSS>_<name>/migration.sql`, the timestamp
  starting with **your stream's prefix** (table above), increasing within the stream.
- Update `apps/api/prisma/schema.prisma` to match, then apply and regenerate. **The `.env`'s
  `DIRECT_DATABASE_URL` points at port 5433, which is now ANOTHER project's Postgres: never run a
  Prisma command against it.** The Encre & Plume database is on port 5436. Always run, from the
  worktree root:
  `cd apps/api && set -a && source ../../.env && set +a && export DIRECT_DATABASE_URL="${DIRECT_DATABASE_URL/localhost:5433/localhost:5436}" && pnpm exec prisma migrate deploy && pnpm exec prisma generate`
  (the output must name `localhost:5436`). Do not edit `.env`.
- **Additive only.** The dev database is shared by all four streams: never drop or rename a table or
  column another story owns, never `migrate reset`, `migrate dev`, `db push --force-reset` (blocked
  for agents anyway).

## Tests and verification
- `packages/shared` is consumed from its `dist/`: after changing it (or after a merge that changed
  it) run `pnpm --filter @encre-et-plume/shared build` before typechecks and tests.
- **TDD**: write the failing test first (API jest specs next to the code; web vitest in
  `apps/web/__tests__`). Iterate with scoped runs:
  `pnpm --filter @encre-et-plume/api test -- <pattern>`, `pnpm --filter web test -- <pattern>`.
- Before committing: full API + web unit suites, `pnpm --filter @encre-et-plume/api typecheck`,
  `pnpm --filter web typecheck`, `pnpm --filter web lint` (no new errors).
- **Write** the story's Playwright spec (`apps/web/e2e/<id-lowercase>.spec.ts`, following the
  existing specs' mocking/seed patterns) but **do NOT run Playwright and do NOT start servers on
  ports 3000/3001**: the four streams share those ports and the dev database. The controller runs
  e2e serially after merging.
- Seed: a story that adds a visible surface adds realistic French seed data to the existing seed
  scripts in `apps/api/prisma/` (coherent with the existing seed, no placeholders or « — »). You may
  not reseed the shared dev database yourself.

## Git
- Work and commit **only inside your stream's worktree**, on your stream's branch. Never push,
  never switch branches, never touch `/Users/youcef/Projects/encre-et-plume` itself (the main
  checkout) or another stream's worktree.
- **Start of every task**: `git merge --no-edit feat/backlog` to pick up the other streams' merged
  work. Resolve conflicts keeping both sides (schema models, module imports, seed additions, nav
  entries, label maps), then `prisma generate` + both typechecks before you start the story.
- Conventional commits in English, e.g. `feat(PUB-2): comments on chapters and illustrations`.
  No attribution lines. Several commits per story are fine.
- Do not write `.claude/pipeline/*` files: your report file replaces them.
