# DR-15 — Release calendar "Calendrier"

**As a** Reader, **I want** a calendar of upcoming chapter releases, **so that** I know what comes out when and never miss a new chapter of the works I follow.

> Screen(s): "Calendrier" (`/calendrier`) · Priority: Should · Fidelity: Inferred

The header item « Calendrier » ([[F-4]]) and the home « Calendrier » link next to the scheduled releases ([[DR-1]]) are drawn in the redesign and lead here; the screen itself is not drawn (today `/calendrier` returns 404). Build it with the design system and the nearest redesign patterns, and record every layout choice as an induced deviation in `.claude/pipeline/REDESIGN/plan.md`.

## Frontend
- **Route `/calendrier`**, global header and footer, reached from the header item and the home link.
- **Page head** (redesign idiom): small eyebrow, Anton title « Calendrier des sorties » (wording to confirm), one muted line saying times are shown in the viewer's time zone.
- **Two views**, switched with the segmented control used by « Chemin de fer / Table / Atelier »:
  - « Semaine » (default): seven day columns on desktop, today's column marked.
  - « Mois »: a month grid with a count per day; choosing a day lists its releases below the grid.
- **Period navigation**: « ‹ » / « › » for the previous / next week or month, plus « Aujourd'hui ».
- **Release item**: 3:4 cover thumbnail (hatch placeholder when none), work title, « Ch. N » with the chapter title as a lighter second part (`<Parts>`), release time (« 18:00 »), genre chip.
  - Future release: the « dans N j » countdown idiom from [[DR-1]]; the item links to the work page [[DR-3]].
  - Already released (earlier days of the shown period): marked « Sorti », with « Lire » opening the reader [[DR-4]].
  - 18+ works follow [[DR-10]] exactly as the catalog does (badge, gated cover).
- **Filters** (auto-apply on change, OnBrand controls, no « Appliquer » button):
  - « Toutes les sorties » / « Mes séries » (signed-in only: the works whose releases the viewer follows).
  - Genre multi-select from the shared vocabulary ([[F-20]]), shown as removable chips.
  - Format (Manga, Roman…).
- **« Suivre les sorties »**: a follow toggle on each work in the calendar, and the same action behind the existing « Suivre les sorties » item of the work page's ⋯ menu (drawn in the redesign, currently a stub). Signed out, it prompts sign-in ([[F-1]]). Followed works can be singled out with « Mes séries ».
- **Optional, Could**: « Ajouter à mon agenda » (iCal subscription to « Mes séries »).
- **States**: skeleton and automatic retry per [[DR-14]]; empty period « Aucune sortie programmée cette semaine » (or « ce mois-ci ») with a link to « Découvrir » [[DR-2]]; « Mes séries » with no follows explains how to follow a work.
- **Responsive**: seven columns at desktop; a scrollable day strip or day-grouped list on tablet and mobile; tap targets ≥ 44px; no horizontal page overflow.
- **Accessibility**: the week and month views are a labelled grid / table with day headers; each release is one link whose accessible name carries work, chapter, date and time; navigation buttons are labelled (« Semaine précédente », « Mois suivant »); today is announced; full keyboard use.
- **Copy rules** (CLAUDE.md): no « · » separators, no em dashes, neutral inclusive wording.

## Backend
- **GET /releases?from=&to=&scope=all|mine&genre=&format=** → the chapters of public works whose release falls in `[from, to)`:
  - `status = scheduled` with `publishAt` in range (upcoming), and `status = published` with `publishAt` in range (already out);
  - fields: chapterId, chapterNumber, chapterTitle, workId, workSlug, workTitle, cover, genre, format, audienceRating, releaseAt, status (`scheduled` | `published`), `isFollowed` (signed-in only).
- **Bounds**: the range is capped (e.g. 6 weeks) and validated server-side; the query uses the existing `@@index([status, publishAt])` on Chapter. It generalizes the current `GET /home/scheduled-releases` (next 4), which should then read from the same service.
- **Visibility**: only works that are published and not archived; 18+ handling identical to the catalog ([[DR-10]]); never trust a client-side flag.
- **Follow releases**:
  - `POST /works/:slug/release-follow` / `DELETE /works/:slug/release-follow` (auth required, idempotent).
  - Entity **ReleaseFollow** `{ accountId, workId, createdAt }`, unique on the pair, both foreign keys indexed (CLAUDE.md database rule).
  - `scope=mine` = the viewer's follows.
- **Release notification**: when a chapter goes live (the [[CS-9]] scheduled job or a manual [[PUB-1]] publish), enqueue a notification fan-out on the background queue ([[F-8]]) to that work's followers ([[F-5]]): « Nouveau chapitre : Titre, Ch. N ». Deduplicated per chapter (idempotency key = chapterId) so a retried job never notifies twice.
- **Caching**: the public part of a range can be cached briefly in Redis and must be invalidated when a chapter is scheduled, rescheduled, published or unpublished; per-viewer fields (`isFollowed`) are never served from a shared cache.
- **Optional iCal**: `GET /releases.ics` per viewer through a revocable signed token (private feed).
- **Authorization**: reading is public; following requires an account.

## Dependencies
- [[CS-9]] — scheduling is the source of upcoming releases; until it ships, only seeded scheduled chapters appear.
- [[PUB-1]] — publishing a chapter (manual or scheduled) is what turns a release « Sorti » and fires the follow notification.
- [[DR-1]] / [[F-4]] — the home « Calendrier » link and the header item lead here.
- [[DR-3]] / [[DR-4]] — release items open the work page or the reader.
- [[DR-10]] — 18+ gating.
- [[DR-14]] — resilient loading.
- [[F-1]] / [[F-5]] / [[F-8]] / [[F-20]] — accounts, notifications, queue, genre vocabulary.

## Notes
- **Inferred**: the entry points are drawn, the screen is not. Everything above the existing data is a proposal; keep it conservative and confirm the open questions before building.
- **Existing data**: a scheduled release is already a Chapter with `status = scheduled` and a future `publishAt`; the home block reads the next four. No new release entity is needed, only `ReleaseFollow`.
- **Open questions**:
  - Page title wording (« Calendrier des sorties » or just « Calendrier »).
  - Should « Mes séries » also include the works in « Ma liste » ([[DR-8]]), or only explicit follows?
  - Should followers be told when a release is postponed (rescheduled later)?
  - Is the iCal subscription worth building in this story, or later?
