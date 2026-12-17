# Back office, rich editors and panel fixes: design (2026-12-16)

## Why

The owner tested the admin, editorial (« espace rédaction ») and publisher (« espace éditeur ») panels on
2026-12-16. Their verdict:

- The admin panel does not feel like a management tool. It should manage **large volumes of information,
  above all user-related**, and the **sorting, filters and actions are missing**. It also needs **exports**.
- The article (« Actualités ») and contest editors are plain text boxes. They must be **complete editors with a
  toolbar like a word processor**, able to include **files and videos**.
- Three defects: the contest creation form has large gaps between its inputs; a publisher account is offered
  « Publier un appel » (a call for projects) though publishers must not start one; some links in the panels
  land on a 404.

Today the admin panel has 13 sections built one story at a time (`apps/web/components/admin/sections.ts`).
Each is a simple list: the users list can only switch a role or lift a ban, search + role/status filter, fixed
newest-first order, page numbers. Other lists mix cursor and page pagination. `/admin` redirects to the first
section; there is no home and no per-user page. No list can be sorted or exported.

## Goals

1. One shared management table for every admin list: column sorting, filters, search, page size, total
   count, row actions, bulk actions on a selection, CSV export. Server-side, so it holds at tens of thousands
   of rows.
2. Users first-class: the full table, bulk actions and a page per user.
3. An admin home with the counts of what waits for staff.
4. A rich text editor (toolbar, images, file attachments, embedded videos) for article bodies and contest
   descriptions and rules.
5. Fix the contest form spacing, remove call creation from publishers (UI and API), fix the panel 404s.

## Non-goals

- Uploaded video files (owner chose embedded links, 2026-12-16).
- A pixel replica of a design for the admin screens (owner: « it's okay if it doesn't match the design by a
  100% »). The admin keeps the design-system tokens and components; there is no drawn admin frame to copy.
- A new permission model. Today's gates stay: admin-only sections stay admin-only, maintainers keep theirs.
- Excel `.xlsx` files: CSV opens in Excel.

## Anti-goals (failure even if it technically works)

- A table that loads every row into the browser and sorts there: it breaks at scale and hides the totals.
- An export that leaves no trace: exports carry personal data (RGPD), so each one is logged.
- A video player that contacts YouTube or another provider before the reader asks for it (RGPD): no
  provider iframe and no provider thumbnail on page load.
- Stored HTML that is not sanitized on the server.
- A bulk sanction with no reason, or one log line for fifty people.

## Constraints (from `CLAUDE.md`, binding)

French UI copy, inclusive without the point médian, no em dashes, no emojis (icons from
`apps/web/components/icons.tsx`), the button intent classes, on-brand controls (`OnBrandSelect`,
`OnBrandMultiSelect`, `OnBrandCheckbox`), floating layers anchored like `OverflowMenu.tsx`, responsive at 375 /
768 / 1280px, server-side authorization, every list paginated and indexed, PgBouncer transaction mode (no
session state), TDD, and every consequential admin action in the action log (`AD-10`).

## Approaches considered

**Management table**

- **A. A shared `AdminTable` component + one server list contract (chosen).** The browser holds only the view
  state (in the URL); the API sorts, filters, pages and exports against an allowlist per list. One component
  and one parser serve all lists.
- B. A headless table library (TanStack Table). The data still has to be sorted and paged on the server, so
  the library would only hold state the URL already holds, at the cost of a new dependency.
- C. Sorting and filtering in the browser over the loaded page. Wrong at scale (it sorts 25 rows, not the
  result set), ruled out by the anti-goals.

**Rich text**

- **A. TipTap (already installed, `@tiptap/*` 3.x, used by the Studio) storing sanitized HTML (chosen).**
  The server sanitizer already exists (`sanitize-html` in `apps/api/src/news/news.service.ts`); it gets a
  wider allowlist.
- B. TipTap converting to and from Markdown. Videos and attachments would need custom Markdown syntax and
  every save is a lossy round trip.
- C. Keep Markdown and improve the buttons. Not « like a word processor ».

