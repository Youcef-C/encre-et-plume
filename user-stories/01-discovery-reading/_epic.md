# Epic 01 — Discovery & Reading

## Goal

Give every visitor and member of "Encre & Plume" a compelling way to find manga, romans, and illustrations and to read them comfortably. This epic covers the public showroom landing ("Accueil"), the faceted catalog ("Découvrir"), individual work pages ("Œuvre"), the immersive chapter reader ("Lecteur"), the illustration gallery ("Galerie") and illustration detail, the all-time ranking ("Classement"), the personal watchlist and favorites view ("Ma liste & coups de cœur"), and the cross-cutting like/favorite mechanism that ties them together. Together these screens form the top of the funnel: they let visitors browse and sample content, let readers track and resume what they love, and surface trending works and creators that feed engagement, monetization, and collaboration elsewhere in the product.

## Personas

- **Visitor** — unauthenticated; can browse and read public content, prompted to sign in for personal actions.
- **Reader (lecteur·rice)** — authenticated consumer; reads, likes, saves, tracks progress.
- **Creator / Writer (scénariste) / Illustrator (dessinateur·rice)** — surfaced as "Top artiste/scénariste" and team members; followable and supportable from discovery surfaces.
- **Publisher/Editor** — owns "SÉLECTION ÉDITEUR" and editor picks shown in the catalog rail.
- **Admin** — sees moderation bars embedded in work and illustration detail pages.

## Stories (ordered)

1. [[DR-1]] — Home "Accueil" showroom landing
2. [[DR-2]] — Catalog "Découvrir" with faceted filters
3. [[DR-3]] — Work page "Œuvre"
4. [[DR-4]] — Chapter reader "Lecteur"
5. [[DR-5]] — Illustration gallery "Galerie"
6. [[DR-6]] — Illustration detail
7. [[DR-7]] — Ranking "Classement"
8. [[DR-8]] — "Ma liste & coups de cœur"
9. [[DR-9]] — Like / favorite a work or illustration
10. [[DR-10]] — Age verification & 18+ content gating
11. [[DR-11]] — Reading history & resume "Reprendre la lecture"
12. [[DR-12]] — Illustration collections "Collection"
13. [[DR-13]] — Défiger les compteurs de tendance (défaut : weeklyLikeDelta / trendingScore sans écrivain)
14. [[DR-14]] — Chargement résilient : squelette + nouvelle tentative automatique (défaut : ~12 blocs d'erreur copiés-collés)
15. [[DR-15]] — Release calendar "Calendrier" (upcoming releases, follow a work's releases)

## Key cross-epic dependencies

- [[F-1]] Account — required for like, save, follow, progress tracking, and any personal list.
- [[F-7]] Search — global search complements catalog text search.
- [[PUB-2]] Comments / [[PUB-3]] Reviews / [[PUB-4]] Follow / [[PUB-5]] Share / [[PUB-6]] Report — embedded in work, reader, and illustration surfaces.
- [[MR-1]] Support tiers / [[MR-2]] Funding goals — support CTAs and locked premium chapters in the reader.
- [[CS-9]] Publish scheduling — feeds "Sorties programmées" on the home page and the release calendar [[DR-15]].
- [[MC-3]] Collab invite — "Proposer une collab" surfaced on work and illustration pages.
- [[AD-4]] Content moderation — admin bars on work and illustration detail.
