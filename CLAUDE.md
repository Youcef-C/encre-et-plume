# Encre & Plume

A French manga-creator collaboration platform that grows the French manga market by connecting the whole
chain: **Find a partner → Create together → Publish & be read → Get scouted by a publisher.** User types:
Reader (lecteur·rice), Writer (scénariste), Illustrator (dessinateur·rice), Publisher/Editor (verified
`editor`), Editorial staff (`maintainer`), Admin.

## Scaling & reliability (target: tens of thousands of users — see `ARCHITECTURE.md`)
- **Modular monolith, NOT microservices.** Keep clean module boundaries per domain; scale by running N
  stateless instances behind a load balancer. Don't split services preemptively — only if a measured
  bottleneck forces it.
- **Stateless app servers.** No in-process session/state (JWT in cookie; sessions/denylist/rate-limit/cache
  in Redis). The **WebSocket gateway MUST use the Redis adapter** so realtime fans out across instances.
- **Background queue (`F-8`, BullMQ on Redis):** slow / bursty / money work runs OFF the request path —
  email, notification fan-out, image processing, **Stripe webhooks**, **payouts**. A worker is a second
  entrypoint into THIS monolith (shared modules), not a service. Provide a `QueueService.enqueue()` seam.
- **Payments are queue + DB-transaction + idempotent** (`MR-*`): the webhook verifies the signature,
  persists the raw event (dedup on Stripe `event.id`), returns 200 fast, then enqueues; the worker does the
  money write inside an **ACID Postgres transaction** with an idempotency key; a reconciliation job catches
  drift. The queue does NOT replace the DB transaction — both are required.
- **Database:** index + **paginate every list**, avoid N+1, use a connection pooler (PgBouncer, deployed —
  transaction mode, so **never introduce session-scoped Postgres state**: no `LISTEN/NOTIFY`, no session
  advisory locks, no `SET SESSION`); **index every foreign key** (Postgres indexes none automatically, and
  RESTRICT/SET NULL/CASCADE each scan the child table on a parent delete); PKs are **UUIDv7 in native
  `uuid` columns**; read replicas only later if reads dominate.
- **A membership change affects the FUTURE — it never rewrites the past** (user rule, 2026-08-02; the
  cross-cutting form of [[CS-10]] / [[CS-11]] / [[MR-5]] / [[MR-6]]). Whoever holds the keys today must not
  be able to edit the record of what already happened. Three concrete invariants, and they bind any story
  that touches groups or money, not just the ones that named them:
  - **Revenue is attributed when EARNED**, against the split version in force at that moment. `RevenueSplit`
    is versioned and append-only; every earning records its version; payouts settle against **that**, never
    the live split. A payout that re-reads the current ratio lets a leader change it the day before a run
    and take money someone else earned.
  - **Revocation is a money and attribution operation, not just an access one.** Leaving or being removed
    never forfeits revenue already earned, and never deletes a credit: `WorkCreator` is **retired, never
    deleted**. Credits are per **contribution**, not per current membership.
  - **Nothing consequential is unilateral or silent**: a change that reduces someone's share needs their
    consent; a leader/co-leader is demoted or revoked only with their consent or all other leaders';
    nobody grants themselves a permission they lack; every such change lands in an append-only history the
    whole group can read.
  Attribution additionally is **not negotiable** — under French law the *droit de paternité* is
  inaliénable (CPI L121-1), so "remove a credit" must not exist as an operation (only [[AD-5]] moderation).
- **Media/images (`F-10`):** bytes live in S3-compatible object storage (never Postgres / the app server);
  uploads go **direct-to-storage via presigned URLs** (the API never proxies bytes), derivatives via the
  `image-processing` queue, delivery via **CDN** (public URLs) or short-lived **signed URLs** (private:
  premium chapters, private attachments). Allowlist content types, cap size/dimensions, strip EXIF. Keep
  plain `<img>` + CDN `srcset` (no `next/image`).
- **Observability is required (`F-9`):** Sentry error tracking, structured logs with a request/correlation
  id, `/health` + readiness, metrics (RED + queue depth + DB pool), and actionable alerts. Never log
  secrets/PII (RGPD).