**Video** (owner's choice): embedded links (YouTube, Vimeo, Dailymotion), not uploaded files.

## Design

### 1. The shared admin table

**Web.** `AdminTable` (in `apps/web/components/admin/table/`) takes: columns (key, French label, sortable,
cell renderer, CSV value), filters (search box, single or multi select, date range, yes/no), row actions,
bulk actions, a row link, and the list's API path.

- View state lives in the URL query (`q`, `sort`, `dir`, `page`, `size`, one key per filter), so a view can be
  shared, reloaded and navigated with Back.
- Search is debounced (300 ms); every filter applies on change, with no « Appliquer » button.
- The header shows the total (« 1 248 comptes ») and an « Exporter » button. Sortable headers toggle
  ascending/descending with a visible arrow and `aria-sort`.
- Page sizes 25 / 50 / 100; numbered pages with first/last.
- A checkbox column and a header checkbox select the rows of the current page. When rows are selected, a bulk
  bar shows the count, the list's bulk actions and « Exporter la sélection ».
- Row actions sit in a ⋯ menu (`OverflowMenu`). A whole row opens its detail page when the list has one.
- Empty, loading and error states are drawn; a failed bulk action reports which rows failed and why.
- Below 768px each row stacks into a card (label: value pairs) so nothing overflows horizontally.

**API.** Each admin list endpoint accepts `q`, `sort`, `dir` (`asc`/`desc`), `page`, `size` and its
filters, and answers `{ items, total, page, size }`. A shared parser validates against the list's allowlist
(unknown sort or filter → 400; `size` ∈ {25, 50, 100}; a stable tie-breaker on `id`). Admin lists switch to
page numbers with a total, including those that use a cursor today (accepted for a management screen; deep
pages cost more). Every column offered for sorting on a large table gets an index.

**Export.** `GET <list path>/export` takes the same filters (or `ids` for a selection) and streams a CSV:

- UTF-8 with a BOM and `;` separators (opens cleanly in French Excel), French header labels, dates as
  `dd/mm/yyyy HH:mm` in Europe/Paris.
- Rows are read in chunks of 1 000, never all at once; capped at 100 000 rows, with a final line saying the
  export was cut.
- Cells that start with `=`, `+`, `-` or `@` are prefixed with `'` (spreadsheet formula injection).
- Same role gate as the list; rate limited per staff account; each export is written to the action log with
  the list, the filters, and the row count.

**Lists in scope:** Utilisateurs, Signalements, Assistance, Appels (sanction appeals), Contenus, Concours,
Actualités, Journal d'activité, Surveillance des messages, Comptes éditeurs, and the Finances lists
(transactions, versements, remboursements, litiges, ajustements, utilisateurs). « Files d'attente » is a
health screen, not a list, and stays as it is. Users are specified below; for the others the builder derives
columns, filters, sorts and actions from what each screen shows and does today, adding sorting, filtering,
selection and export.

**Bulk actions beyond Utilisateurs:**

- **Bulk versions of today's row actions, on:**
  - Signalements: classer, sanctionner via the existing flow, with one shared note.
  - Contenus: masquer, rétablir, with one shared reason.
  - Assistance: assigner, clore.
  - Comptes éditeurs: vérifier, refuser, with one shared note.
- **Every other list gets selection for « Exporter la sélection » only.**
- **Money actions are never bulk:** refunds, refund decisions, payout freezes and adjustments stay one at a time,
  through their existing queued, transactional, idempotent flows.
- Bulk follows the same rules as for users: a cap of 100 rows, one action-log entry per row, and a report of
  the rows that failed.

The espace rédaction desk (`RedactionDesk.tsx`) keeps its cards. Its « Appels » card says « Suivre les appels à
collaboration » but links to the sanction appeals queue (`/admin/appels`), so the label is corrected to what it
opens.

### 2. Users

**Table** (admin only, as today).

- Columns: Nom (avatar + name), E-mail, Rôle, Statut (Actif, Averti, Suspendu, Banni), E-mail vérifié,
  Éditeur vérifié (publishers), Inscription, Œuvres publiées, Signalements reçus.
- Sorts: name, e-mail, role, sign-up date. Œuvres publiées and Signalements reçus are shown but not
  sortable: sorting on live counts across every account would need counter columns. They are counted for the
  rows on screen only.
- « Signalements reçus » counts **open** reports whose target is:
  - the person's profile;
  - a comment, review or message they wrote;
  - a work or illustration on which they hold an active credit.
- « Œuvres publiées » counts published works with an active credit.
- Filters: role (multi), status (multi), e-mail verified, publisher verified, sign-up date range.
  Search: name, e-mail, profile address.
- Row actions: Voir la fiche, Voir le profil public, Changer le rôle, Avertir, Suspendre, Bannir, Lever la
  sanction, Renvoyer l'e-mail de vérification, Journal, Messages, Finances.
- Bulk actions: Changer le rôle, Avertir, Suspendre, Bannir, Lever les sanctions, Exporter la sélection.

**Bulk rules:**

- A sanction needs one reason for the whole batch. It is applied per person, with one notice and one
  action-log entry each, through the existing sanction service.
- At most 100 accounts per bulk action. The admin's own account and admin accounts are skipped and reported.
- A bulk role change cannot grant `admin`; granting admin stays a one-person, confirmed action.
- The last-admin guard stays.

**Lifting sanctions** (a person can hold a warning, a suspension and a ban at once):

- **Row action « Lever la sanction »:** opens a dialog listing the person's active sanctions. The admin picks
  one and gives a reason; it lifts that sanction alone.
- **Bulk « Lever les sanctions »:** asks which type to lift (avertissement, suspension or bannissement) and a
  reason. It lifts only active sanctions of that type. Before running, the confirmation shows how many people
  hold one.
- Lifting a ban keeps today's effects (hidden content restored, the e-mail block removed). The confirmation
  says so.
- A pending appeal on a lifted sanction is closed as `closed`.

**User page** `/admin/utilisateurs/[id]`:

- The header: avatar, name, e-mail, role, status badges, sign-up date, verification, the same actions.
- Tabs:
  - Aperçu: counts of works, projects, followers, reports filed and received, sanctions.
  - Sanctions: existing `GET /admin/users/:id/sanctions`.
  - Œuvres et projets.
  - Signalements: filed and received.
  - Finances: existing `GET /admin/finance/users/:id/summary`, linking to `/admin/finances/utilisateurs/[id]`.
  - Journal: existing `GET /admin/users/:id/action-log`.
  - Messages: a link to `/admin/messages/personne/[id]`.
- New: `GET /admin/users/:id` for the header and counts.

### 3. Admin home

`/admin` shows a dashboard instead of redirecting. One card per queue, each with its count and a link:

- signalements à traiter
- tickets d'assistance ouverts
- appels de sanction en attente
- concours à approuver
- articles à valider
- comptes éditeurs à vérifier
- jobs en échec (admin only)

It reuses the existing `counts` endpoints. A maintainer sees only the cards of their own sections.

### 4. Rich text editor

**Where it is used:** a shared `RichTextEditor` (TipTap) replaces:

- the Markdown box of `ArticleEditor` (staff `/admin/articles`, publisher `/espace-editeur/actualites`);
- the description and rules boxes of `ContestFormModal` (and any other contest edit form).

**Toolbar** (role `toolbar`, icons from `icons.tsx` with French tooltips and `aria-pressed` on toggles; it
stays at the top of the editor while scrolling and wraps on narrow screens):

- Annuler, Rétablir
- Style: Paragraphe, Titre 2, Titre 3
- Gras, Italique, Souligné, Barré
- Aligner à gauche, Centrer, Aligner à droite, Justifier
- Liste à puces, Liste numérotée
- Citation, Séparateur
- Lien
- Image, Fichier, Vidéo
- Effacer la mise en forme

Standard keyboard shortcuts work. Pasted content is reduced to what the schema allows.

**Image.** Uploaded through the existing media pipeline (`article` kind, presigned, EXIF stripped) and
inserted as a figure with a required alt text and an optional caption.

**File.** A PDF or plain-text file through the media pipeline, inserted as an attachment block: file name,
size and « Télécharger ». It must be served from the public CDN, since articles and contests are public.

**Video.**

- « Vidéo » asks for a link. Accepted:
  - YouTube (`youtube.com/watch`, `youtu.be`, `/shorts/`);
  - Vimeo (`vimeo.com/<id>`);
  - Dailymotion (`dailymotion.com/video/<id>`, `dai.ly/<id>`).
  Anything else is refused with a French message.
- It is stored as a provider + id block, never as a raw iframe.
- Readers see a neutral placeholder: provider name and « Lire la vidéo sur YouTube ». Nothing is loaded from
  the provider until that click.
- The click swaps in the provider's privacy-friendly player:
  - `www.youtube-nocookie.com/embed/<id>`;
  - `player.vimeo.com/video/<id>?dnt=1`;
  - `www.dailymotion.com/embed/video/<id>`.
- The player is 16:9 and responsive.

**Storage and sanitizing.**

- Bodies are stored as HTML. The server sanitizer allowlist grows by:
  - `u` and `s`;
  - alignment as classes (`ep-align-left|center|right|justify`), never inline `style`;
  - `figure` / `figcaption`;
  - the attachment block: an `a` with a data attribute, its URL restricted to the media CDN;
  - the video block: a `div` with `data-video-provider` and `data-video-id`, the id checked against the
    provider's pattern on the server.
- Scripts, event handlers, `style`, and any `iframe` in stored HTML are stripped.
- The « Aperçu » stays server-rendered through the same sanitizer.
- The public article page (`ArticleClient`) and contest page (`ContestClient`) render the sanitized HTML with
  the existing `.ep-news-body` styles. They show contest descriptions and rules as rich text instead of plain
  text, and turn video blocks into the click-to-load player.

**Existing content.** Articles are Markdown today and contest texts are plain text. The platform is not
launched, so the seed content is rewritten as HTML and a one-off script converts existing rows (Markdown
through the current renderer, plain text into paragraphs). There is no lasting dual-format reader.

**Lengths.** The current limits (`ARTICLE_BODY_MAX` 50 000, contest description 4 000, rules 8 000) apply
to the visible text, counted on the server from the sanitized HTML. The stored HTML gets a higher technical
cap.

### 5. Contest form spacing

**Cause:** `field()` in `ContestFormModal.tsx` gives every field `flex: 1 1 160px`. Inside the modal body,
which is a vertical flex column, that makes each field at least 160px tall and lets it grow, hence the gaps.

**Fix:**
- A field takes no flex basis in a vertical group.
- The side-by-side groups (Dates; level and participation) use a wrapping grid of columns at least 160px wide.
- Other forms built on the same `modalShell` helpers get the same check.

### 6. Publishers cannot start a call for projects

Owner rule (2026-12-16): a publisher account (role `editor`, verified or not) cannot start a call for
projects.

**Hidden for publishers:**
- « ＋ Publier un appel » in the publisher space. This deviates from the redesign's ESPACE ÉDITEUR frame,
  which draws the button; the owner's rule wins.
- « Mes appels à projets » in the account menu.
- The posting button on the calls board (`AppelsClient`).
- The posting entry in `CandidaturesRecuesClient` and `CallDetailModal`.

**API:** the rule lives in `CallsService`, so it holds on every path that creates a call:
- `POST /calls` answers 403 for the `editor` role;
- a project's « Je recherche » step (`CallsService.seedFromProject`) is also blocked;
- that step is hidden from publishers in the project wizard.

**Scope of the rule** (it is about starting a call, so):
- An account that already owns calls and later becomes a publisher can still close, edit or delete them.
- Publishers can still apply to calls.
- Staff roles are unchanged.

### 7. Links that land on a 404

**Found by the crawl:** the publisher article editor links a not-yet-approved contest to its public page
(`/concours/<id>`, « Concours introuvable »). It must link to the panel's own contest page instead
(`/espace-editeur/concours/<id>` or `/admin/concours/<id>`).

**Click-through sweep during the build:** as admin, maintainer and publisher, open every panel page, its tabs,
menus and row actions, and fix every link that lands on « Page introuvable » or an « … introuvable » screen.

**Rule for the fixes:** a link to a target that is not public (a profile without an address, an unpublished
work or contest) renders as plain text or points to the staff view of that target.

Specific links the owner reports are added to this list.

## Testing

Test-first throughout.

**API:**
- the list parser (allowlists, sizes, the tie-breaker, 400 on unknown keys);
- each list's sorts and filters;
- the CSV export (BOM, separator, French headers, dates, formula guard, chunking, cap, action-log entry, role
  gate);
- the user bulk actions (reason, cap, skipped admins and self, per-person log entries, no admin grant);
- `GET /admin/users/:id`;
- `POST /calls` 403 for publishers;
- the sanitizer (allowed blocks kept, video ids validated, iframes/scripts/styles stripped, attachment URLs
  restricted).

**Web:**
- the `AdminTable` URL state, sorting, selection and bulk bar;
- the toolbar commands;
- video link parsing;
- the click-to-load player;
- the contest form layout.

**Playwright (per area):**
- the users table (sort, filter, bulk sanction, export download);
- the user page;
- the editor (insert image, file and video, then publish and read);
- the contest form;
- a publisher seeing no call entry points.

## Left to the builder

- Columns, filters, sorts and actions of the non-user lists (derived from each screen today).
- The media kind used for article and contest attachments.
- The stacked mobile layout of the table.
- The technical HTML cap.
- Which indexes the chosen sorts need.

## Owner decisions (2026-12-16)

- The back office is for managing large volumes of information, users above all, with sorting, filters,
  actions and exports.
- The admin need not match a design exactly.
- Videos are embedded links, not uploads.
- A publisher cannot start a call for projects.

## Calls made in this design (not the owner's; check them)

- CSV only, Excel-friendly (BOM, `;`), capped at 100 000 rows, logged.
- Bulk actions: 100 accounts at most, one shared reason, no bulk admin grant, admins and self skipped.
- Admin lists move to page numbers with totals.
- Video providers: YouTube, Vimeo, Dailymotion, click-to-load with no provider request before the click.
- Attachments: PDF and plain text, the types uploads already accept.
- Existing Markdown and plain-text content converted once; no dual-format reader.
- `/admin` becomes a dashboard rather than a redirect.
- Bulk actions on Signalements, Contenus, Assistance and Comptes éditeurs; export-only selection elsewhere; money
  actions never bulk.
- Work and report counts on the users table are not sortable (no counter columns).
- « Lever la sanction » picks one sanction; the bulk version lifts one chosen type; pending appeals close.
- Publishers are blocked from every call creation path, including a project's « Je recherche » step. They keep
  their existing calls and can still apply to calls.
