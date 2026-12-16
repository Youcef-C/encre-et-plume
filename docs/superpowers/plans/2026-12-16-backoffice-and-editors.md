# Back office, rich editors and panel fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the admin panel into a management back office (sortable, filterable, exportable tables with bulk actions, a user page and a home dashboard). Replace the article and contest text boxes with a rich text editor (images, PDF attachments, embedded videos). Fix the contest form spacing, publisher call creation and the panel 404s.

**Architecture:**
- **Tables:** one server list contract (`parseAdminListQuery` + offset pages with totals + a streamed CSV export) consumed by one web `AdminTable` component whose state lives in the URL.
- **Rich text:** TipTap (already installed) with three in-house nodes (figure, attachment, video). It stores HTML that the API sanitizes on write with an extended `sanitize-html` allowlist. Readers get a click-to-load video player.

**Tech Stack:** NestJS 11, Prisma 6 (Postgres via PgBouncer), Next.js 15 / React, TipTap 3, sanitize-html, jest (API), vitest (web), Playwright (e2e).

**Spec:** `docs/superpowers/specs/2026-12-16-backoffice-and-editors-design.md` (read it first; it is the authority).

## Global Constraints

**UI copy and controls:**
- UI copy in French, inclusive without the point médian, no em dash « — » anywhere the product shows text, no « · » separators (`Parts.tsx`), no emojis. Icons come from `apps/web/components/icons.tsx` (add new ones there).
- Buttons use only the intent classes `.ep-btn-primary|secondary|dark|success|danger` (+ `.ep-btn-compact--<intent>`). Every destructive action uses `danger`.
- No native `<select>` or bare checkbox: use `OnBrandSelect`, `OnBrandMultiSelect`, `OnBrandCheckbox`. Native `<input type="date">` is allowed (already used).
- Menus and popovers use `OverflowMenu` (`components/OverflowMenu.tsx`: `{label, width?, placement?, children:(close)=>ReactNode}` + `MenuItem`). Never `position:absolute` in the flow.
- Filters apply on change (no « Appliquer » button); search inputs are debounced 300 ms.
- Responsive at 375 / 768 / 1280 px: no horizontal overflow, tap targets ≥ 44 px. Page wrappers paint no background.

**Server:**
- Authorization is enforced on the server: `@UseGuards(SessionGuard, RolesGuard)` + `@Roles(...)`. Existing section gates stay as they are (users, finances, editor accounts are admin-only).
- PgBouncer transaction mode: no session state. Every list is paginated. Each new sort column on `Account` gets an index (migration).
- Audited actions already written by Postgres triggers (role change, report decision, moderation, sanction, appeal, editor verification, contest, article) must NOT be written again from code. New audited actions get a new `ActionType` in `packages/shared/src/actionlog.ts` and go through `ActionLogService.record`/`recordOrFail`.
- Money flows (refunds, payouts, freezes, adjustments) are never bulk and keep their existing queued, transactional, idempotent paths.
- `Global ValidationPipe` has no `transform`: query values arrive as strings.

**List contract values:**
- `size` ∈ {25, 50, 100}, default 25.
- `dir` ∈ {asc, desc}.
- Unknown sort or filter → HTTP 400.
- Stable tie-breaker on `id`.
- Response shape `{ items, total, page, size }`.

**CSV values:**
- UTF-8 with a BOM, `;` separator, CRLF line endings, French header labels.
- Dates as `dd/mm/yyyy HH:mm` in `Europe/Paris`.
- Read in chunks of 1 000 rows, capped at 100 000, with a last line « Export limité à 100 000 lignes. » when cut.
- String cells starting with `=`, `+`, `-` or `@` are prefixed with `'`.
- Rate limit: 10 exports per 10 minutes per staff account.
- Every export writes one `admin_export` action-log entry before the first byte.

**Bulk:**
- At most 100 ids per call.
- Sanctions need one shared reason (3 to 500 characters).
- No bulk grant of `admin`; admin accounts and the actor's own account are skipped and reported.
- The result is `{ done, failed: [{ id, reason }] }`.

**Video:**
- Providers: YouTube, Vimeo, Dailymotion only.
- Stored as `<div data-video-provider="…" data-video-id="…"></div>`, never an iframe.
- No request to the provider before the reader clicks.
- Players: `https://www.youtube-nocookie.com/embed/<id>`, `https://player.vimeo.com/video/<id>?dnt=1`, `https://www.dailymotion.com/embed/video/<id>`. 16:9.

**Rich text limits** (visible text, counted on the server from the sanitized HTML):

| Field | Visible text | Stored HTML cap |
|---|---|---|
| Article body | 50 000 (`ARTICLE_BODY_MAX`) | 200 000 |
| Contest description | 4 000 | 16 000 |
| Contest rules | 8 000 | 32 000 |

**Process:**
- Test first, always.
- Subagents never run `git checkout`, `git switch`, `git stash` or `git reset`.
- Commit messages never mention AI or assistants.
- Commit by explicit paths.

**Commands:**
- Single API spec: `cd apps/api && npx jest <path>`.
- Single web test: `cd apps/web && npx vitest run <path>`.
- Single e2e spec: `cd apps/web && npx playwright test <path>`.
- Delete `apps/web/*.tsbuildinfo` before a web `tsc --noEmit`.
- Rebuild `packages/shared` (`pnpm --filter @encre-et-plume/shared build`) after changing it.
- API integration specs (`*.integration.spec.ts`) use the dev DB on `localhost:5433` and skip via `dbUnreachable(...)` when it is down.

## Review Focus

1. **A hand-edited URL with a bad sort, filter or page:** the table shows an error card with « Réinitialiser les filtres », not a blank page or an infinite spinner (test in Task 5).
2. **Exporting a list with zero rows:** a CSV with only the header row, still logged with `rows: 0` (test in Task 4).
3. **A bulk action where some accounts changed or vanished between selection and run:** those rows land in `failed` with a reason, and the rest are applied (test in Task 7).
4. **Pasting from Word or Google Docs** (spans, `style`, `font`, `class="MsoNormal"`, `<o:p>`): reduced to allowed formatting, no inline style survives (tests in Tasks 14 and 15 with a Word HTML sample).
5. **Video links with extra parts** (`&t=42s`, `&list=…`, `m.youtube.com`, no `www.`, `youtu.be/<id>?si=…`, `/shorts/<id>`): parsed to the right id. Any other site is refused with the French message (tests in Task 14).

---

### Task 1: Contest form spacing

**Files:**
- Modify: `apps/web/components/espace-editeur/ContestFormModal.tsx:153-161` (`field`, `set`), the level/participation row (`:245`) and the Dates fieldset (`:260`)
- Modify: `apps/web/components/contrats/ContractProposalModal.tsx:111-120` (same `field` pattern, `flex:'1 1 140px'`)
- Test: `apps/web/__tests__/ContestFormLayout.test.tsx` (new)