## Repo layout
The monorepo **root config is already provided** (`package.json`, `pnpm-workspace.yaml`, `turbo.json`,
`tsconfig.base.json`, `.nvmrc` = Node 24, `.gitignore`, `.github/` CI/CD). The pipeline's Manager adds
`apps/` and `packages/` into this existing skeleton on the first `/build-story` run — it must not clobber
the root config. Use the latest stack majors (Next.js 15, NestJS 11, Prisma 6) on Node 24.

## The backlog (`user-stories/`)
111 stories across 8 epics, indexed by `user-stories/README.md`. Each story is `As a … I want … so that …`
with separate **Frontend** and **Backend** acceptance criteria, **Dependencies** as `[[ID]]` cross-refs,
and a **Fidelity** flag (`Explicit` = drawn in the design; `Inferred` = intended but not fully drawn —
treat its criteria conservatively and confirm open questions). IDs: `F-` foundation, `DR-` discovery &
reading, `MC-` matching & collaboration, `CS-` creation studio, `PUB-` publishing & engagement, `PE-`
publisher space, `MR-` monetization, `AD-` admin.

## Building features — the agent pipeline
Run **`/build-story <ID>`** (e.g. `/build-story F-1`) to implement a story end-to-end. The main session
orchestrates four role-specialized subagents (in `.claude/agents/`):

`project-manager → fullstack-developer → qa-test → reviewer`

The **fullstack-developer** builds the backend slice first, then the frontend against those real contracts,
writing both `backend-notes.md` and `frontend-notes.md`. The **reviewer** is the quality gate. On a blocking
FAIL the pipeline loops back to the **project-manager** with the feedback and runs again — **max 3 rounds**,
then it stops and reports. Agents hand off through files in `.claude/pipeline/<ID>/` (`plan.md`,
`backend-notes.md`, `frontend-notes.md`, `qa-report.md`, `review.md`, `state.json`). Pass an epic folder
(e.g. `00-foundation`) to fan out story-by-story.

## Conventions
- **TDD** — write the failing test before the implementation (API + web).
- **Split test runs** — the e2e suite is large; per story, run only that story's Playwright spec file(s)
  plus a short smoke (auth + nav), not the whole suite. Run the full e2e suite (sharded if needed) at epic
  boundaries / before an epic's final push, not on every story. Unit suites stay scoped
  (`pnpm --filter <pkg> test -- <pattern>`) while iterating; the full `pnpm test` still gates commits.
- **Ponytail laziness** — the simplest solution that works: reuse existing code, prefer the platform/
  stdlib, no speculative abstractions. Smallest correct diff wins.
- **Language** — UI copy stays in **French** (from the stories, e.g. "Lire maintenant",
  "Trouver des partenaires"); code, identifiers, comments, and commits are in **English**.
  **Inclusive writing without the point médian** (user rule 2026-12-14): never « un·e », « dessinateur·rice »,
  « connecté·e »… Use gender-neutral French first (crafts « Scénario » / « Dessin » as role labels,
  « personne », « membre », « artiste », « responsable », « le lectorat »), a doublet (« un ou une ») only
  when no neutral wording reads naturally, never masculine-only. Stored keys (e.g. `'dessinateur·rice'` in
  Profile.seekingTargetRole) are data, not copy — they stay; display them through their label maps.
  **No em dashes** « — » in anything the product shows (copy, aria, server messages, notifications,
  emails, seed content) — use punctuation or `<Parts>`; tab titles come from the root `title.template`
  « X | Encre & Plume ». En dashes stay only inside number ranges (« 03–04 »).
- **Authz** — role gating per story `F-2` (utilisateur / editor[verified] / maintainer / admin); enforce
  server-side, never trust client role claims. Editor access requires the admin-set verified flag (`AD-3`).
- **Design system** — the **redesign** identity (user, 2026-12-13; replaces the halftone/offset-shadow
  manga-zine look): Anton (display) + Zen Kaku Gothic New (body), ink `#16130f`, grey paper `#ececec`,
  white `--surface` cards, red `#e8261c` reserved for states and the main CTA, **4px radius everywhere**,
  flat (no hard offset shadows, no halftone body), 1px `--line` borders, a 2px ink rule under headers and
  table heads, and a light + dark token set. Reuse tokens/components in `apps/web`; don't reinvent them.
  Accessibility basics are required, not optional. Page wrappers must NOT paint their own `background` —
  let the `body` (`--paper`) show through; only cards/panels carry a surface fill (`--surface`).
  The body paper is a **subtle fixed gradient** from `--paper` to `--paper-2` (user, 2026-12-17: a plain
  colour was too flat), in both themes; keep it on `body` only, never repaint it per page.
- **Button colors** (user rule — the fixed scheme): every button uses ONE shared intent class from
  `apps/web/app/globals.css`; **never hand-style a button's colors inline** (no ad-hoc `background:
  var(--accent)` / `#c0392b` on a `<button>`, no local `footerBtn`/`actionBtn` color helpers).
  `.ep-btn-primary` (accent **red**) = main CTA · `.ep-btn-secondary` (**white**/card outline) = cancel/
  alternate · `.ep-btn-dark` (**ink/black**) = neutral high-contrast · `.ep-btn-success` (**green**) =
  confirm/accept/validate · `.ep-btn-danger` (destructive **red** `var(--danger)`, + `.ep-btn-danger-outline`
  for a two-step delete) = **delete/leave/destroy**. `--danger` resolves to the accent red `#e8261c`
  (user decision 2026-07-26 — a deliberate deviation from the prototype's brick `#c0392b`); never hardcode
  either hex, always use the token so the scheme stays changeable in one edit. **Accepted trade-off, do not
  re-flag:** white on `#e8261c` measures 4.44:1, marginally under the WCAG AA 4.5:1 floor, and a hovered
  `.ep-btn-danger-outline` fills solid so it matches the primary CTA. The user chose this knowingly
  (2026-07-26); the outline→solid two-step is what distinguishes destroy from the CTA at rest. Dense UIs use the `.ep-btn-compact--<intent>` size.
  A **DELETE / destructive** action ALWAYS uses `danger` (ties into the CRUD-completeness rule). Per-
  instance layout (width, min-height, padding) stays inline; the class only carries color + the idiom.
- **No emojis in the UI** (user rule — overrides any emoji/dingbat the prototype draws). Every pictogram
  comes from the shared SVG icon set `apps/web/components/icons.tsx` (chunky ink-style strokes); extend
  that file when a new icon is needed. **Check/cross marks are pictograms, not typography** (user rule
  2026-07-26): `✓ ✔ ✅ ✕ ✖ ❌ ✗` must never be rendered as text — use the `icons.tsx` check/cross icons,
  including inside status labels ("✓ Accepté") and permission tables. Only true typography stays literal:
  arrows `→`, `＋`, `◆`, `‹ ›` chevrons.
- **No « · » separators** (user rule 2026-12-13 — overrides the redesign, which draws them everywhere).
  Parts of a line are told apart by hierarchy, never a dot: `apps/web/components/Parts.tsx` renders
  each part in its own span — the lead keeps the line's colour in bold, the rest drop to `--muted2`
  (`<Parts items={['Toi', 'scénario']} />`); counts use `peers` with the numbers in `<b>`
  (`13 planches  5 validées`). Visible string-only props use French punctuation instead (comma, colon,
  parentheses); aria-label/title/alt join with « , ». The inclusive point médian is gone too (see
  Language).
- **On-brand form controls** (user rule): never render bare native checkboxes/selects — use the shared
  `apps/web/components/form/OnBrandCheckbox.tsx` / `OnBrandSelect.tsx` / `OnBrandMultiSelect.tsx`.
  `OnBrandSelect` is a **custom popover listbox** (not a styled native `<select>`) — no native select
  may render anywhere in the app; multi-selects show their selected values as removable chips outside
  the trigger. Genre/tag entry is never free
  text: use `GenreChip` + `GenreSuggestInput` backed by the `packages/shared/src/genres.json` vocabulary
  (`F-20`). Filter UIs auto-apply on change (no "Appliquer" button) with debounced text inputs.
- **Floating layers escape their parents** (user rule — this keeps recurring): a menu, dropdown, listbox,
  popover, tooltip or picker must **never** be `position: absolute` inside the flow. Some ancestor —
  a scrolling list, a card with `overflow: hidden`, a panel — always ends up clipping it, and the bug
  only shows on one screen. Anchor it instead: `position: fixed` at coordinates measured from the
  trigger's `getBoundingClientRect()`, plus the native **`popover` attribute (top layer)** when the
  browser has it (feature-detect imperatively in an effect, never in JSX — an SSR/client attribute
  mismatch), and re-place it on `scroll` (**capture**, so inner scrollers count) + `resize`. Clamp into
  the viewport and keep the popover off the row it acts on. `OverflowMenu.tsx` and `OnBrandSelect.tsx`
  are the reference implementations — reuse them rather than hand-rolling a fourth popover. **Never**
  "fix" a clipped menu by adding `overflow: visible` to an ancestor: that breaks the ancestor's own
  scrolling and the next parent clips it anyway.
- **Redesign REPLICA (not approximation)** — the UI must be a faithful **replica** of the redesign, the
  single source of truth (user, 2026-12-13): **`Manga creator collaboration platform/Redesign/Plateforme - Ecrans.dc.html`**
  (26 platform screens) and **`Manga creator collaboration platform/Redesign/Studio - Directions.dc.html`**
  (15 Studio screens — a **rework** of the Studio, not a reskin: the kanban is replaced by the chemin de
  fer / Relais / Atelier / table de montage model). Do NOT invent layouts, nav items, controls, icons, or
  copy — reproduce what the redesign draws. The old `Encre et Plume - Prototype.dc.html` is only a fallback
  for screens the redesign does not cover (espace rédaction, admin), drawn with the new tokens. Progress
  and the screen → route map live in `.claude/pipeline/REDESIGN/plan.md`.
  - **Induced deviations are allowed:** when a requirement forces a control the redesign doesn't draw
    (e.g. a filter needs multi-select but the design shows a solo select, or a related page needs a better
    input such as a normalized city/region autocomplete), the plan MAY deviate — keep the design-system
    look (OnBrand* components, tokens), stay minimal, and record the deviation + reason in `plan.md` / the
    dev notes so QA and the reviewer grade against the deviation, not the raw design.
  - **Finding the right section:** each redesign file delimits every screen with a banner comment
    `<!-- ══════════ NAME ══════════ -->` and a `<div id="p1">` (platform) / `<div id="3a">` (studio)
    wrapper. Each screen is drawn twice, `data-variant="clair"` and `data-variant="sombre"`, and the menus,
    popovers and modals its buttons open are drawn **under** the screen in the same frame. The global
    header is the first bar of each platform frame; the Studio has its own dark bar + tab row instead. To
    build/verify a screen: grep its banner (e.g. `PROFIL`, `GALERIE`, `ŒUVRE`, `CLASSEMENT`, `MESSAGES`),
    read that whole section, and replicate it: same structure/DOM order, the exact inline-style values
    (padding, `1px solid var(--line)` borders, `border-radius:4px`, the hatch cover placeholder
    `repeating-linear-gradient(45deg,var(--hatch) 0 2px,transparent 2px 7px)`, halftone dot avatars
    `radial-gradient(var(--ink) 1.4px,transparent 1.5px)`), the same tokens, and **verbatim French copy**.
    Glyphs the redesign writes as text (`✕`, `▾`, `⌕`, `✓`) map to `icons.tsx` icons per the emoji rule.
  - Keep the real wiring (auth, routes, session, live data) but the **markup + styling must match the
    redesign section**. Don't change its look.
  - Screens with a drawn frame must be a visual replica of their section. Screens without one still use
    the same tokens/components and the nearest analogous redesign patterns. Lean on `frontend-design`.
- **Responsive** — every screen must work on mobile, tablet, and desktop. The redesign defines the
  **desktop** replica (1280px frames); you must also adapt it down gracefully (the redesign itself is desktop-only — don't
  expect mobile markup in it). Targets ~**375px** (mobile), ~**768px** (tablet), ~**1280px+** (desktop):
  no horizontal overflow, fluid/wrapping layouts, multi-column grids reflow to fewer columns, the primary
  nav collapses into a menu/hamburger on narrow widths, tap targets ≥ ~44px, modals/overlays usable on
  mobile. Build mobile-first with CSS (media queries / clamp / flex-wrap / grid auto-fit) — don't ship a
  desktop-only fixed-width layout. QA and the reviewer test all three breakpoints.
- **Handoff discipline** — each agent reads its inputs from `.claude/pipeline/<ID>/` and writes its named
  artifact there; don't skip the artifact.