**Interfaces:** none.

- [ ] **Step 1: Write the failing tests**
  - `it('gives a field no flex basis so a vertical group does not stretch it')`: render `ContestFormModal` (mock `lib/api` as `EspaceEditeurClient.test.tsx` does). For the wrapper of the « Description » label, assert `style.flexBasis` is `''` or `'auto'` and `style.flex` is not `'1 1 160px'`.
  - `it('lays the dates out in a wrapping grid')`: the « Dates » fieldset has `display: grid` and `gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))'`.
  - The same two assertions for `ContractProposalModal` (its fields, its side-by-side group with `minmax(140px, 1fr)`).
- [ ] **Step 2: Run them to see them fail.**
  Run: `cd apps/web && npx vitest run __tests__/ContestFormLayout.test.tsx`. Expected: FAIL on `flex`.
- [ ] **Step 3: Fix the layout.**
  - `field()` drops `flex`.
  - Every side-by-side group (level + participation + team size; the three dates; the jury search row if it is side by side) uses `display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(160px, 1fr))', gap:12`. `ContractProposalModal` uses 140px.
  - Error spans keep their own width.
  - Check by screenshot at 1280 and 375 px that the gaps are gone.
- [ ] **Step 4: Run the test plus `__tests__/EspaceEditeurClient.test.tsx`.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(PE-6): contest form fields no longer stretch to 160px in a vertical group`.

### Task 2: Publishers cannot start a call for projects

**Files:**
- Modify: `apps/api/src/calls/calls.service.ts:294` (`createCall`), `:383` (`seedFromProject`)
- Modify: `apps/web/components/espace-editeur/EspaceEditeurClient.tsx:275,480`, `apps/web/components/appels/AppelsClient.tsx:209-211,298`, `apps/web/components/candidatures/CandidaturesRecuesClient.tsx:384-386,514` (the create path only; keep edit `:502`), `apps/web/components/AccountMenu.tsx:263`, `apps/web/components/creer/NewProjectWizard.tsx:294-295,564-572,816`
- Test: `apps/api/src/calls/calls.service.spec.ts`; web `__tests__/AppelsClient*.test.tsx`, `__tests__/AccountMenu*.test.tsx`, `__tests__/EspaceEditeurClient.test.tsx`, `__tests__/NewProjectWizard.test.tsx` (extend the existing files)

**Interfaces:**
- Produces: `CALL_FORBIDDEN_FOR_EDITOR = 'Les comptes éditeurs ne peuvent pas lancer d’appel à projets.'` (exported from `calls.service.ts`).

- [ ] **Step 1: Write the failing API tests**
  - `createCall` with an account whose `role` is `'editor'` rejects with `ForbiddenException(CALL_FORBIDDEN_FOR_EDITOR)` and creates nothing.
  - `seedFromProject` for an `'editor'` owner resolves without creating a call (no `call.create`).
  - `createCall` for `'utilisateur'` still works (existing tests stay green).
- [ ] **Step 2: Run them to see them fail.**
  Run: `cd apps/api && npx jest src/calls/calls.service.spec.ts`.
- [ ] **Step 3: Implement.**
  - Add `role: true` to the account `findUnique` select in both methods (`:313`, `:390`).
  - `createCall` throws for `editor`.
  - `seedFromProject` returns early for `editor`.
- [ ] **Step 4: Write the failing web tests**
  - With `useSession` mocked to a `role:'editor'` account:
    - « Publier un appel » is absent from `AppelsClient`, from `EspaceEditeurClient` and from `CandidaturesRecuesClient`'s create button;
    - « Mes appels à projets » is absent from `AccountMenu`;
    - the « Je recherche » block is absent from `NewProjectWizard`, and its submit body has no `seeking`.
  - With a `role:'utilisateur'` account, all of them are present.
- [ ] **Step 5: Implement the web gates.**
  - Remove the button and modal from `EspaceEditeurClient` entirely (only publishers use that space). This deviates from the redesign frame; add a comment saying the owner's rule of 2026-12-16 wins.
  - Gate the others on `account?.role !== 'editor'`.
  - Keep the edit entry points (`CandidaturesRecuesClient :502`, `CallDetailModal :430`).
- [ ] **Step 6: Run the API spec and the four web test files.** Expected: PASS.
- [ ] **Step 7: Commit** `fix(MC-4): a publisher account cannot start a call for projects`.

### Task 3: Known broken panel links

**Files:**
- Modify: `apps/web/components/admin/ArticleEditor.tsx:277` (the `ContestSidebar` `href`)
- Modify: `apps/web/components/redaction/RedactionDesk.tsx:29`
- Modify: `apps/web/components/admin/sections.ts` (label of `/admin/appels`)
- Test: `apps/web/__tests__/ArticlesAdmin.test.tsx`, `apps/web/__tests__/RedactionDesk*.test.tsx` (extend or create)

**Interfaces:** none.

- [ ] **Step 1: Write the failing tests**
  - In `mode="editor"` the linked contest's link `href` is `/espace-editeur/concours/<id>`.
  - In staff mode it is `/admin/concours/<id>`.
  - The redaction desk card to `/admin/appels` reads « Appels de sanctions » with the description « Trancher les contestations de sanctions ».
  - The admin nav label for `/admin/appels` is « Appels de sanctions ».
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `fix(AD-8): panel links point to pages staff and publishers can open`.

### Task 4: Server list contract and CSV export

**Files:**
- Create: `packages/shared/src/admin-list.ts` (export it from the shared index)
- Create: `apps/api/src/admin-list/admin-list.ts`, `apps/api/src/admin-list/csv-export.ts`
- Modify: `packages/shared/src/actionlog.ts` (new `ActionType` `'admin_export'`, label « Export de données »)
- Test: `apps/api/src/admin-list/admin-list.spec.ts`, `apps/api/src/admin-list/csv-export.spec.ts`

**Interfaces:**
- Produces in shared:
  - `ADMIN_LIST_SIZES = [25, 50, 100] as const`
  - `type AdminListSize = 25 | 50 | 100`
  - `type SortDir = 'asc' | 'desc'`
  - `interface AdminListResponse<T> { items: T[]; total: number; page: number; size: AdminListSize }`
  - `interface AdminBulkResult { done: number; failed: { id: string; reason: string }[] }`
  - `ADMIN_BULK_MAX = 100`
  - `CSV_EXPORT_MAX_ROWS = 100_000`
- Produces in the API:
  - `interface AdminListSpec<S extends string, F extends string> { sorts: readonly S[]; defaultSort: S; defaultDir: SortDir; filters: readonly F[] }`
  - `interface AdminListQuery<S, F> { q?: string; sort: S; dir: SortDir; page: number; size: AdminListSize; filters: Partial<Record<F, string[]>>; ids?: string[] }`
  - `parseAdminListQuery<S, F>(raw: Record<string, unknown>, spec: AdminListSpec<S, F>): AdminListQuery<S, F>`: throws `BadRequestException`. Reserved keys: `q`, `sort`, `dir`, `page`, `size`, `ids`. `q` is trimmed, max 100 characters. `page` is an integer from 1 to 100 000. A filter value is comma-separated into an array. `ids` holds at most 100 uuids.
  - `pageArgs(q: { page: number; size: number }): { skip: number; take: number }`
  - `csvCell(v: string | number | boolean | Date | null | undefined): string`
  - `runAdminExport(deps: { redis: RedisService; actionLog: ActionLogService }, req: AuthRequest, res: Response, x: { list: string; filename: string; filters: Record<string, unknown>; total: number; header: string[]; fetchChunk: (skip: number, take: number) => Promise<(string | number | boolean | Date | null)[][]> }): Promise<void>`. It applies the rate limit, then `recordOrFail({ actorId, action: 'admin_export', metadata: { list, filters, rows: min(total, cap) } })`, then streams. Headers: `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="<filename>-<yyyy-mm-dd>.csv"`.

- [ ] **Step 1: Write the failing parser tests**
  - Defaults are `{sort: defaultSort, dir: defaultDir, page: 1, size: 25}`.
  - These are each a 400: `sort=bogus`, `dir=up`, `size=30`, `page=0`, `page=abc`, an unknown key `foo=1`, `ids` with 101 entries or a non-uuid.
  - `role=admin,editor` → `filters.role = ['admin','editor']`.
  - `q` of 120 characters → 400.
- [ ] **Step 2: Write the failing CSV tests**
  - `csvCell`:
    - `'a;b'` → `"a;b"` (quoted), `'say "hi"'` → `"say ""hi"""`;
    - `'=SUM(A1)'` → `'=SUM(A1)` and `'@cmd'` → `'@cmd` (prefixed, and quoted if needed);
    - the number `-5` → `-5` (numbers are not guarded);
    - `new Date('2026-12-16T14:30:00Z')` → `16/12/2026 15:30`;
    - `null` → empty; `true` → `Oui`, `false` → `Non`.
  - `runAdminExport`:
    - the output starts with `﻿`, then the header joined by `;`, then CRLF;
    - it loops `fetchChunk(0,1000)`, `(1000,1000)`… and stops on a short chunk;
    - with the cap mocked to 3 and 5 rows available, it writes 3 rows plus « Export limité à 100 000 lignes. »;
    - `total = 0` writes the header only and logs `rows: 0`;
    - `recordOrFail` is called before `res.write`; when it rejects, nothing is written and the error propagates;
    - the 11th call in the window throws `HttpException` 429 « Trop d’exports. Réessayez dans quelques minutes. » (Redis `incrOrThrow` + `expire(600)` on the first hit, key `rl:admin-export:<actorId>`).
- [ ] **Step 3: Run them to see them fail.**
  Run: `cd apps/api && npx jest src/admin-list`.
- [ ] **Step 4: Implement the shared types, the parser and the CSV module.**
  Dates use `Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' })`, normalized to `dd/mm/yyyy HH:mm`.
- [ ] **Step 5: Build shared and run the specs.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(AD-1): admin list contract and logged CSV export`.

### Task 5: The web `AdminTable`

**Files:**
- Create: `apps/web/components/admin/table/AdminTable.tsx`, `apps/web/components/admin/table/useAdminListState.ts`, `apps/web/components/admin/table/admin-table.css`
- Modify: `apps/web/lib/api.ts` (add `adminList`, `adminExportUrl`)
- Test: `apps/web/__tests__/AdminTable.test.tsx`

**Interfaces:**
- Consumes: `AdminListResponse`, `AdminBulkResult`, `ADMIN_LIST_SIZES` (Task 4); `API_ORIGIN` from `lib/api-origin.ts`.
- Produces:
  - `interface AdminListParams { q?: string; sort?: string; dir?: SortDir; page: number; size: AdminListSize; filters: Record<string, string[]> }`
  - `adminList<T>(path: string, p: AdminListParams): Promise<AdminListResponse<T>>`
  - `adminExportUrl(path: string, p: AdminListParams, ids?: string[]): string`: `${API_ORIGIN}${path}/export?…`
  - `interface AdminColumn<T> { key: string; label: string; sortable?: boolean; render: (row: T) => ReactNode }`
  - `type AdminFilter = { key: string; label: string; kind: 'select' | 'multi' | 'yesno' | 'daterange'; options?: { value: string; label: string }[] }`. A date range writes `<key>From` / `<key>To` as `yyyy-mm-dd`.
  - `interface AdminBulkAction<T> { label: string; intent: 'secondary' | 'danger' | 'success' | 'primary'; onRun: (rows: T[], done: () => void) => void }`. The page opens its own dialog; `done()` clears the selection and refetches.
  - `default function AdminTable<T extends { id: string }>(props: { path: string; title: string; countLabel: (n: number) => string; columns: AdminColumn<T>[]; filters?: AdminFilter[]; searchPlaceholder?: string; rowActions?: (row: T, close: () => void) => ReactNode; bulkActions?: AdminBulkAction<T>[]; rowHref?: (row: T) => string; empty: string; canExport?: boolean; refreshKey?: number })`

- [ ] **Step 1: Write the failing tests** (`next/navigation` mocked with an in-memory `URLSearchParams`; `adminList` mocked)
  - `?sort=email&dir=desc&page=2&size=50&role=admin,editor` → `adminList` gets `{sort:'email', dir:'desc', page:2, size:50, filters:{role:['admin','editor']}}`.
  - Clicking a sortable header sets `sort=<key>&dir=asc`, a second click sets `desc`. The header carries `aria-sort="ascending"` / `"descending"`.
  - Changing a filter writes it to the URL and resets `page` to 1.
  - Typing in search calls `adminList` once after 300 ms (fake timers).
  - The header checkbox selects every row on the page. The bulk bar shows « 2 sélectionnés », the bulk actions and « Exporter la sélection ». The export link `href` carries `ids=` with both ids.
  - « Exporter » `href` equals `adminExportUrl(path, params)` with the current filters.
  - The total renders through `countLabel`.
  - The page size select offers exactly 25, 50, 100.
  - (Review Focus 1) When `adminList` rejects with a 400, the table shows « Ces filtres ne sont pas valides. » and a « Réinitialiser les filtres » button that clears the query.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
  - Use `useSearchParams` + `router.replace` (no scroll).
  - Filters are built from `OnBrandSelect`, `OnBrandMultiSelect`, a yes/no `OnBrandSelect` and two date inputs.
  - Row actions go in `OverflowMenu`.
  - Under 768 px each row renders as a stacked card (label: value) via CSS.
  - Loading uses `useFetchState`.
  - Selection is cleared when the query changes.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `feat(AD-1): shared admin management table`.

### Task 6: Users table (sorting, filters, counts, export)

**Files:**
- Modify: `apps/api/src/accounts/accounts.service.ts:155` (`listUsers`), `apps/api/src/accounts/accounts.controller.ts:86-115` (list + new `GET export`, declared before `:id` routes), `apps/api/src/accounts/dto/list-users-query.dto.ts` (replaced by `parseAdminListQuery`)
- Modify: `packages/shared/src/admin.ts` (`AdminUserRow`, `AdminUsersResponse = AdminListResponse<AdminUserRow>`; retire `ADMIN_USERS_PAGE_SIZE`)
- Modify: `apps/api/prisma/schema.prisma` (`Account`: `@@index([createdAt])`, `@@index([role])`) + migration `apps/api/prisma/migrations/20261222000000_admin_list_indexes/migration.sql`
- Modify: `apps/web/components/admin/UsersAdmin.tsx` (rebuilt on `AdminTable`)
- Test: `apps/api/src/accounts/accounts.service.spec.ts`, `apps/api/src/accounts/admin-users-counts.integration.spec.ts` (new), `apps/web/__tests__/UsersAdmin.test.tsx`

**Interfaces:**
- Consumes: Task 4, Task 5.
- Produces:
  - `type UserSort = 'name' | 'email' | 'role' | 'createdAt'` (default `createdAt desc`).
  - `type UserFilter = 'role' | 'status' | 'emailVerified' | 'publisherVerified' | 'createdFrom' | 'createdTo'`.
  - `interface AdminUserRow { id; displayName; email; role; slug; avatarUrl: string | null; createdAt; status: AdminUserStatus; emailVerified: boolean; publisherVerified: boolean; worksPublished: number; reportsOpen: number; sanctionTypes: ('warning' | 'suspension' | 'ban')[]; banReason; bannedAt; suspendedUntil }`.
  - `AccountsService.countsFor(ids: string[]): Promise<Map<string, { worksPublished: number; reportsOpen: number }>>`.
  - `receivedReportsWhere(prisma: PrismaService, accountId: string): Promise<Prisma.ReportWhereInput>` (in `apps/api/src/reports/received-reports.ts`): the target pairs of the spec definition (profile, authored comments, reviews and messages, actively credited works and illustrations), without a status condition. Task 9 uses it for the `target` filter; `countsFor` must agree with it (one integration test checks both on the same seed).

- [ ] **Step 1: Write the failing unit tests**
  - The sorts map to `orderBy`: `name` → `displayName`, plus `{id:'asc'}`.
  - `role=admin,editor` → `role: { in: [...] }`; `status=banned` → the existing `statusWhere`.
  - `emailVerified=yes` → `emailVerifiedAt: { not: null }`; `publisherVerified=no` → `verified: false`.
  - `createdFrom`/`createdTo` bound `createdAt` (a `to` date is inclusive through 23:59:59 Paris).
  - `size: 50` → `take: 50`.
  - The response is `{items,total,page,size}`.
  - Unknown values (`role=king`) → 400.
- [ ] **Step 2: Write the failing integration test (`dbUnreachable` gate)**
  - Seed two accounts. Account A holds an active credit on one published work and on one unpublished work, and has one open report on its profile, one on a comment it wrote, and one dismissed report.
  - Expect `countsFor([A])` → `{ worksPublished: 1, reportsOpen: 2 }`.
  - Retired credits do not count.
- [ ] **Step 3: Run them to see them fail.**
- [ ] **Step 4: Implement `listUsers`, `countsFor` and the indexes migration.**
  - `countsFor` uses one `groupBy`/raw query per count over the page's ids only.
  - « Signalements reçus » follows the spec's §2 definition: open reports on the person's profile, on comments, reviews or messages they wrote, and on works or illustrations with an active credit.
- [ ] **Step 5: Add `GET admin/users/export`** through `runAdminExport` with header `Nom;E-mail;Rôle;Statut;E-mail vérifié;Éditeur vérifié;Inscription;Œuvres publiées;Signalements reçus;Profil` (Profil = `/<slug>`). Test: the controller spec asserts the header and one row.
- [ ] **Step 6: Rebuild `UsersAdmin` on `AdminTable`.**
  - Columns and filters as in the spec's §2.
  - `rowHref` → `/admin/utilisateurs/<id>`.
  - Row actions: Voir la fiche, Voir le profil public, Changer le rôle (the existing confirmed role flow moves into a dialog), Journal (`/admin/journal/<id>`), Messages (`/admin/messages/personne/<id>`), Finances (`/admin/finances/utilisateurs/<id>`). The sanction actions arrive in Task 7.
  - Update `UsersAdmin.test.tsx`.
- [ ] **Step 7: Apply the migration to the dev DB** (`cd apps/api && set -a && source ../../.env && set +a && npx prisma migrate deploy`) and run the specs and the web test. Expected: PASS.
- [ ] **Step 8: Commit** `feat(AD-1): users table with sorting, filters, counts and export`.

### Task 7: User bulk actions and sanction lifting

**Files:**
- Create: `apps/api/src/accounts/admin-users-bulk.service.ts`, `apps/api/src/accounts/dto/bulk-users.dto.ts`
- Modify: `apps/api/src/accounts/accounts.controller.ts` (`POST admin/users/bulk`, admin only), `apps/api/src/accounts/sanctions.service.ts:127` (`lift`: close a pending appeal)
- Create: `apps/web/components/admin/users/RoleDialog.tsx`, `SanctionDialog.tsx`, `LiftDialog.tsx`
- Modify: `apps/web/components/admin/UsersAdmin.tsx`, `apps/web/lib/api.ts` (`bulkUsers`)
- Test: `apps/api/src/accounts/admin-users-bulk.service.spec.ts`, `apps/api/src/accounts/sanctions.service.spec.ts`, `apps/web/__tests__/UsersBulk.test.tsx`

**Interfaces:**
- Consumes: `SanctionsService.issue(actorId, userId, { level, reason, durationHours? })`, `SanctionsService.lift(actorId, sanctionId, reason)`, the existing role-change service method, `AdminUserRow.sanctionTypes` (Task 6).
- Produces:
  - `BulkUsersDto { ids: string[] /* 1..100 uuids */; action: 'role' | 'warn' | 'suspend' | 'ban' | 'lift'; role?: 'utilisateur' | 'editor' | 'maintainer'; reason?: string /* required unless action=role, 3..500 */; durationHours?: number /* required for suspend */; liftType?: 'warning' | 'suspension' | 'ban' /* required for lift */ }`
  - `AdminUsersBulkService.run(actorId: string, dto: BulkUsersDto): Promise<AdminBulkResult>`
  - `POST admin/users/:id/verification-email` (admin only): resends the verification e-mail through the existing e-mail verification service. Answers 409 « Cette adresse est déjà vérifiée. » when already verified. Used by the row action « Renvoyer l’e-mail de vérification ».
  - `bulkUsers(dto): Promise<AdminBulkResult>`
  - `RoleDialog`, `SanctionDialog`, `LiftDialog` props: `{ users: AdminUserRow[]; onClose: () => void; onDone: (r: AdminBulkResult) => void }`

- [ ] **Step 1: Write the failing service tests**
  - The DTO rejects 101 ids, `role: 'admin'`, a missing reason for `ban`, a missing `liftType` for `lift`.
  - The actor's own id and admin accounts land in `failed` with « Votre propre compte » / « Compte administrateur »; the others are processed.
  - `ban` on 3 ids calls `sanctions.issue` 3 times with the same reason.
  - `lift` with `liftType: 'suspension'` lifts only active suspensions. A person with none lands in `failed` with « Aucune suspension active ».
  - (Review Focus 3) An id that no longer exists, or whose `issue` throws a `ConflictException`, lands in `failed` with that error's message, and the others are still processed.
  - `SanctionsService.lift` sets the sanction's `pending` appeal to `closed` (single lift too).
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
  - Process ids one by one through the existing services, which write the trigger-mirrored log entries themselves.
  - Do not write to the action log again.
- [ ] **Step 4: Write the failing web tests**
  - With 2 rows selected:
    - « Bannir » opens `SanctionDialog` with a required reason;
    - submitting calls `bulkUsers({ids, action:'ban', reason})`;
    - a result with one failure shows « 1 compte traité, 1 non traité » and lists the reason.
  - `LiftDialog` shows « 2 personnes ont une suspension active » from `sanctionTypes` and asks for a type and a reason. For a ban it warns « Lever un bannissement rétablit les contenus masqués et débloque l’adresse e-mail. ».
  - The per-row « Lever la sanction » lists that person's active sanctions (existing `GET admin/users/:id/sanctions`) and lifts the one picked (`POST admin/sanctions/:id/lift`).
  - Bulk « Changer le rôle » offers no « Administrateur » option.
  - The row action « Renvoyer l’e-mail de vérification » calls the endpoint and shows « E-mail de vérification envoyé. »; it is hidden for verified accounts. API test: a 409 for an already verified account, and one e-mail requested otherwise.
- [ ] **Step 5: Implement the dialogs and wire the bulk and row actions in `UsersAdmin`.**
  Bulk actions: Changer le rôle, Avertir, Suspendre (duration in days), Bannir (`danger`), Lever les sanctions, Exporter la sélection (the table's own).
- [ ] **Step 6: Run the API specs and the web test.** Expected: PASS.
- [ ] **Step 7: Commit** `feat(AD-6): bulk role and sanction actions on users`.

### Task 8: User page

**Files:**
- Modify: `apps/api/src/accounts/accounts.controller.ts` (`GET admin/users/:id`), `apps/api/src/accounts/accounts.service.ts` (`userDetail`)
- Modify: `packages/shared/src/admin.ts` (`AdminUserDetail`)
- Create: `apps/web/app/admin/utilisateurs/[id]/page.tsx` (`<StaffGate role="admin">`), `apps/web/components/admin/UserDetailAdmin.tsx`
- Test: `apps/api/src/accounts/accounts.service.spec.ts`, `apps/web/__tests__/UserDetailAdmin.test.tsx`

**Interfaces:**
- Consumes: dialogs from Task 7; `countsFor` from Task 6; existing `getAdminUserSanctions`, per-person action log, `FinanceUserSummary` clients.
- Produces: `interface AdminUserDetail extends AdminUserRow { emailVerifiedAt: string | null; activeSanctions: { id: string; type: 'warning' | 'suspension' | 'ban'; reason: string; endsAt: string | null }[]; counts: { worksPublished: number; projects: number; followers: number; reportsFiled: number; reportsReceived: number; sanctions: number }; works: { id: string; title: string; slug: string; publishedAt: string | null }[]; projects: { id: string; title: string; slug: string | null }[] }`. `works` and `projects` hold at most 50 each, newest first.

- [ ] **Step 1: Write the failing tests**
  - API: `userDetail(id)` returns the counts and lists for a seeded account (mocked Prisma), and 404 « Compte introuvable. » for an unknown or deleted id.
  - Web:
    - the header shows the name, e-mail, role and status badges, and the action buttons (Changer le rôle, Avertir, Suspendre, Bannir, Lever la sanction);
    - the tabs are Aperçu, Sanctions, Œuvres et projets, Signalements, Finances, Journal, Messages;
    - Signalements links to `/admin/signalements?target=<id>` and `?reporter=<id>` (filters added in Task 9);
    - Journal shows the per-person log;
    - Messages links to `/admin/messages/personne/<id>`;
    - Finances shows the summary and links to `/admin/finances/utilisateurs/<id>`.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.** Tabs use `role="tablist"` with arrow-key focus. The page has no background of its own.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `feat(AD-1): a page per user in the back office`.

### Task 9: Reports and Contents tables, with bulk actions

**Files:**
- Modify: `apps/api/src/reports/reports-admin.controller.ts`, `apps/api/src/reports/reports-admin.service.ts:86` (`list`), plus `POST admin/reports/bulk`
- Modify: `apps/api/src/moderation/content-moderation.controller.ts`, `apps/api/src/moderation/content-moderation.service.ts:110` (`list`), plus `POST admin/content/bulk`
- Modify: `packages/shared/src/reports.ts`, `packages/shared/src/moderation.ts` (response = `AdminListResponse<…>`)
- Modify: `apps/web/components/admin/ReportsAdmin.tsx`, `apps/web/components/admin/ContentAdmin.tsx`
- Test: the matching `*.service.spec.ts`, `__tests__/ReportsAdmin.test.tsx`, `__tests__/ContentAdmin.test.tsx`

**Interfaces:**
- Consumes: Tasks 4–5.
- Produces:
  - Reports: sorts `createdAt` (default desc), `status`, `targetType`; filters `status` (`a_traiter`, `en_cours`, `resolu`), `targetType`, `reason`, `reporter` (account id), `target` (account id: reports received, same definition as Task 6). `POST admin/reports/bulk { ids, action, note }`. `action` takes the values of the existing `ReportActionDto` that need no per-report choice: dismiss and resolve. Each id runs through the existing `act` path.
  - The `target` filter uses `receivedReportsWhere` (Task 6).
  - Contents: sorts `publishedAt` (default desc), `title`; filters `type` (`work`, `illustration`), `visibility` (`visible`, `signale`, `masque`). `POST admin/content/bulk { ids: {type,id}[], status: 'hidden' | 'visible', reason }` through the existing `setStatus`.
  - Both have `GET …/export`, with header labels taken from today's columns.
  - Bulk results use `AdminBulkResult`.

- [ ] **Step 1: Write the failing tests** for each list: sort mapping, each filter, 400 on unknown values, the bulk path (3 ids → 3 `act`/`setStatus` calls, one failure collected), the export header.
  - The `target` filter matches Task 6's definition (reuse its query helper).
  - The content list keeps today's reported-state flag.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement the API, then rebuild both screens on `AdminTable`.**
  - Keep every existing row action.
  - The reports bulk bar offers « Classer sans suite » and « Marquer comme traité » with a required note.
  - The contents bulk bar offers « Masquer » (`danger`) and « Rétablir » (`success`) with a required reason.
  - Read `reporter`/`target` from the URL so the user page's links land filtered.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `feat(AD-2): reports and contents tables with bulk decisions and export`.

### Tasks 10 to 13: the common recipe

Each of these tasks converts lists to the contract (sorts, filters, `size`, totals, export) and rebuilds their screens on `AdminTable`. Every existing row action and gate stays. Sorts and filters come from what each screen shows and filters today, plus `createdAt`. The shared response type becomes `AdminListResponse<…>`.

Steps, per task:
- [ ] **Step 1: Write the failing tests** for each list: sorts, filters, 400 on unknown keys, totals, export header, and bulk where listed (in the module's `*.spec.ts` and the matching `apps/web/__tests__/*.test.tsx`).
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement one list at a time.**
- [ ] **Step 4: Run every touched spec and web test.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(AD-x): <lists> tables with sorting, filters and export`.

### Task 10: Support, editor accounts and sanction appeals tables

**Files:**
- `apps/api/src/support/support-admin.*` and `apps/web/components/admin/SupportAdmin.tsx`
- `apps/api/src/editeur/editor-accounts-admin.*` and `apps/web/components/admin/EditorAccountsAdmin.tsx`
- `apps/api/src/accounts/sanctions.service.ts:209` (`listAppeals`) and `apps/web/components/admin/AppealsAdmin.tsx`

**Interfaces:** consumes Tasks 4–5. Follow the recipe above.

- **Support:** bulk « M’assigner » and « Clore » through the existing PATCH path.
- **Editor accounts:** bulk « Vérifier » (`success`) and « Refuser » (`danger`, note required) through the existing `decide`.
- **Sanction appeals:** export only. Keep the maintainer visibility rules and the pending-first default order.

### Task 11: Contests and articles tables

**Files:**
- `apps/api/src/editeur/contest-judging.service.ts:61` (`adminList`), `apps/api/src/editeur/admin-contests.controller.ts`, and the admin contests screen under `apps/web/app/admin/concours`
- `apps/api/src/news/articles-admin.service.ts:100`, `apps/api/src/news/articles-admin.controller.ts`, `apps/web/components/admin/ArticlesAdmin.tsx`

**Interfaces:** consumes Tasks 4–5. Follow the recipe above.

- Both move from cursor to page numbers.
- **Contests:** export only.
- **Articles:** publishers (`mode='editor'`) get sorting and filters on their own articles but no export; staff get export.

### Task 12: Activity log and message oversight tables

**Files:**
- `apps/api/src/action-log/action-log.service.ts` (`page`) and the person view of `apps/web/components/admin/ActionLogAdmin.tsx`
- `apps/api/src/messaging/oversight.service.ts:65` and `apps/web/components/admin/MessageOversight.tsx`

**Interfaces:** consumes Tasks 4–5. Follow the recipe above.

- **Per-person activity log:** sort by date; filters `action`, `from`, `to`; export.
  - The ip/userAgent redaction for maintainers also applies to the export.
  - Test: a maintainer's export has empty ip/userAgent values.
- **Message oversight:** the conversations list only.
  - Export goes through the existing fail-closed `logged()` path as well as `admin_export`.
  - Message contents are never exported.
  - Test: the export does not call the thread reader.

### Task 13: Finance tables

**Files:**
- `apps/api/src/payments/admin-finance.service.ts` and `admin-finance.controller.ts`: transactions, refund-requests, disputes, adjustments, payout freezes
- `apps/web/components/admin/finance/*View.tsx`

**Interfaces:** consumes Tasks 4–5. Follow the recipe above.

- Export only, never bulk.
- Keep `visited()` on lists and exports.
- Transactions sort by date, amount, type and status inside its UNION query, keeping the 90-day default window. Test: an unknown sort is a 400, and the window still applies without `from`.

### Task 14: Rich text on the server

**Files:**
- Create: `packages/shared/src/richtext.ts` (export from the shared index)
- Create: `apps/api/src/richtext/richtext.ts`
- Modify: `apps/api/src/news/news.service.ts` (drop `renderArticleBody`/`Marked` for reads; `get()` returns the stored sanitized body as `bodyHtml`), `apps/api/src/news/articles-admin.service.ts` (create/update/preview sanitize, length check, excerpt and readMinutes from text), `apps/api/src/news/dto/article.dto.ts` (`@MaxLength(ARTICLE_BODY_HTML_MAX)`)
- Modify: `apps/api/src/editeur/dto/contest-organizer.dto.ts:22-25` (HTML caps), `apps/api/src/editeur/contest-organizer.service.ts` and the admin contest create/update path (sanitize + text-length check)
- Modify: `packages/shared/src/media.ts` (`'article_document'` in `MEDIA_KINDS` and `DOCUMENT_MEDIA_KINDS`), `apps/api/prisma/schema.prisma` enum `MediaKind` + migration `20261222010000_article_document_kind/migration.sql` (`ALTER TYPE "MediaKind" ADD VALUE 'article_document';`), the web `UploadControl` document-kind set
- Create: `apps/api/prisma/convert-richtext.js` (one-off, idempotent)
- Modify: `apps/api/prisma/seed.js` (article bodies `:314-352` and contest texts `:299`, `~:1950` rewritten as HTML)
- Test: `apps/api/src/richtext/richtext.spec.ts`, `apps/api/src/news/news.service.spec.ts`, `articles-admin.service.spec.ts`, `contest-organizer.service.spec.ts`, `media.service.spec.ts`

**Interfaces:**
- Produces in shared:
  - `VIDEO_PROVIDERS = ['youtube', 'vimeo', 'dailymotion'] as const`; `type VideoProvider`.
  - `parseVideoUrl(url: string): { provider: VideoProvider; id: string } | null`.
  - `VIDEO_ID_PATTERNS: Record<VideoProvider, RegExp>`: youtube `/^[A-Za-z0-9_-]{11}$/`, vimeo `/^\d{6,12}$/`, dailymotion `/^[A-Za-z0-9]{5,12}$/`.
  - `videoEmbedUrl(p: VideoProvider, id: string): string` (the three players from Global Constraints).
  - `ARTICLE_BODY_HTML_MAX = 200_000`, `CONTEST_DESCRIPTION_MAX = 4_000`, `CONTEST_DESCRIPTION_HTML_MAX = 16_000`, `CONTEST_RULES_MAX = 8_000`, `CONTEST_RULES_HTML_MAX = 32_000`.
  - `RICH_ALIGN_CLASSES = ['ep-align-left', 'ep-align-center', 'ep-align-right', 'ep-align-justify']`.
- Produces in the API:
  - `sanitizeRichText(html: string, opts: { mediaBase: string }): string`
  - `richTextLength(html: string): number`
  - `richTextExcerpt(html: string, max = 200): string`
  - `richTextReadMinutes(html: string): number` (200 words per minute, min 1)
  - `mediaBase` is the public media URL prefix the media service already uses for CDN URLs.

**Allowlist:**
- Tags: `p br h2 h3 ul ol li blockquote strong em u s a img figure figcaption hr code pre div`.
- `class` only on `p`/`h2`/`h3`, only values from `RICH_ALIGN_CLASSES`.
- `a`: `href title rel data-attachment data-name data-size`. `rel` is forced to `noopener noreferrer`. An `a[data-attachment]` whose `href` does not start with `mediaBase` loses `data-attachment`, `data-name` and `data-size`.
- `img`: `src alt`, and `src` must start with `mediaBase` or the `img` is dropped.
- `div`: only `data-video-provider` + `data-video-id`. A provider outside the list, or an id failing its pattern, drops the `div`. Its content is always emptied.
- Everything else is stripped: `style`, `on*`, `script`, `iframe`, `font`, `span`.

- [ ] **Step 1: Write the failing `parseVideoUrl` tests** (in `richtext.spec.ts`)
  - `https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL1` → youtube `dQw4w9WgXcQ`.
  - `https://youtu.be/dQw4w9WgXcQ?si=abc`, `https://m.youtube.com/watch?v=dQw4w9WgXcQ`, `youtube.com/shorts/dQw4w9WgXcQ` → the same id.
  - `https://vimeo.com/123456789` → vimeo.
  - `https://www.dailymotion.com/video/x8abc12` and `https://dai.ly/x8abc12` → dailymotion.
  - `https://example.com/v/1`, `javascript:alert(1)`, and a youtube URL with a 10-character id → `null`.
- [ ] **Step 2: Write the failing sanitizer tests**
  - The allowed blocks are kept.
  - `<p style="color:red" onclick="x">a</p>` → `<p>a</p>`; `<script>` and `<iframe src=…>` are removed.
  - `class="ep-align-center"` is kept on `p`; `class="evil"` is dropped.
  - The good video `div` is kept empty; a bad id or a provider `twitch` removes it.
  - A non-CDN attachment loses its data attributes; a non-CDN `img` is removed.
  - (Review Focus 4) A Word HTML sample (`<p class="MsoNormal" style="…"><span style="font-family:Calibri">Bonjour</span><o:p></o:p></p>`) → `<p>Bonjour</p>`.
  - `richTextLength('<p>ab</p><p>c</p>')` → 3.
  - The excerpt cuts at a word boundary with « … ».
- [ ] **Step 3: Write the failing service tests**
  - An article body with 50 001 visible characters → 400 « Le texte dépasse 50 000 caractères. ».
  - The stored body is the sanitized HTML; `readMinutes` comes from the text.
  - The preview returns the sanitized HTML.
  - A contest description over 4 000 visible characters → 400 « La description dépasse 4 000 caractères. »; rules over 8 000 → « Le règlement dépasse 8 000 caractères. ».
  - The media service accepts `article_document` with `application/pdf` and `text/plain` only, public visibility.
- [ ] **Step 4: Run them to see them fail.**
- [ ] **Step 5: Implement.**
  - The conversion script:
    - Articles whose body does not start with `<` → sanitize(Marked(body)).
    - Contest description/rules not starting with `<` → HTML-escape, then blank-line-separated paragraphs as `<p>` and single newlines as `<br>`.
    - It logs counts.
  - The seed is rewritten in HTML so a fresh seed needs no conversion.
- [ ] **Step 6: Build shared, apply the migration, run the conversion against the dev DB, reseed** (`node prisma/seed.js`), **and run every listed spec.** Expected: PASS.
- [ ] **Step 7: Commit** `feat(AD-8): rich text stored as sanitized HTML, with attachments and video blocks`.

### Task 15: The web `RichTextEditor`

**Files:**
- Create: `apps/web/components/editor/richtext/rich-blocks.ts` (TipTap nodes `Figure` {src, alt, caption}, `Attachment` {href, name, size}, `Video` {provider, id}, plus an `AlignClass` extension writing `class="ep-align-*"` on paragraph and heading; no new npm package)
- Create: `apps/web/components/richtext/RichTextEditor.tsx`, `apps/web/components/richtext/RichTextToolbar.tsx`, `apps/web/components/richtext/richtext.css`
- Modify: `apps/web/components/icons.tsx` (add `BoldIcon`, `ItalicIcon`, `UnderlineIcon`, `HeadingIcon`, `AlignCenterIcon`, `AlignRightIcon`, `AlignJustifyIcon`, `PaperclipIcon`, `VideoIcon`, chunky ink strokes like the others)
- Test: `apps/web/__tests__/RichTextEditor.test.tsx`

**Interfaces:**
- Consumes: `parseVideoUrl`, `RICH_ALIGN_CLASSES` (Task 14); `UploadControl` (`kind`, `documentKind`, `onUploaded(media, filename?)`); TipTap `StarterKit` (includes Link, Underline, Strike, lists, blockquote, hr, history).
- Produces: `default function RichTextEditor(props: { label: string; value: string; onChange: (html: string) => void; maxTextLength: number; imageKind: 'article' | 'contest'; documentKind: 'article_document'; id?: string })`.

**Toolbar** (in this order; French `aria-label` and tooltip on every button; `aria-pressed` on toggles):
- Annuler, Rétablir
- Style (`OnBrandSelect`: Paragraphe, Titre 2, Titre 3)
- Gras, Italique, Souligné, Barré
- Aligner à gauche, Centrer, Aligner à droite, Justifier
- Liste à puces, Liste numérotée
- Citation, Séparateur
- Lien (a small dialog with a URL field, never `window.prompt`)
- Image (dialog: upload + required « Texte alternatif » + optional « Légende »)
- Fichier (dialog: upload PDF or text through `documentKind`)
- Vidéo (dialog: « Lien de la vidéo »)
- Effacer la mise en forme

Under the editor, a counter reads « 1 234 / 50 000 caractères » and turns `--danger` past the limit.

- [ ] **Step 1: Write the failing tests**
  - Every toolbar button exists with its French label.
  - Clicking « Gras » on a selection emits `<strong>`, and the button gets `aria-pressed="true"`.
  - « Centrer » emits `class="ep-align-center"`.
  - The video dialog:
    - with `https://vimeo.com/123456789` inserts `<div data-video-provider="vimeo" data-video-id="123456789"></div>`;
    - with `https://example.com` shows « Ce lien n’est pas une vidéo YouTube, Vimeo ou Dailymotion. » and inserts nothing.
  - An uploaded PDF inserts `<a data-attachment="" data-name="reglement.pdf" data-size="12345" href="<url>">reglement.pdf</a>`.
  - The image dialog refuses to insert without alt text.
  - (Review Focus 4) Pasting `<span style="font-size:40px">x</span>` yields `<p>x</p>`.
  - The counter shows the visible text length.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
  - The toolbar sticks to the top of the editor (`position: sticky` inside the editor card) and wraps on narrow screens.
  - Tap targets are 44 px.
  - Dialogs reuse the `appels/modalShell` styles.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `feat(AD-8): rich text editor with toolbar, images, files and videos`.

### Task 16: Use the editor and render rich text to readers

**Files:**
- Modify: `apps/web/components/admin/ArticleEditor.tsx` (remove `TOOLS`, `insert`, the textarea and the inline-image `<details>`; use `RichTextEditor` with `maxTextLength={ARTICLE_BODY_MAX}`, `imageKind="article"`, `documentKind="article_document"`; keep the debounced server preview)
- Modify: `apps/web/components/espace-editeur/ContestFormModal.tsx:220-221` (description and rules editors, `imageKind="contest"`)
- Create: `apps/web/components/richtext/RichTextView.tsx` (renders sanitized HTML in `.ep-news-body` and swaps each video `div` for a `VideoFacade`)
- Modify: `apps/web/components/news/ArticleClient.tsx:101`, `apps/web/components/concours/ContestClient.tsx:322-327`, `apps/web/components/espace-editeur/ContestDetailClient.tsx` (wherever description or rules show), `apps/web/components/news/news.css` (attachment block, video placeholder, alignment classes)
- Modify: `apps/web/e2e/ad8-article-management.spec.ts`
- Test: `apps/web/__tests__/RichTextView.test.tsx`, `__tests__/ArticlesAdmin.test.tsx`, `__tests__/NewsPages.test.tsx`, `__tests__/Contests.test.tsx`, `__tests__/EspaceEditeurClient.test.tsx`

**Interfaces:**
- Consumes: `RichTextEditor` (Task 15), `videoEmbedUrl` (Task 14).
- Produces: `default function RichTextView({ html }: { html: string })`.

- [ ] **Step 1: Write the failing tests**
  - `RichTextView` with a youtube block:
    - renders a button « Lire la vidéo sur YouTube » and no `iframe` (nothing provider-hosted in the DOM);
    - after the click, an `iframe` with `src="https://www.youtube-nocookie.com/embed/<id>"`, `title="Vidéo YouTube"` and `allowfullscreen`.
  - A vimeo block gets `?dnt=1`.
  - An attachment renders with the file name, size and « Télécharger ».
  - The article page and the contest page render description and rules through `RichTextView`, so headings and lists show and no raw tags appear.
  - The article editor's save sends the editor's HTML.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Update `ad8-article-management.spec.ts`** to write through the toolbar (bold + a video link) and check the published page shows the placeholder.
  Run: `cd apps/web && npx playwright test e2e/ad8-article-management.spec.ts`.
- [ ] **Step 5: Run the web tests.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(AD-8): articles and contests written and read as rich text`.

### Task 17: Admin home

**Files:**
- Create: `apps/api/src/admin-list/admin-overview.controller.ts`, `apps/api/src/admin-list/admin-overview.service.ts` (registered in an `AdminListModule`, or the module that hosts the counts it reads)
- Modify: `packages/shared/src/admin-list.ts` (`AdminOverview`)
- Modify: `apps/web/app/admin/page.tsx` (no redirect)
- Create: `apps/web/components/admin/AdminHome.tsx`
- Test: `apps/api/src/admin-list/admin-overview.service.spec.ts`, `apps/web/__tests__/AdminHome.test.tsx`

**Interfaces:**
- Produces: `GET admin/overview` (`@Roles('admin','maintainer')`) → `interface AdminOverview { reportsToHandle: number; ticketsOpen: number; appealsPending: number; contestsPending: number; articlesPending: number; editorsPending: number | null; failedJobs: number | null; refundRequests: number | null; disputes: number | null }`. The `null` fields are admin-only.

**Counts:**

| Field | Source |
|---|---|
| `reportsToHandle` | the existing `a_traiter` report count |
| `ticketsOpen` | support tickets `new` + `open` |
| `appealsPending` | the maintainer visibility rules for a maintainer |
| `contestsPending` | existing `adminCounts` |
| `articlesPending` | status `pending_review` |
| `editorsPending` | existing count |
| `failedJobs` | the queue health service's failed total |
| `refundRequests`, `disputes` | existing finance counts |

- [ ] **Step 1: Write the failing tests**
  - API: the counts for an admin; for a maintainer, the admin-only fields are `null` and `appealsPending` follows their rules.
  - Web:
    - an admin sees one card per non-null count, linking to its section (`/admin/signalements`, `/admin/assistance`, `/admin/appels`, `/admin/concours`, `/admin/articles`, `/admin/comptes-editeurs`, `/admin/queues`, `/admin/finances/remboursements`, `/admin/finances/litiges`);
    - a maintainer sees only theirs;
    - `/admin` no longer redirects.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `feat(AD-1): admin home with the queues waiting for staff`.

### Task 18: Click-through sweep for broken links

**Files:**
- Create: `apps/web/e2e/panel-links.spec.ts`
- Modify: whatever components it finds broken

**Interfaces:** none.

- [ ] **Step 1: Write the spec.** Signed in as the seed admin, maintainer and verified publisher, the spec:
  - visits every page under `/admin`, `/espace-redaction` and `/espace-editeur`;
  - opens each `OverflowMenu`, tab and row-action menu it finds;
  - collects every same-origin link (skipping `/deconnexion`, `/desabonnement`, `token=`, `/export`);
  - visits each one;
  - fails, listing source → target, for any page whose `h1` matches `/introuvable/i` or whose status is 404.
  Seed accounts and their password come from `apps/api/prisma/seed.js`.
- [ ] **Step 2: Run it** (`cd apps/web && npx playwright test e2e/panel-links.spec.ts`) **and record every broken link** in the task report.
- [ ] **Step 3: Fix each one** at its source, by the spec's rule: a link to something not public renders as plain text or points to the staff view of that target. Add a unit test per fixed component asserting the new `href` or plain text.
- [ ] **Step 4: Re-run the spec until it passes**, then run the touched unit tests.
- [ ] **Step 5: Commit** `fix(AD-1): no panel link lands on a missing page`.
