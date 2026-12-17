'use strict';
/**
 * DR-1/DR-2/DR-3/DR-4 dev/e2e seed — home showroom + catalog "Découvrir" + work page "Œuvre" +
 * reader "Lecteur" data (Work/Chapter/Announcement, Contest/EditorPick, WorkCreator/Planche/
 * FundingGoal/Review, Favorite + two top-creator profiles). Idempotent: upserts on unique keys
 * (slug / email / [workId,accountId] / [accountId,workId]), deletes-then-recreates per-work child
 * rows (chapters/planches/goals/reviews/reader pages); safe to re-run.
 * Usage: node prisma/seed.js — wired as `prisma.seed` in package.json → `pnpm exec prisma db seed`.
 *
 * ponytail: plain JS (mirrors e2e-seed.js/e2e-add-portfolio.js), no ts-node — no new runtime dependency.
 */
const { e2ePrisma } = require('./_e2e-prisma');
const bcrypt = require('bcryptjs');
// F-22: single source of truth for hashtag shape — seeded tags match the BE `tag` filter & FE chips.
const { normalizeHashtags, payoutBreakdown, RECEIPT_ISSUER } = require('@encre-et-plume/shared');
// F-13: the four legal documents are derived from `legal/*.md` at seed time — that folder stays the
// editable source of truth, so the published rows can never drift from the reviewed text.
const { loadLegalDocuments } = require('./legal-content');

const prisma = e2ePrisma(5);

const DAY_MS = 24 * 60 * 60 * 1000;
const inDays = (n) => new Date(Date.now() + n * DAY_MS);

/**
 * Fixed fixture ids.
 *
 * Every primary key is a native Postgres `uuid` column, which rejects the readable strings these
 * fixtures used to carry ('dr5-illus-1', 'mc3-proj-lames-de-brume', …). They are replaced by
 * hand-written UUIDv7 constants — deterministic like the readable names were, so e2e specs can still
 * address a fixture by id, and keyed by the OLD readable name so `grep dr5-illus-1` still lands here.
 *
 * Shape: `00000000-0000-7000-8000-0000000GGNN` — version nibble 7, variant nibble 8, `GG` a fixture
 * group, `NN` the item. Nothing derives meaning from it; it is a naming convention, not a protocol.
 *   01 contests · 02 illustrations · 03 project calls · 04 projects   (05 is e2e-seed.js's range) · 06 news articles
 */
const FID = {
  'dr2-contest-1': '00000000-0000-7000-8000-000000000101',
  'pub8-article-1': '00000000-0000-7000-8000-000000000601',
  'pub8-article-2': '00000000-0000-7000-8000-000000000602',
  'pub8-article-3': '00000000-0000-7000-8000-000000000603',
  'pub8-article-4': '00000000-0000-7000-8000-000000000604',
  'pub8-article-draft': '00000000-0000-7000-8000-000000000605',
  'ad8-article-scheduled': '00000000-0000-7000-8000-000000000606',
  'ad8-article-unpublished': '00000000-0000-7000-8000-000000000607',
  'dr5-illus-1': '00000000-0000-7000-8000-000000000201',
  'dr5-illus-2': '00000000-0000-7000-8000-000000000202',
  'dr5-illus-3': '00000000-0000-7000-8000-000000000203',
  'dr5-illus-4': '00000000-0000-7000-8000-000000000204',
  'dr5-illus-5': '00000000-0000-7000-8000-000000000205',
  'dr5-illus-6': '00000000-0000-7000-8000-000000000206',
  'dr5-illus-7': '00000000-0000-7000-8000-000000000207',
  'dr5-illus-8': '00000000-0000-7000-8000-000000000208',
  'dr5-illus-9': '00000000-0000-7000-8000-000000000209',
  'dr5-illus-10': '00000000-0000-7000-8000-000000000210',
  'dr5-illus-11': '00000000-0000-7000-8000-000000000211',
  'dr5-illus-12': '00000000-0000-7000-8000-000000000212',
  'dr5-illus-13': '00000000-0000-7000-8000-000000000213',
  'dr5-illus-14': '00000000-0000-7000-8000-000000000214',
  'dr10-illus-plus18': '00000000-0000-7000-8000-000000000299',
  'mc6-call-fantastique': '00000000-0000-7000-8000-000000000301',
  'mc6-call-comedie': '00000000-0000-7000-8000-000000000302',
  'mc6-call-aventure': '00000000-0000-7000-8000-000000000303',
  'mc7-call-nocturne': '00000000-0000-7000-8000-000000000304',
  'mc7-call-brouillon': '00000000-0000-7000-8000-000000000305',
  'mc3-proj-lames-de-brume': '00000000-0000-7000-8000-000000000401',
  'mc3-proj-spectres-avril': '00000000-0000-7000-8000-000000000402',
};

// weeklyLikeDelta/priorWeekLikeDelta chosen so round((weekly-prior)/prior*100) matches the
// prototype's growth arrows (↑24%/↑18%/↑12%/↑9%, lines 429-441).
// DR-2 adds: themes/format/language/audienceRating/complete/chapterCount/ratingAvg/publishedAt.
// publishedAt is spread over the past ~4 months (relative `inDays(-n)`) so "nouveautes" sort is
// meaningful and stays correct whenever the seed is re-run.
// DR-3: synopsis + hashtags backfilled on all 8 works (so any card's /oeuvre/{slug} renders);
// readCount/favoriteCount default to 0 except the showcase manga (below), which matches the
// prototype's static "128k lectures / 340 ★ favoris" numbers verbatim.
//
// Seed-coherence pass (2026-08-02): `chapterCount` is no longer an ASSERTION, it is the number of
// published chapters this seed CREATES (see `chaptersFor` below) — works used to advertise 15-20
// chapters while owning zero rows. After the chapters exist the column is re-derived from them, so
// the fixture can never again claim a count it does not back. The hero/ranking meta line is gone
// from here entirely: it is derived from WorkCreator + chapterCount at read time (workMetaLine()).
const WORKS = [
  { slug: 'neon-sutra', title: 'Néon Sutra', genre: 'Shōnen', likeCount: 8100, weeklyLikeDelta: 620, priorWeekLikeDelta: 500, featuredRank: 0, themes: ['Action', 'Aventure'], format: 'Manga', language: 'Français', audienceRating: 'Tous publics', complete: false, chapterCount: 20, ratingAvg: 4.5, publishedAt: inDays(-120), synopsis: 'Dans une mégapole où les prières se négocient comme des devises, un moine renégat et une hackeuse de temple s’allient pour retrouver le sutra volé qui maintient la ville en vie.', hashtags: ['shonen', 'action', 'aventure'] },
  // round-2: audienceRating '18+' — gives the PUBLIC "+18" facet a fixture (genre/themes stay
  // non-mature, so "Mature" and "+18" are independently demonstrable, per plan R2-3).
  { slug: 'le-dernier-ronin', title: 'Le Dernier Ronin', genre: 'Seinen', likeCount: 5700, weeklyLikeDelta: 590, priorWeekLikeDelta: 500, featuredRank: null, themes: ['Action', 'Thriller'], format: 'Manga', language: 'Français', audienceRating: '18+', complete: false, chapterCount: 15, ratingAvg: 4.2, publishedAt: inDays(-90), synopsis: 'Dernier héritier d’une école de sabre dissoute, il traverse un Japon uchronique gangrené par des clans mercenaires, une dette de sang à rembourser chapitre après chapitre.', hashtags: ['seinen', 'sabre', 'vengeance'] },
  { slug: 'spectres-davril', title: "Spectres d'Avril", genre: 'Fantastique', likeCount: 4000, weeklyLikeDelta: 560, priorWeekLikeDelta: 500, featuredRank: null, themes: ['Horreur', 'Aventure'], format: 'Manga', language: 'Français', audienceRating: 'Tous publics', complete: false, chapterCount: 10, ratingAvg: 3.9, publishedAt: inDays(-40), synopsis: 'Chaque printemps, un village normand voit revenir les esprits de ceux qui n’ont pas eu de sépulture. Une exorciste itinérante et son apprenti tentent d’en percer le rituel avant le prochain avril.', hashtags: ['fantastique', 'horreur', 'aventure'] },
  { slug: 'lames-de-brume', title: 'Lames de Brume', genre: 'Seinen', likeCount: 3400, weeklyLikeDelta: 545, priorWeekLikeDelta: 500, featuredRank: 1, themes: ['Action'], format: 'Manga', language: 'Français', audienceRating: 'Tous publics', complete: true, chapterCount: 12, ratingAvg: 4.7, publishedAt: inDays(-60), synopsis: 'Deux âmes liées par la brume et le sabre, dans un Japon parallèle où chaque faute du passé prend la forme d’un spectre à abattre.', hashtags: ['seinen', 'duo', 'drame'], readCount: 128000, favoriteCount: 340 },
  // round-2: themes includes 'Gore' (genres.json id 'gore', mature:true) — gives the PUBLIC
  // "Mature" facet a fixture via genre-OR-themes matching (Onibi's genre 'Fantastique' isn't mature).
  { slug: 'onibi', title: 'Onibi', genre: 'Fantastique', likeCount: 2600, weeklyLikeDelta: 0, priorWeekLikeDelta: 0, featuredRank: null, themes: ['Horreur', 'Gore'], format: 'One-shot', language: 'Français', audienceRating: '16+', complete: false, chapterCount: 1, ratingAvg: 4.0, publishedAt: inDays(-10), synopsis: 'Un feu-follet hante les ruines d’un sanctuaire abandonné ; la seule survivante de l’incendie qui l’a créé revient l’affronter, une nuit, pour de bon.', hashtags: ['horreur', 'gore', 'oneshot'] },
  { slug: 'vertige', title: 'Vertige', genre: 'Shōnen', likeCount: 2200, weeklyLikeDelta: 0, priorWeekLikeDelta: 0, featuredRank: null, themes: ['Aventure'], format: 'Manga', language: 'Français', audienceRating: 'Tous publics', complete: false, chapterCount: 12, ratingAvg: 3.6, publishedAt: inDays(-5), synopsis: 'Un jeune grimpeur découvre qu’une cité entière est bâtie à la verticale d’une falaise sans fond, et que personne n’en est jamais redescendu vivant.', hashtags: ['shonen', 'aventure'] },
  // round-2: language 'English' (was 'Traduit', removed from the vocabulary) — gives the LANGUE
  // "English" facet a fixture.
  { slug: 'encre-blanche', title: 'Encre Blanche', genre: 'Josei', likeCount: 1800, weeklyLikeDelta: 0, priorWeekLikeDelta: 0, featuredRank: null, themes: ['Romance'], format: 'Manga', language: 'English', audienceRating: 'Tous publics', complete: false, chapterCount: 8, ratingAvg: 4.3, publishedAt: inDays(-20), synopsis: 'Une restauratrice de livres anciens et un calligraphe itinérant échangent des lettres qu’aucun des deux n’ose signer de son vrai nom.', hashtags: ['josei', 'romance'] },
  // DR-2: new Roman card (prototype "FORMAT" facet — Manga/One-shot/Roman). DR-3: gets proseExcerpt
  // (the prototype's "Extrait · Chapitre 1" paragraph, verbatim) to exercise the roman-only branch.
  { slug: 'dr2-le-murmure-des-cendres', title: 'Le Murmure des Cendres', genre: 'Fantastique', likeCount: 1200, weeklyLikeDelta: 0, priorWeekLikeDelta: 0, featuredRank: null, themes: ['Aventure'], format: 'Roman', language: 'Français', audienceRating: 'Tous publics', complete: true, chapterCount: 8, ratingAvg: 4.8, publishedAt: inDays(-2), synopsis: 'Dans les cendres d’une bibliothèque incendiée, une archiviste entend les voix de ceux qui y sont morts, et l’une d’elles réclame vengeance.', hashtags: ['roman', 'fantastique'], proseExcerpt: "La pluie n'avait pas cessé depuis trois jours. Elwen poussa la porte de l'archive, et l'odeur du papier humide la prit à la gorge, une odeur qu'elle connaissait par cœur, et qui pourtant, ce matin-là, lui sembla mentir. « Vous cherchez un souvenir précis ? » murmura le gardien, sans lever les yeux…" },
  // DR-7: second Roman-format work — so the Classement "Romans" category tab has more than one
  // entry to order (the prototype-user-requested category tab, not just DR-2's format facet fixture).
  { slug: 'dr7-les-heures-de-verre', title: 'Les Heures de Verre', genre: 'Josei', likeCount: 900, weeklyLikeDelta: 0, priorWeekLikeDelta: 0, featuredRank: null, themes: ['Romance'], format: 'Roman', language: 'Français', audienceRating: 'Tous publics', complete: false, chapterCount: 6, ratingAvg: 4.1, publishedAt: inDays(-6), synopsis: 'Une horlogère répare le temps des autres et n’a jamais osé remonter le sien, jusqu’à ce qu’un client lui rapporte une montre qui s’arrête toujours à la même heure.', hashtags: ['roman', 'romance'] },
];

// DR-3: creative team (WorkCreator) for EVERY seeded work so the "Équipe créative" box appears on
// every /oeuvre page with clickable, followable creator profiles (previously only lames-de-brume had
// a team, so the box hit its `team.length === 0 → return null` guard everywhere else). Accounts are
// the seeded creator profiles (DR-1/MC-1); manga/one-shot = scénariste × dessinateur, roman = solo
// scénariste. Reusing creators across works is realistic (a creator can have several titles).
const WORK_CREATORS = [
  { workSlug: 'lames-de-brume',            accountSlug: 'dr1-camille-roux', role: 'scenariste',  order: 0 },
  { workSlug: 'lames-de-brume',            accountSlug: 'dr1-yuki-moreau',  role: 'dessinateur', order: 1 },
  { workSlug: 'neon-sutra',                accountSlug: 'mc1-lea-b',        role: 'scenariste',  order: 0 },
  { workSlug: 'neon-sutra',                accountSlug: 'mc1-hugo-d',       role: 'dessinateur', order: 1 },
  { workSlug: 'le-dernier-ronin',          accountSlug: 'mc1-diego-s',      role: 'scenariste',  order: 0 },
  { workSlug: 'le-dernier-ronin',          accountSlug: 'mc1-marta-l',      role: 'dessinateur', order: 1 },
  { workSlug: 'spectres-davril',           accountSlug: 'mc1-noe-p',        role: 'scenariste',  order: 0 },
  { workSlug: 'spectres-davril',           accountSlug: 'mc1-ines-k',       role: 'dessinateur', order: 1 },
  { workSlug: 'onibi',                     accountSlug: 'mc1-diego-s',      role: 'scenariste',  order: 0 },
  { workSlug: 'onibi',                     accountSlug: 'mc1-sora-t',       role: 'dessinateur', order: 1 },
  { workSlug: 'vertige',                   accountSlug: 'dr1-camille-roux', role: 'scenariste',  order: 0 },
  { workSlug: 'vertige',                   accountSlug: 'mc1-theo-m',       role: 'dessinateur', order: 1 },
  { workSlug: 'encre-blanche',             accountSlug: 'mc1-lea-b',        role: 'scenariste',  order: 0 },
  { workSlug: 'encre-blanche',             accountSlug: 'mc1-ines-k',       role: 'dessinateur', order: 1 },
  { workSlug: 'dr2-le-murmure-des-cendres', accountSlug: 'mc1-noe-p',       role: 'scenariste',  order: 0 },
  { workSlug: 'dr7-les-heures-de-verre',   accountSlug: 'dr1-camille-roux', role: 'scenariste',  order: 0 },
];

// DR-4: roman showcase prose, verbatim from the prototype (lines 802-814), split into paragraphs.
const ROMAN_CHAPTER_1_PARAGRAPHS = [
  "La pluie n'avait pas cessé depuis trois jours. Elwen poussa la porte de l'archive, et l'odeur du papier humide la prit à la gorge, une odeur qu'elle connaissait par cœur, et qui pourtant, ce matin-là, lui sembla mentir.",
  "Les rayonnages montaient si haut qu'ils se perdaient dans la pénombre, et entre eux couraient des échelles de laiton patinées par des générations de mains anxieuses. On venait ici quand on n'avait plus rien d'autre à vendre que sa propre mémoire.",
  '« Vous cherchez un souvenir précis ? » murmura le gardien, sans lever les yeux des registres. Sa voix avait la texture du cuir usé, et ses doigts, tachés d\'encre noire, tournaient les pages avec une lenteur délibérée.',
  "Elwen hésita. Le souvenir qu'elle venait vendre n'était pas le sien, et c'était précisément pour cela qu'elle avait choisi cette archive, la plus discrète de la basse-ville, celle où l'on ne posait jamais de questions.",
  "Elle déposa sur le comptoir une fiole de verre dépoli, à l'intérieur de laquelle une brume pâle tournait paresseusement, comme une chose vivante qui aurait préféré dormir.",
  '« Ce n\'est pas un souvenir ordinaire », dit-il enfin. « Il a été manipulé. Recousu. Quelqu\'un y a ajouté quelque chose qui n\'y était pas. »',
  "Un frisson glacé descendit le long de l'échine d'Elwen. Elle avait passé des semaines à préparer cette transaction, à effacer ses traces, à répéter chaque geste. Et voilà qu'un vieil homme aux doigts noircis lisait dans le verre ce qu'elle croyait avoir si bien caché.",
  '« Combien ? » demanda-t-elle, d\'une voix qu\'elle voulut ferme. Le gardien reposa la fiole, croisa enfin son regard, et sourit. Un sourire qui ne contenait aucune chaleur.',
  '« Je ne l\'achèterai pas », répondit-il. « Mais je vous propose un marché bien plus intéressant. Dites-moi de qui est ce souvenir, et je vous dirai pourquoi on a essayé de l\'effacer de votre propre tête. »',
  "Elle ignorait encore que, ce jour-là, c'était sa propre mémoire qui allait lui être volée.",
];

// DR-3: ~12 published chapters for the showcase manga — first 3 verbatim from the prototype
// (title/date/likeCount), the rest generic continuations (all in the past -> published).
// DB pass 2026-08-02: no `plancheCount` here any more — the column is gone and the number is derived
// from the CHAPTER_PAGES rows below, so « N planches » is now whatever the seed actually created.
// DR-4: chapters 4-12 are `premium:true` (verrouillé ★ + paywall + 403 path); chapters 1-3 stay
// free, matching the prototype.
const WORK_CHAPTERS = {
  'lames-de-brume': [
    // DR-9: likeCount includes the pre-active REACTIONS seed below (dr1-camille-roux already
    // likes chapter 1) — 1801, not 1800, so the counter isn't off-by-one on first toggle.
    { number: 1, title: 'Sous la pluie', publishAt: new Date('2024-03-14'), likeCount: 1801, premium: false },
    { number: 2, title: 'La rencontre', publishAt: new Date('2024-06-21'), likeCount: 1200, premium: false },
    { number: 3, title: 'Le pacte', publishAt: new Date('2024-09-12'), likeCount: 980, premium: false },
    { number: 4, title: null, publishAt: new Date('2024-11-01'), likeCount: 820, premium: true },
    { number: 5, title: null, publishAt: new Date('2025-01-15'), likeCount: 760, premium: true },
    { number: 6, title: null, publishAt: new Date('2025-03-01'), likeCount: 700, premium: true },
    { number: 7, title: null, publishAt: new Date('2025-05-01'), likeCount: 650, premium: true },
    { number: 8, title: null, publishAt: new Date('2025-07-01'), likeCount: 600, premium: true },
    { number: 9, title: null, publishAt: new Date('2025-09-01'), likeCount: 550, premium: true },
    { number: 10, title: null, publishAt: new Date('2025-11-01'), likeCount: 500, premium: true },
    { number: 11, title: null, publishAt: new Date('2026-01-01'), likeCount: 450, premium: true },
    { number: 12, title: null, publishAt: new Date('2026-03-01'), likeCount: 400, premium: true },
  ],
  // DR-4: roman showcase — 1 non-premium chapter with real prose (prototype's "L'odeur du
  // papier" paragraphs verbatim, lines 802-814) so readMode:'prose' renders real content and the
  // slider paginates (10 paragraphs / PROSE_PARAGRAPHS_PER_PAGE=5 -> totalPages 2).
  'dr2-le-murmure-des-cendres': [
    {
      number: 1,
      title: "L'odeur du papier",
      publishAt: new Date('2026-06-20'),
      likeCount: 340,
      premium: false,
      prose: ROMAN_CHAPTER_1_PARAGRAPHS.join('\n\n'),
    },
  ],
};

/**
 * The chapters a work OWNS. Hand-written entries above win (they carry prototype-verbatim titles,
 * dates, likes and the DR-4 premium/prose fixtures); the rest are generated so the row count matches
 * the advertised `chapterCount`. Every generated chapter is published and already due, so the count
 * the reader sees, the DÉTAILS sidebar and the catalog card are the same number.
 */
function chaptersFor(work) {
  const authored = WORK_CHAPTERS[work.slug] ?? [];
  const target = Math.max(work.chapterCount ?? 0, authored.length);
  const isRoman = work.format === 'Roman';
  const filler = [];
  for (let n = authored.length + 1; n <= target; n++) {
    filler.push({
      number: n,
      title: null,
      publishAt: inDays(-(target - n) * 14 - 1), // oldest first, never in the future
      likeCount: Math.max(40, 420 - n * 13),
      premium: false,
      // A roman is read as prose — a chapter with no prose would render an empty reader.
      prose: isRoman ? ROMAN_CHAPTER_1_PARAGRAPHS.join('\n\n') : null,
    });
  }
  return [...authored, ...filler];
}

// DR-3: 6 planche/illustration grid items for the showcase manga (workId only, chapterId=null —
// these are the "Illustrations & planches" work-page grid, distinct from DR-4's reader pages below).
const WORK_PLANCHES = {
  'lames-de-brume': [0, 1, 2, 3, 4, 5].map((i) => ({ caption: `Planche ${i + 1}`, order: i })),
};

// DR-4: reader pages (Planche rows with chapterId set) for the showcase manga's 3 free chapters —
// 6 pages each, image:null (FE halftone placeholder); one page per chapter carries a caption to
// exercise the speech-bubble overlay. `double` spread metadata is a response-default (false) per
// the plan, not a seeded column.
const CHAPTER_PAGES = {
  'lames-de-brume': {
    1: [0, 1, 2, 3, 4, 5].map((i) => ({ order: i, caption: i === 2 ? '« Alors prouve-le. »' : null })),
    2: [0, 1, 2, 3, 4, 5].map((i) => ({ order: i, caption: null })),
    3: [0, 1, 2, 3, 4, 5].map((i) => ({ order: i, caption: null })),
  },
};

// DR-4: favorites seed for the "★ MES FAVORIS" quick-switch. Reuses the DR-1 creator account
// `dr1-camille-roux` (email camille.roux@seed.encre-et-plume.local, password `password123`) — the
// only real, loginable dev-seed account — rather than inventing a new one.
const FAVORITES = [
  { accountSlug: 'dr1-camille-roux', workSlug: 'lames-de-brume' },
  { accountSlug: 'dr1-camille-roux', workSlug: 'neon-sutra' },
  { accountSlug: 'dr1-camille-roux', workSlug: 'onibi' },
  { accountSlug: 'dr1-camille-roux', workSlug: 'dr2-le-murmure-des-cendres' },
];

// DR-11: reading-history/resume fixtures. Same demo account as FAVORITES (dr1-camille-roux, the
// only real loginable dev-seed account — see DR-4's backend-notes flag). One manga row (chapter 1
// of the free showcase manga, page 3/6) so QA can see "Reprendre la lecture" -> chapitre=1&page=3
// on the work page, and one roman row (chapter 1, page 1/2) for the prose fixture.
const READING_PROGRESS = [
  { accountSlug: 'dr1-camille-roux', workSlug: 'lames-de-brume', chapterNumber: 1, page: 3 },
  { accountSlug: 'dr1-camille-roux', workSlug: 'dr2-le-murmure-des-cendres', chapterNumber: 1, page: 1 },
];

// DR-8: "Ma liste" (WatchlistItem) fixtures — same demo account as FAVORITES/READING_PROGRESS
// (dr1-camille-roux). 4 real works so the "Ma liste" tab count is 4 (like the prototype).
// `lames-de-brume` already has DR-11 ReadingProgress (ch.1 p.3) -> "Reprendre · Ch. 1 / 12" + bar;
// `neon-sutra` has no progress -> "Pas commencé". List/likes are not required to be disjoint.
const WATCHLIST = [
  { accountSlug: 'dr1-camille-roux', workSlug: 'lames-de-brume' },
  { accountSlug: 'dr1-camille-roux', workSlug: 'onibi' },
  { accountSlug: 'dr1-camille-roux', workSlug: 'neon-sutra' },
  { accountSlug: 'dr1-camille-roux', workSlug: 'dr2-le-murmure-des-cendres' },
];

// DR-9: pre-active Reaction fixtures (chapter/illustration `like` — the two target types with no
// per-user table; work like/save reuse the already-seeded FAVORITES/WATCHLIST above). Same demo
// account (dr1-camille-roux) so QA can see the active->inactive path immediately, not just
// inactive->active. WORK_CHAPTERS/ILLUSTRATIONS likeCount above already include these rows.
// Additive: a couple of `save` reactions too, so /ma-liste's "Illustrations" tabs (liked + saved)
// are non-empty out of the box for QA (dr5-illus-2 is liked-only, dr5-illus-1/7 are saved).
const REACTIONS = [
  { accountSlug: 'dr1-camille-roux', targetType: 'chapter', workSlug: 'lames-de-brume', chapterNumber: 1, kind: 'like' },
  { accountSlug: 'dr1-camille-roux', targetType: 'illustration', illustrationId: FID['dr5-illus-1'], kind: 'like' },
  { accountSlug: 'dr1-camille-roux', targetType: 'illustration', illustrationId: FID['dr5-illus-2'], kind: 'like' },
  { accountSlug: 'dr1-camille-roux', targetType: 'illustration', illustrationId: FID['dr5-illus-1'], kind: 'save' },
  { accountSlug: 'dr1-camille-roux', targetType: 'illustration', illustrationId: FID['dr5-illus-7'], kind: 'save' },
];

// DR-3: 2 funding goals for the showcase manga (percentages exercise the progress bars).
const WORK_FUNDING_GOALS = {
  'lames-de-brume': [
    // MR-2: the current amount is computed from the work's active subscriptions (30 € / mois in the MR-1
    // seed below), so these three show 50 %, 75 % and a reached goal.
    { title: 'Impression papier', description: 'Un premier tirage du tome 1 pour les librairies partenaires.', targetCents: 6000, order: 0 },
    { title: 'Traduction anglaise', description: 'Faire traduire les cinq premiers chapitres.', targetCents: 4000, order: 1 },
    { title: 'Un chapitre bonus par mois', description: 'Des pages en plus, au rythme de la série.', targetCents: 2500, order: 2 },
  ],
};
// MR-2: profile-scope goals (support page of a creator).
const PROFILE_FUNDING_GOALS = {
  'dr1-yuki-moreau': [
    { title: 'Une tablette graphique pro', description: 'Pour dessiner plus vite et publier plus souvent.', targetCents: 5000, order: 0 },
  ],
};

// DR-3: reviews for the showcase manga (Histoire/Dessin sub-scores + aggregate + list).
const WORK_REVIEWS = {
  'lames-de-brume': [
    // MC-10: one review carries a real authorId (dr1-yuki-moreau) so the "mute" flow is exercisable in
    // dev + e2e; the other keeps authorId null (covers the null-author, never-filtered branch).
    { authorName: 'Yuki Moreau', authorSlug: 'dr1-yuki-moreau', storyRating: 5, artRating: 4, text: 'Une plume incroyable, hâte de lire la suite.' },
    { authorName: 'Hugo D.', storyRating: 4, artRating: 5, text: 'Le dessin est somptueux, chaque planche est un tableau.' },
  ],
};

// DR-2: "Actualités" concours card + "SÉLECTION ÉDITEUR" pick (namespaced dr2-* per DR-1's
// slug-collision note — QA fixtures from other stories reuse bare slugs).
const CONTESTS = [
  { id: FID['dr2-contest-1'], category: 'CONCOURS', title: 'Prix du jeune mangaka 2026', subtitle: 'Doté par un éditeur, clôture dans 30 j', ctaLabel: 'Participer', href: '/concours', active: true, endsAt: inDays(30), theme: 'Ombre et lumière', description: '<p>Un one-shot inédit, une illustration ou une œuvre déjà publiée : présentez votre meilleur travail sur le thème « Ombre et lumière ».</p>', rules: "<p>Une participation par personne, avec une œuvre ou une illustration déjà publiée sur la plateforme et dont vous êtes l'autrice ou l'auteur.</p><p>Les participations sont publiques dès leur envoi. Le jury et le public votent après la clôture des dépôts.</p><p>Le palmarès est annoncé sur la page du concours.</p>", publicVoting: true, publishedAt: inDays(-10), prizes: ["Contrat d'édition et 3 000 €", 'Mise en avant auprès des éditeurs et une tablette graphique', "Prix du public : une de l'accueil pendant un mois"] },
];
const EDITOR_PICKS = [
  { workSlug: 'encre-blanche', blurb: '« Encre Blanche » repéré par une maison partenaire', order: 0 },
];

// PUB-8: « Actualités ». Bodies are rich text, stored as the sanitizer's HTML (AD-8, src/richtext): a fresh seed needs no conversion.
// The first one links the seeded contest so the « Concours lié » sidebar has data; the last one is a
// draft that must never reach the public feed.
const NEWS_AUTHOR = { email: 'redaction@seed.encre-et-plume.local', displayName: 'Modération Encre & Plume', profileSlug: 'redaction-encre-et-plume' };
const ARTICLES = [
  {
    id: FID['pub8-article-1'], category: 'concours', daysAgo: 2, contestId: FID['dr2-contest-1'], readMinutes: 3,
    title: 'Prix du jeune mangaka 2026 : les dépôts sont ouverts',
    excerpt: 'Soumettez un one-shot inédit de 20 à 45 planches. La personne lauréate signe un contrat d\'édition avec une maison partenaire.',
    body: '<p><strong>Pour sa quatrième édition, le Prix du jeune mangaka récompense un talent émergent francophone.</strong></p><h2>Qui peut participer</h2><p>Toute personne majeure, seule ou en binôme Scénario et Dessin, avec un one-shot inédit de 20 à 45 planches, tous genres confondus.</p><blockquote><p>Une œuvre originale, complète et inédite.</p></blockquote><h2>Le calendrier</h2><ul><li>ouverture des dépôts le 20 juin</li><li>clôture le 20 juillet</li><li>annonce du palmarès le 15 septembre</li></ul><p>Le jury réunit des éditeurs et des artistes confirmés. <a href="/concours" rel="noopener noreferrer">Lire le règlement</a>.</p>',
  },
  {
    id: FID['pub8-article-2'], category: 'evenement', daysAgo: 5, readMinutes: 4,
    title: 'Live de sortie : « Lames de Brume » chapitre 2',
    excerpt: 'Vendredi à 18 h, Camille Roux et Yuki Moreau lèvent le voile sur le chapitre 2, en direct sur la plateforme.',
    body: "<p><strong>Vendredi à 18 h, Camille Roux et Yuki Moreau lèvent le voile sur le chapitre 2 de leur thriller à l'encre, en direct sur la plateforme.</strong></p><p>Après un prologue salué par la communauté, le duo revient avec « La rencontre », un chapitre charnière où Rin franchit enfin les portes du sanctuaire. Les artistes commenteront les planches en temps réel et répondront aux questions du lectorat.</p><blockquote><p>« On voulait que la pluie devienne un personnage à part entière. »</p></blockquote><h3>Et après</h3><p>Le live sera suivi d'une session de dédicaces numériques. Les personnes abonnées reçoivent une notification au lancement.</p>",
  },
  {
    id: FID['pub8-article-3'], category: 'a_chaud', daysAgo: 9, readMinutes: 2,
    title: '« Néon Sutra » dépasse les 8 000 j\'aime',
    excerpt: 'Le seinen cyberpunk franchit un cap et entre dans le top 3 de la semaine.',
    body: "<p><strong>« Néon Sutra » vient de dépasser les 8 000 j'aime, moins de trois mois après son premier chapitre.</strong></p><p>Le titre entre dans le top 3 de la semaine du <a href=\"/classement\" rel=\"noopener noreferrer\">classement</a>, porté par un bouche-à-oreille très fort sur les planches du chapitre 7.</p><hr /><p>Le prochain chapitre est annoncé pour la fin du mois.</p>",
  },
  {
    id: FID['pub8-article-4'], category: 'evenement', daysAgo: 20, readMinutes: 2,
    title: 'Atelier en ligne : réussir ses trames',
    excerpt: 'Un atelier de deux heures pour maîtriser les trames numériques, ouvert à toute la communauté.',
    body: "<p><strong>Deux heures pour maîtriser les trames numériques, du choix de la finesse à l'impression.</strong></p><ol><li>Choisir sa trame</li><li>Poser les ombres</li><li>Préparer l'export</li></ol><p>L'atelier est gratuit et ouvert à toute la communauté.</p>",
  },
  {
    id: FID['pub8-article-draft'], category: 'a_chaud', daysAgo: 0, status: 'draft', readMinutes: 1,
    title: 'Brouillon : annonce à venir',
    excerpt: 'Cet article n\'est pas publié.',
    body: "<p>Cet article n'est pas publié et ne doit jamais apparaître dans le fil public.</p>",
  },
  {
    // AD-8: a draft with a publication date (« Programmé »): the 10-minute sweep publishes it when the date comes.
    id: FID['ad8-article-scheduled'], category: 'evenement', daysAgo: 0, status: 'draft', scheduledInDays: 3, readMinutes: 1,
    title: 'Rencontre avec les éditeurs, le programme',
    excerpt: 'Le programme complet de la rencontre avec les maisons partenaires.',
    body: '<p>Le programme complet de la rencontre avec les <strong>maisons partenaires</strong> sera en ligne dans quelques jours.</p>',
  },
  {
    // AD-8: taken down by the rédaction; reads answer 404 until it is published again.
    id: FID['ad8-article-unpublished'], category: 'a_chaud', daysAgo: 30, status: 'unpublished', readMinutes: 1,
    title: 'Annonce retirée : erreur de date',
    excerpt: 'Cette annonce a été retirée en attendant une correction.',
    body: '<p>Cette annonce a été retirée en attendant une correction de la date.</p>',
  },
];

// "Sorties programmées" — countdowns match the prototype (dans 1/4/7/16 j, lines 460-463) as
// relative offsets from "now" so the seed stays correct whenever it's run.
// CS-7 made `(workId, number)` UNIQUE. A scheduled chapter must therefore take the NEXT free number
// of its work, never one an already-published chapter holds — lames-de-brume publishes 1…12 below,
// so its "Sortie programmée" is 13 (it was 2, which now collides and failed the whole seed).
// Seed-coherence pass: a scheduled release is the work's NEXT chapter, so its number is DERIVED
// from the chapters the work actually owns (`chaptersFor`). The old hardcoded numbers collided with
// them the moment the seed started creating the chapters it advertises (vertige claimed 12 chapters
// and "announced" chapter 3).
const SCHEDULED_CHAPTERS = [
  { workSlug: 'lames-de-brume', publishAt: inDays(1) },
  { workSlug: 'onibi', publishAt: inDays(4) },
  { workSlug: 'vertige', publishAt: inDays(7) },
  { workSlug: 'encre-blanche', publishAt: inDays(16) },
];

// Labels verbatim from prototype lines 413/415/417 (type tag rendered separately by the FE
// via ANNOUNCEMENT_LABEL — see packages/shared/src/home.ts + apps/web/lib/home.ts).
const ANNOUNCEMENTS = [
  { type: 'concours', label: '« Prix du jeune mangaka 2026 », clôture dans 30 j', href: '/concours', order: 0 },
  { type: 'a_chaud', label: "« Néon Sutra » dépasse les 8k j'aime", href: `/actualites/${FID['pub8-article-3']}`, order: 1 },
  { type: 'evenement', label: '« Lames de Brume » Ch.2 vendredi', href: `/actualites/${FID['pub8-article-2']}`, order: 2 },
];

// DR-5: gallery "Galerie" — 14 illustrations = the prototype's 2 feature/trending cards + 12 grid
// cards, verbatim titles/artists (plan §6). Categories are the canonical GALLERY_CATEGORY_KEYS
// (personnages/couvertures/decors/fanart/process) — plan §BE-2's chip-authoritative reconciliation,
// not the prototype's decorative per-card `data-illus-cat` labels. weeklyLikeDelta is set so the
// two feature-card items (Pluie de Néons, Onibi) hold the top-2 deltas -> getTrending() picks them.
// artistAccountSlug links to an existing seeded Account by profileSlug when one exists (only Yuki
// Moreau, the DR-1 creator fixture); every other artist is artistName-only (artistId: null),
// mirroring Review.authorId's nullable-author precedent — these are fictional gallery artists with
// no real Account row. publishedAt spread over the past ~70 days (relative inDays(-n)) so
// tri=nouveautes stays meaningful whenever the seed is re-run.
// Round 2: `genres` (fr labels, F-20 vocabulary — same convention as Work.genre/themes) tags each
// illustration for the genre[] facet. Cover art reuses its source work's genre (Pluie de
// Néons/Couverture · Néon Sutra -> Néon Sutra's Shōnen; Fan-art · Le Dernier Ronin -> its Seinen;
// Spectre d'avril -> Spectres d'Avril's Fantastique); the yokai-themed pieces get Yōkai/Fantastique;
// process/study sketches (Étude d'encre #7, Carnet d'encre · planche 12) carry no genre (empty array
// — a technique study isn't "about" a genre) to also demonstrate the empty-genres case.
// DR-6: description/hashtags/tools/license/width/height "stored at publish time" (illustration
// detail meta-block + "Détails" sidebar). Rich, prototype-verbatim values for the 4 Yuki Moreau
// pieces (the only real-Account artist -> "Plus de cet·te artiste" needs siblings); plausible
// per-piece values for the rest; dr5-illus-6 intentionally carries tools/license/width/height:null
// to exercise the null-fallback rendering (a rough process sketch with no recorded metadata yet).
const ILLUSTRATIONS = [
  // DR-9: likeCount includes the pre-active REACTIONS seed below (dr1-camille-roux already likes
  // this piece) — 12401, not 12400, so the counter isn't off-by-one on first toggle.
  { id: FID['dr5-illus-1'], title: 'Pluie de Néons', artistName: 'Yuki Moreau', artistAccountSlug: 'dr1-yuki-moreau', category: 'couvertures', genres: ['Shōnen', 'Aventure'], likeCount: 12401, weeklyLikeDelta: 900, publishAt: inDays(-8),
    description: "Encrage traditionnel rehaussé de trames numériques. Réalisée pour explorer l'ambiance pluvieuse et les reflets néon de la série : pinceau G, trames 60 lpi et quelques heures de patience.",
    hashtags: ['encre', 'noir', 'néon', 'pluie'], width: 2480, height: 3508, tools: 'Encre, CSP', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-2'], title: 'Onibi, esprit du feu', artistName: 'Inès Khelifi', category: 'personnages', genres: ['Yōkai', 'Fantastique'], likeCount: 9700, weeklyLikeDelta: 700, publishAt: inDays(-15),
    description: "Étude de personnage pour un esprit du feu inspiré du folklore japonais. La palette chaude tranche volontairement avec le reste de la série.",
    hashtags: ['yokai', 'feu', 'personnage'], width: 2000, height: 2800, tools: 'Procreate', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-3'], title: 'Lames de Brume, Ch.2', artistName: 'Yuki Moreau', artistAccountSlug: 'dr1-yuki-moreau', category: 'process', genres: ['Seinen'], likeCount: 3400, weeklyLikeDelta: 320, publishAt: inDays(-30),
    description: 'Planche de production du chapitre 2 : crayonné et encrage côte à côte pour montrer le processus complet.',
    hashtags: ['process', 'encrage', 'lamesdebrume'], width: 2100, height: 2970, tools: 'Encre, CSP', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-4'], title: 'Sanctuaire oublié', artistName: 'Hugo Da Silva', category: 'decors', genres: ['Fantastique', 'Horreur'], likeCount: 2100, weeklyLikeDelta: 180, publishAt: inDays(-45),
    description: 'Décor de sanctuaire abandonné, envahi par la végétation. Étude de lumière et de perspective.',
    hashtags: ['decor', 'sanctuaire', 'ambiance'], width: 3000, height: 2000, tools: 'Photoshop', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-5'], title: 'Rin, sous la pluie', artistName: 'Mira K.', category: 'personnages', genres: ['Drame'], likeCount: 5900, weeklyLikeDelta: 480, publishAt: inDays(-3),
    description: 'Portrait de Rin sous la pluie, un moment de calme avant la tempête.',
    hashtags: ['portrait', 'pluie', 'rin'], width: 2200, height: 3100, tools: 'Procreate', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-6'], title: "Étude d'encre #7", artistName: 'Yuki Moreau', artistAccountSlug: 'dr1-yuki-moreau', category: 'process', genres: [], likeCount: 1300, weeklyLikeDelta: 90, publishAt: inDays(-60),
    description: null, hashtags: [], width: null, height: null, tools: null, license: null },
  { id: FID['dr5-illus-7'], title: 'Couverture : Néon Sutra', artistName: 'Léa B.', category: 'couvertures', genres: ['Shōnen'], likeCount: 8100, weeklyLikeDelta: 610, publishAt: inDays(-1),
    description: "Couverture pour le tome 1 de Néon Sutra : jeu de contraste entre l'ombre du héros et les néons de la ville.",
    hashtags: ['couverture', 'neonsutra', 'ville'], width: 2480, height: 3508, tools: 'Encre, Photoshop', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-8'], title: "Masque de l'oni", artistName: 'Inès Khelifi', category: 'personnages', genres: ['Yōkai'], likeCount: 4600, weeklyLikeDelta: 380, publishAt: inDays(-20),
    description: "Étude de masque d'oni traditionnel, revisité avec une palette plus sombre.",
    hashtags: ['oni', 'masque', 'yokai'], width: 2000, height: 2600, tools: 'Procreate', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-9'], title: 'Ruelles de Kowloon', artistName: 'Hugo Da Silva', category: 'decors', genres: ['Cyberpunk'], likeCount: 2800, weeklyLikeDelta: 220, publishAt: inDays(-25),
    description: 'Décor inspiré de la Cité close de Kowloon : enchevêtrement de câbles, enseignes et linge suspendu.',
    hashtags: ['decor', 'cyberpunk', 'kowloon'], width: 3200, height: 2100, tools: 'Photoshop', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-10'], title: 'Fan-art : Le Dernier Ronin', artistName: 'Sasha N.', category: 'fanart', genres: ['Seinen'], likeCount: 6200, weeklyLikeDelta: 520, publishAt: inDays(-5),
    description: 'Fan-art réalisé en hommage à la série Le Dernier Ronin.', hashtags: ['fanart', 'ronin'], width: 2100, height: 2970, tools: 'Clip Studio Paint', license: '© Tous droits réservés (fan-art non commercial)' },
  { id: FID['dr5-illus-11'], title: "Carnet d'encre, planche 12", artistName: 'Yuki Moreau', artistAccountSlug: 'dr1-yuki-moreau', category: 'process', genres: [], likeCount: 980, weeklyLikeDelta: 60, publishAt: inDays(-70),
    description: 'Extrait du carnet de croquis : planche 12, étude de mouvement.',
    hashtags: ['carnet', 'croquis', 'process'], width: 1800, height: 2400, tools: 'Encre', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-12'], title: "Spectre d'avril", artistName: 'Camille D.', category: 'personnages', genres: ['Fantastique', 'Horreur'], likeCount: 3000, weeklyLikeDelta: 260, publishAt: inDays(-35),
    description: "Illustration d'un spectre errant, ambiance printanière inquiétante.",
    hashtags: ['spectre', 'fantastique'], width: 2000, height: 2800, tools: 'Procreate', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-13'], title: 'Geisha mécanique', artistName: 'Mira K.', category: 'personnages', genres: ['Steampunk'], likeCount: 7300, weeklyLikeDelta: 590, publishAt: inDays(-2),
    description: 'Geisha steampunk, rouages et kimono traditionnel réinventés.',
    hashtags: ['steampunk', 'geisha'], width: 2200, height: 3100, tools: 'Photoshop', license: '© Tous droits réservés' },
  { id: FID['dr5-illus-14'], title: 'Forêt de bambous', artistName: 'Léa B.', category: 'decors', genres: ['Aventure'], likeCount: 1900, weeklyLikeDelta: 150, publishAt: inDays(-50),
    description: 'Décor de forêt de bambous baignée de lumière. Étude de perspective et de profondeur.',
    hashtags: ['decor', 'bambous', 'foret'], width: 3000, height: 2000, tools: 'Photoshop', license: '© Tous droits réservés' },
  // DR-10: genres includes 'Érotique' (genres.json id 'erotica', plus18:true) — gives the
  // illustration 18+ hard-gate (hasPlus18Genre) a fixture, distinct from Onibi/Gore above (mature
  // but NOT plus18 — never blurred, only warning-tagged).
  { id: FID['dr10-illus-plus18'], title: 'Nuit close', artistName: 'Camille D.', category: 'personnages', genres: ['Érotique'], likeCount: 640, weeklyLikeDelta: 40, publishAt: inDays(-12),
    description: 'Illustration réservée aux adultes (18+). Fixture DR-10 pour le hard-gate illustration.',
    hashtags: ['mature'], width: 2000, height: 2800, tools: 'Procreate', license: '© Tous droits réservés' },
];

// Top artiste/scénariste du moment — also the (fictional) creative duo behind "Lames de Brume".
// DR-10: birthdate seeded as adult (isAdult:true) — dr1-camille-roux is the login-tested account
// (FAVORITES/READING_PROGRESS/WATCHLIST/REACTIONS above), so it must be age-cleared by default.
const CREATORS = [
  { email: 'yuki.moreau@seed.encre-et-plume.local', displayName: 'Yuki Moreau', slug: 'dr1-yuki-moreau', role: 'dessinateur', birthdate: new Date('1996-04-12'), country: 'FR', region: 'Auvergne-Rhône-Alpes', availability: 'ouvert', tags: ['Seinen', 'Encre dense'] },
  // MC-2: Camille is the login-tested suggestions viewer. Genre 'Seinen' + style 'Ambiances urbaines',
  // plus seeking prefs so Théo M. tops her suggestions with "même genre · rythme compatible".
  { email: 'camille.roux@seed.encre-et-plume.local', displayName: 'Camille Roux', slug: 'dr1-camille-roux', role: 'scenariste', birthdate: new Date('1994-09-03'), country: 'FR', region: 'Auvergne-Rhône-Alpes', availability: 'ouvert', tags: ['Seinen', 'Ambiances urbaines'], seekingProjectLength: 'projet long', seekingTargetRole: 'dessinateur·rice' },
];

// MC-1 "Trouver des partenaires" directory fixtures. Each seeds an Account+Profile (creator role) +
// 2 PortfolioItems. Tags mix F-20 genre labels (→ genreTags) and free style words (→ styleTags).
// Region/availability/genre variety gives every filter a discriminating fixture (plan B6).
const PARTNERS = [
  // MC-2: 'projet long' matches Camille's rhythm → Théo tops her suggestions (score 75, "même genre · rythme compatible").
  { email: 'theo.m@seed.encre-et-plume.local', displayName: 'Théo M.', slug: 'mc1-theo-m', role: 'dessinateur', country: 'FR', region: 'Auvergne-Rhône-Alpes', availability: 'disponible', tags: ['Seinen', 'Encre dense'], trendingScore: 90, seekingProjectLength: 'projet long' },
  { email: 'ines.k@seed.encre-et-plume.local', displayName: 'Inès K.', slug: 'mc1-ines-k', role: 'dessinateur', country: 'FR', region: 'Île-de-France', availability: 'ouvert', tags: ['Josei', 'Aquarelle'], trendingScore: 80 },
  { email: 'hugo.d@seed.encre-et-plume.local', displayName: 'Hugo D.', slug: 'mc1-hugo-d', role: 'dessinateur', country: 'FR', region: 'Bretagne', availability: 'ouvert', tags: ['Fantastique', 'Action'], trendingScore: 70 },
  { email: 'lea.b@seed.encre-et-plume.local', displayName: 'Léa B.', slug: 'mc1-lea-b', role: 'scenariste', country: 'FR', region: 'Occitanie', availability: 'disponible', tags: ['Seinen', 'Thriller', 'Dialogues ciselés'], trendingScore: 65 },
  // MC-2: shares Camille's style tag 'Ambiances urbaines' but no genre → style-only suggestion (score 25, "style proche de vos refs").
  { email: 'noe.p@seed.encre-et-plume.local', displayName: 'Noé P.', slug: 'mc1-noe-p', role: 'scenariste', country: 'FR', region: 'Provence-Alpes-Côte d\'Azur', availability: 'ouvert', tags: ['Romance', 'Comédie', 'Ambiances urbaines'], trendingScore: 60 },
  { email: 'sora.t@seed.encre-et-plume.local', displayName: 'Sora T.', slug: 'mc1-sora-t', role: 'dessinateur', country: 'JP', region: null, availability: 'ouvert', tags: ['Shōnen', 'Action', 'Ligne claire'], trendingScore: 55 },
  { email: 'marta.l@seed.encre-et-plume.local', displayName: 'Marta L.', slug: 'mc1-marta-l', role: 'dessinateur', country: 'ES', region: null, availability: 'indisponible', tags: ['Horreur', 'Lavis'], trendingScore: 50 },
  { email: 'diego.s@seed.encre-et-plume.local', displayName: 'Diego S.', slug: 'mc1-diego-s', role: 'scenariste', country: 'AR', region: null, availability: 'ouvert', tags: ['Aventure', 'SF'], trendingScore: 45 },
];

// MC-4 "Appels à projets" board rows (the prototype's three examples, full data) + a closed call
// and a call owned by the login-tested e2e account (dr1-camille-roux) for the "own call → no
// Candidater" and "closed → Clôturé" states. `authorSlug` (when set) resolves to the owner's
// Account id at seed time. Genres are GENRES ids (F-20); `tags` are the denormalized display chips.
// `createdAt` is EXPLICIT and spread a full minute apart (oldest first, array order) — `GET /calls`
// orders by `createdAt desc`, and relying on the implicit `now()` at insert time is non-deterministic
// (a fresh-seeded CI DB and a locally reseeded one can insert fast enough to tie or reorder). Fixed,
// minute-spaced timestamps make ordering identical on every fresh seed AND every reseed.
const inMinutes = (n) => new Date(Date.now() - 60 * 60 * 1000 + n * 60 * 1000);
const PROJECT_CALLS = [
  {
    title: '« Lames de Brume »', authorRole: 'scenariste', seekingRoles: ['dessinateur'], authorName: 'Camille R.',
    genres: ['seinen', 'thriller'], scope: '~120 planches', tags: ['Seinen', 'Thriller', '~120 planches'],
    description: "Un thriller urbain mélancolique. J'ai 6 chapitres écrits, je cherche un trait à l'encre dense pour porter l'ambiance pluvieuse.",
    closesAt: inDays(12), applicationCount: 0, status: 'open', createdAt: inMinutes(0),
  },
  {
    title: 'One-shot fantastique', authorRole: 'dessinateur', seekingRoles: ['scenariste'], authorName: 'Théo M.',
    genres: ['supernatural'], format: 'one_shot', tags: ['Fantastique', 'One-shot'],
    description: "J'ai le character design et l'univers d'un monde de brume. Il me manque l'histoire, je cherche une personne au scénario pour un one-shot de 40 pages.",
    closesAt: null, applicationCount: 5, status: 'open', createdAt: inMinutes(1),
  },
  {
    title: 'Comédie romantique', authorRole: 'scenariste', seekingRoles: ['dessinateur'], authorName: 'Maya L.',
    genres: ['josei', 'romance'], tags: ['Josei', 'Romance'],
    description: 'Série courte feel-good, trait rond et chaleureux souhaité. 8 chapitres prévus.',
    closesAt: inDays(20), applicationCount: 2, status: 'open', createdAt: inMinutes(2),
  },
  {
    // Closed call → renders "Clôturé", no "Candidater".
    title: 'Recueil horrifique', authorRole: 'dessinateur', seekingRoles: ['scenariste'], authorName: 'Marta L.',
    genres: ['horror'], format: 'one_shot', tags: ['Horreur', 'One-shot'],
    description: 'Anthologie de courtes histoires d’épouvante. Appel clos, merci à toutes et tous.',
    closesAt: inDays(-3), applicationCount: 9, status: 'closed', createdAt: inMinutes(3),
  },
  {
    // Owned by the login-tested account → viewer sees no "Candidater" on their own call.
    // Newest of the 5 (createdAt inMinutes(4)) — the /trouver preview band (limit=2, newest-first)
    // deterministically surfaces this one; trouver.spec.ts MC1-E9 asserts on it explicitly.
    title: 'Seinen urbain', authorRole: 'scenariste', seekingRoles: ['dessinateur'], authorName: 'Camille Roux', authorSlug: 'dr1-camille-roux',
    genres: ['seinen'], scope: '~90 planches', tags: ['Seinen', '~90 planches'],
    description: 'Récit choral dans un Lyon nocturne. Scénario prêt, je cherche une personne au dessin pour un partenariat au long cours.',
    closesAt: inDays(30), applicationCount: 0, status: 'open', createdAt: inMinutes(4),
  },
  // MC-6 "Mes candidatures": three calls the dedicated MC6_APPLICANT_ACCOUNT has applied to (one
  // per status; QA fix — was dr1-camille-roux, moved to stop racing mc5-apply-call.spec.ts's
  // camille mutations under parallel Playwright workers). Kept
  // deliberately OLDEST (inMinutes negative → bottom of the createdAt-desc board) so the /trouver
  // preview's newest-2 window is untouched, and ALL seekingRole:'scenariste' + non-seinen genres so
  // the appels.spec role/genre filter counts (dessinateur→3, seinen→2) stay valid. They DO grow the
  // default board total (status:'all') from 5 to 8 — appels.spec's total-count assertions are bumped
  // accordingly. Explicit ids so the applications below can reference them.
  {
    id: FID['mc6-call-fantastique'], title: 'Récit fantastique', authorRole: 'dessinateur', seekingRoles: ['scenariste'], authorName: 'Théo M.',
    genres: ['supernatural'], format: 'one_shot', tags: ['Fantastique', 'One-shot'],
    description: "Univers de brume et de spectres, character design prêt. Je cherche une personne au scénario pour lui donner une histoire.",
    closesAt: inDays(15), applicationCount: 1, status: 'open', createdAt: inMinutes(-1),
  },
  {
    id: FID['mc6-call-comedie'], title: 'Comédie douce-amère', authorRole: 'dessinateur', seekingRoles: ['scenariste'], authorName: 'Maya L.',
    genres: ['josei', 'romance'], tags: ['Josei', 'Romance'],
    description: 'Série courte feel-good, trait rond et chaleureux. Je cherche une plume pour porter les dialogues.',
    closesAt: inDays(22), applicationCount: 1, status: 'open', createdAt: inMinutes(-2),
  },
  {
    id: FID['mc6-call-aventure'], title: 'Aventure onirique', authorRole: 'dessinateur', seekingRoles: ['scenariste'], authorName: 'Sora K.',
    genres: ['adventure'], tags: ['Aventure'],
    description: 'Un voyage initiatique à travers des mondes flottants. Décors posés, il me manque le récit.',
    closesAt: inDays(28), applicationCount: 1, status: 'open', createdAt: inMinutes(-3),
  },
  // MC-7 "Mes appels à projets": one call OWNED by the login-tested MC7_OWNER_ACCOUNT with 3 received
  // applications (seeded below). authorSlug → the owner Account id so the account owns it. Kept OLDEST
  // (createdAt inMinutes(-4)) so the /trouver newest-2 preview window is untouched, and
  // seekingRoles:['scenariste'] + genre 'action' (non-seinen) so appels.spec's dessinateur→3 / seinen→2
  // filter counts stay valid. Grows the default board total (status:'all') by 1 — appels.spec bumped.
  {
    id: FID['mc7-call-nocturne'], title: 'Polar nocturne', authorSlug: 'mc7-appels-fixture', authorName: 'Testeur Appels (MC-7)',
    authorRole: 'dessinateur', seekingRoles: ['scenariste'], genres: ['action'], tags: ['Action'],
    description: 'Un polar urbain sous la pluie. Décors et personnages posés, il me manque la plume.',
    closesAt: inDays(25), applicationCount: 3, status: 'open', createdAt: inMinutes(-4),
  },
  // MC-7 round 3: a SECOND call owned by MC7_OWNER_ACCOUNT, older than nocturne (so nocturne stays
  // the selector's default selection — round-2 E1 assertions untouched) and with exactly one PENDING
  // application (F7: a call needs ≥1 application to appear in the MC-7 selector at all). Zero
  // accepted applications ⇒ safe to edit/delete without hitting the accepted-applicant 409 guard —
  // this is the fixture the round-3 edit/delete e2e (E10/E11) exercises. genre 'action' (same
  // no-filter-ripple choice as nocturne). Grows the default board total (status:'all') by a further 1.
  {
    id: FID['mc7-call-brouillon'], title: "Brouillon d'été", authorSlug: 'mc7-appels-fixture', authorName: 'Testeur Appels (MC-7)',
    authorRole: 'dessinateur', seekingRoles: ['scenariste'], genres: ['action'], tags: ['Action'],
    description: 'Idée encore en chantier : un carnet de voyage estival, il me manque la plume pour le texte.',
    closesAt: inDays(20), applicationCount: 1, status: 'open', createdAt: inMinutes(-10),
  },
];

// MC-6: the dedicated MC6_APPLICANT_ACCOUNT's own applications, one per status, to the three
// mc6-call-* calls above.
// Statuses are seeded directly (MC-7's accept/reject PATCH doesn't exist yet). Distinct createdAt
// (newest-first: pending → accepted → rejected) so the "Mes candidatures" order is assertable.
const MY_APPLICATIONS = [
  { callId: FID['mc6-call-fantastique'], status: 'pending', createdAt: inDays(-2) },
  { callId: FID['mc6-call-comedie'], status: 'accepted', createdAt: inDays(-5) },
  { callId: FID['mc6-call-aventure'], status: 'rejected', createdAt: inDays(-9) },
];

// MC-3 (CS-1 seam): the sender's projects for the invite modal picker (prototype fixtures).
// CS-12: slug (CS-2 workspace address), step (current production step) and nextReleaseAt (next
// release) match the prototype "Mes projets" cards. CS-2/CS-5 will own writing step; CS-9 nextReleaseAt.
const PROJECTS = [
  { id: FID['mc3-proj-lames-de-brume'], title: 'Lames de Brume', kind: 'Manga', genre: 'Seinen', status: 'en cours', slug: 'lames-de-brume', step: 'encrage Ch.1', nextReleaseAt: inDays(11) },
  { id: FID['mc3-proj-spectres-avril'], title: "Spectres d'Avril", kind: 'Manga', genre: 'Fantastique', status: 'en révision', slug: 'spectres-davril', step: 'corrections (2 notes)', nextReleaseAt: inDays(14) },
];

// RETIRED FIXTURE — « Carnet d'encre » used to be seeded here as a `Project` with kind
// 'Illustration(s)'. That is not a representable thing: a `Project` row IS a manga/roman (see
// projects.service `legacyPicker`: "illustrations/collections are separate models"), so the fake row
// gave a collection a slug, a workspace and an openable KANBAN — a board of chapters and planches for
// something that has neither. Illustration collections are Works with format 'Illustration(s)'
// (DR-12, « Carnet d'Encre » below); the CS-12 dashboard lists them via `collections.getMine` and
// routes them to /collection/:id/gerer. The row is deleted on seed so existing DBs converge.
const RETIRED_PROJECT_SLUGS = ['carnet-encre'];

// Seed-coherence pass: « Spectres d'Avril » existed TWICE — the published DR work `spectres-davril`
// and a second, near-identically-slugged `spectres-avril` Work created by the MC-3 project fixture.
// The project now reuses the published work (as `lames-de-brume` already did); this converges DBs
// seeded before the change by removing the leftover duplicate.
const DUPLICATE_WORK_SLUGS = ['spectres-avril'];

// MR-1 « Paliers & récompenses ». Tier names are gender-neutral (the prototype's « Lecteur·rice » /
// « Apprenti·e » become « Lecture » / « Apprentissage », CLAUDE.md inclusive-writing rule). `id`s use
// fixture group 18. The project tiers belong to « Lames de Brume » (owner Camille Roux); the profile
// tiers to Yuki Moreau's own page.
const SUPPORT_TIERS = [
  { id: '00000000-0000-7000-8000-000000001801', scope: 'project', target: 'lames-de-brume', order: 0, name: 'Lecture', priceCents: 300, popular: false,
    perks: ['Les chapitres 48 h avant tout le monde', "Le fil d'actualité réservé"] },
  { id: '00000000-0000-7000-8000-000000001802', scope: 'project', target: 'lames-de-brume', order: 1, name: 'Apprentissage', priceCents: 600, popular: false,
    perks: ['Tout le palier Lecture', 'Les planches de travail et les storyboards', "Un fond d'écran chaque mois"] },
  { id: '00000000-0000-7000-8000-000000001803', scope: 'project', target: 'lames-de-brume', order: 2, name: 'Mécène', priceCents: 1200, popular: true,
    perks: ['Tout le palier Apprentissage', 'Votre nom au générique de chaque chapitre', "Un vote sur les choix d'histoire"] },
  { id: '00000000-0000-7000-8000-000000001804', scope: 'project', target: 'lames-de-brume', order: 3, name: 'Atelier', priceCents: 2500, popular: false,
    perks: ['Tout le palier Mécène', 'Un croquis dédicacé chaque mois', "Les lives en direct de l'atelier"] },
  { id: '00000000-0000-7000-8000-000000001805', scope: 'profile', target: 'dr1-yuki-moreau', order: 0, name: 'Soutien', priceCents: 300, popular: false,
    perks: ['Le fil privé', 'Les coulisses et les travaux en cours'] },
  { id: '00000000-0000-7000-8000-000000001806', scope: 'profile', target: 'dr1-yuki-moreau', order: 1, name: 'Atelier', priceCents: 800, popular: true,
    perks: ['Le croquis du mois en haute définition', 'Mes brosses et mes timelapses', 'Un vote sur les prochains dessins'] },
  { id: '00000000-0000-7000-8000-000000001807', scope: 'profile', target: 'dr1-yuki-moreau', order: 2, name: 'Mécène', priceCents: 1500, popular: false,
    perks: ['Tout le palier Atelier', 'Une petite commande chaque mois', 'Votre nom au générique de mes œuvres'] },
];
// Supporters of « Lames de Brume » (and one of Yuki Moreau's page), each with their latest paid month in
// the earnings ledger against the split in force (Camille Roux 100 %, Yuki 100 % on her page), so
// subscriber counts and MR-5's revenue agree. MR-4 adds the roster's other cases: long-time supporters,
// a renewal the bank refused (past_due, « À risque : paiement échoué »), a cancel whose paid month still
// runs (« À risque ») and one that ended ten days ago (the 30-day churn), plus a downgrade scheduled for
// the next renewal (`nextTierId`: Atelier until the period end, then Mécène). The past_due row survives the
// fake's renewal job (it renews `active` rows only). `periodEndInDays` defaults to the first month.
// MR-5: every paid month is in the ledger (the first charge, then one renewal every 30 days up to the latest
// paid month), so « Revenus » draws a real monthly series; Théo started at « Apprentissage » and upgraded
// to « Mécène » two days ago (`upgradedFrom`: the first month's tier, and the proration of the change).
const SUPPORT_SUBSCRIPTIONS = [
  { id: '00000000-0000-7000-8000-000000001811', supporterSlug: 'mc1-theo-m', tierId: '00000000-0000-7000-8000-000000001803', startedDaysAgo: 20,
    upgradedFrom: { tierId: '00000000-0000-7000-8000-000000001802', daysAgo: 2 } },
  { id: '00000000-0000-7000-8000-000000001812', supporterSlug: 'mc1-ines-k', tierId: '00000000-0000-7000-8000-000000001802', startedDaysAgo: 12 },
  { id: '00000000-0000-7000-8000-000000001813', supporterSlug: 'mc1-hugo-d', tierId: '00000000-0000-7000-8000-000000001803', startedDaysAgo: 5 },
  { id: '00000000-0000-7000-8000-000000001814', supporterSlug: 'mc1-lea-b', tierId: '00000000-0000-7000-8000-000000001804', startedDaysAgo: 426, periodEndInDays: 10, nextTierId: '00000000-0000-7000-8000-000000001803' },
  { id: '00000000-0000-7000-8000-000000001815', supporterSlug: 'mc1-noe-p', tierId: '00000000-0000-7000-8000-000000001801', startedDaysAgo: 150, periodEndInDays: 18 },
  { id: '00000000-0000-7000-8000-000000001816', supporterSlug: 'mc1-diego-s', tierId: '00000000-0000-7000-8000-000000001802', startedDaysAgo: 335, periodEndInDays: -1, status: 'past_due' },
  { id: '00000000-0000-7000-8000-000000001817', supporterSlug: 'mc1-sora-t', tierId: '00000000-0000-7000-8000-000000001803', startedDaysAgo: 270, periodEndInDays: 8, status: 'cancelled', cancelledDaysAgo: 3 },
  { id: '00000000-0000-7000-8000-000000001818', supporterSlug: 'mc1-marta-l', tierId: '00000000-0000-7000-8000-000000001801', startedDaysAgo: 200, periodEndInDays: -10, status: 'cancelled', cancelledDaysAgo: 40 },
  { id: '00000000-0000-7000-8000-000000001819', supporterSlug: 'mc1-theo-m', tierId: '00000000-0000-7000-8000-000000001806', startedDaysAgo: 60, periodEndInDays: 25 },
];

// MR-3 « Soutien libre »: paid one-off donations, each with its Earning against the split in force (Camille
// Roux 100 % on « Lames de Brume », Yuki Moreau 100 % on her profile), so the « Dons » tab and MR-5 agree.
// No emoji in the messages (the prototype's ☕ / 🙌 are dropped, CLAUDE.md).
const DONATIONS = [
  { id: '00000000-0000-7000-8000-000000001821', donorSlug: 'mc1-lea-b', scope: 'project', target: 'lames-de-brume', amountCents: 2000, hoursAgo: 5,
    message: 'La planche de la pluie au chapitre 2 est sublime, continue !' },
  { id: '00000000-0000-7000-8000-000000001822', donorSlug: 'mc1-noe-p', scope: 'project', target: 'lames-de-brume', amountCents: 5000, hoursAgo: 26, thanked: true,
    message: "Pour un café et beaucoup d'encre." },
  { id: '00000000-0000-7000-8000-000000001823', donorSlug: 'mc1-diego-s', scope: 'project', target: 'lames-de-brume', amountCents: 800, hoursAgo: 50,
    message: 'Hâte du prochain chapitre !' },
  { id: '00000000-0000-7000-8000-000000001824', donorSlug: 'mc1-sora-t', scope: 'project', target: 'lames-de-brume', amountCents: 1500, hoursAgo: 74,
    message: "Merci pour le making-of, c'est passionnant." },
  { id: '00000000-0000-7000-8000-000000001825', donorSlug: 'mc1-marta-l', scope: 'profile', target: 'dr1-yuki-moreau', amountCents: 1000, hoursAgo: 98,
    message: "Tes timelapses m'aident à progresser, merci !" },
  { id: '00000000-0000-7000-8000-000000001826', donorSlug: 'mc1-theo-m', scope: 'profile', target: 'dr1-yuki-moreau', amountCents: 500, hoursAgo: 220, message: null },
];

// MC-2: a loginable creator with an EMPTY tag/genre profile — exercises the minimum-data guard
// (GET /matches/suggestions → { items: [], incompleteProfile: true }, "Complétez votre profil…").
const MC2_SPARSE_ACCOUNT = {
  email: 'mc2.sansprofil@seed.encre-et-plume.local',
  displayName: 'Sans Profil (MC-2)',
  slug: 'mc2-sans-profil',
  role: 'dessinateur',
};

// DR-10: a real, loginable minor test account (password `password123`, like dr1-camille-roux) —
// isAdult:false so QA/e2e can exercise the "logged-in minor" 403/refusal branch of the age gate
// without inventing a new login helper. No creator profile/role: a plain reader account.
const MINOR_ACCOUNT = {
  email: 'minor.testeur@seed.encre-et-plume.local',
  displayName: 'Compte Mineur (test)',
  slug: 'dr10-minor-testeur',
  birthdate: new Date(new Date().getFullYear() - 12, 0, 1), // ~12 years old, always a minor
};

// MC-6: a dedicated login-tested account for "Mes candidatures" e2e (mc6-mes-candidatures.spec.ts).
// QA fix: this used to reuse dr1-camille-roux, but camille is ALSO mc5-apply-call.spec.ts's dedicated
// account (it applies to "One-shot fantastique" there) — when Playwright runs spec files in parallel
// workers (CI default), both specs mutated/read camille's application list concurrently, racing the
// mc6 exact-count assertions ("Toutes · 3" etc.). Standalone (not in PARTNERS/CREATORS — those feed
// directory-listing count assertions in trouver.spec.ts) so adding it can't perturb other suites.
const MC6_APPLICANT_ACCOUNT = {
  email: 'candidatures.mc6@seed.encre-et-plume.local',
  displayName: 'Testeuse Candidatures (MC-6)',
  slug: 'mc6-candidatures-fixture',
  role: 'scenariste',
};

// MC-7: a dedicated login-tested call OWNER for "Mes appels à projets" e2e
// (mc7-candidatures-recues.spec.ts). Standalone (NOT in PARTNERS/CREATORS — those feed directory
// count assertions) so it can't perturb other suites. Owns one call (mc7-call-nocturne) that three
// scénariste seed accounts have applied to; the spec logs in as this account and accepts/rejects.
const MC7_OWNER_ACCOUNT = {
  email: 'appels.mc7@seed.encre-et-plume.local',
  displayName: 'Testeur Appels (MC-7)',
  slug: 'mc7-appels-fixture',
  role: 'dessinateur',
};

// MC-7: the three applications received on mc7-call-nocturne, from existing scénariste seed accounts
// (distinct applicants — @@unique([callId, applicantId])). Statuses seeded directly; the accept/reject
// e2e mutates two of them (the seed wipe resets on every reseed → repeatable). Distinct createdAt so
// the newest-first row order is assertable.
const MC7_RECEIVED = [
  { callId: FID['mc7-call-nocturne'], applicantSlug: 'mc1-lea-b', status: 'pending', createdAt: inDays(-1),
    message: "Vos ambiances nocturnes collent à mon écriture : 6 chapitres d'un polar lyonnais déjà maquettés." },
  { callId: FID['mc7-call-nocturne'], applicantSlug: 'mc1-noe-p', status: 'pending', createdAt: inDays(-3), message: '' },
  { callId: FID['mc7-call-nocturne'], applicantSlug: 'mc1-diego-s', status: 'rejected', createdAt: inDays(-6),
    message: "Un pitch SF à tiroirs, si le polar peut glisser vers l'anticipation." },
  // MC-7 round 3: the one pending application on mc7-call-brouillon (F7 — a zero-application call
  // never appears in the MC-7 selector). Diego reused as the applicant: he's already an MC-7 seed
  // account with a portfolio, and grepped confirmed no e2e spec asserts his own "Mes candidatures"
  // count anywhere, so a second application under his name can't perturb another suite.
  { callId: FID['mc7-call-brouillon'], applicantSlug: 'mc1-diego-s', status: 'pending', createdAt: inDays(-2),
    message: 'Un carnet illustré, je peux poser le texte de voyage qui va avec.' },
];

// MC-8 "Contacts & connexions": a dedicated login-tested account for the e2e (mc8-contacts.spec.ts).
// Standalone (NOT in PARTNERS/CREATORS — those feed directory count assertions). Its connections reuse
// existing MC-1 partner creators so no extra accounts are minted.
const MC8_ACCOUNT = {
  email: 'contacts.mc8@seed.encre-et-plume.local',
  displayName: 'Camille R.',
  slug: 'mc8-contacts-fixture',
  role: 'scenariste',
  city: 'Paris',
};

// MC-8 fixtures keyed by the OTHER party's partner slug:
//  - 2 accepted → the Contacts tab shows 2 rows.
//  - 2 pending incoming (from → MC8_ACCOUNT) → the Demandes badge shows [2].
const MC8_ACCEPTED = ['mc1-lea-b', 'mc1-hugo-d'];
const MC8_PENDING_FROM = [
  { slug: 'mc1-noe-p', context: 'souhaite se connecter' },
  { slug: 'mc1-diego-s', context: 'souhaite se connecter' },
];

async function main() {
  const hash = bcrypt.hashSync('password123', 10);

  // F-13: publish the four legal documents (cgu / privacy / mentions / charte) from `legal/*.md`.
  // Upsert on the (kind, version) unique key so re-running picks up an edit to the markdown without
  // needing a version bump; bumping LEGAL_VERSION publishes a new row and triggers CGU re-consent.
  for (const doc of loadLegalDocuments()) {
    await prisma.legalDocument.upsert({
      where: { kind_version: { kind: doc.kind, version: doc.version } },
      create: doc,
      update: { content: doc.content },
    });
  }

  // F-13: current published cgu/privacy versions (published just above) — used
  // below to give every loginable seed account a ConsentRecord so needsCguReconsent === false. Without
  // this, a fresh DB leaves the CguReconsentModal's full-viewport backdrop mounted after login, which
  // blocks every click in e2e (mirrors the same guard already in e2e-seed.js).
  const cguDoc = await prisma.legalDocument.findFirst({ where: { kind: 'cgu' }, orderBy: { publishedAt: 'desc' } });
  const privacyDoc = await prisma.legalDocument.findFirst({ where: { kind: 'privacy' }, orderBy: { publishedAt: 'desc' } });
  async function ensureConsent(accountId) {
    for (const [kind, doc] of [['cgu', cguDoc], ['privacy', privacyDoc]]) {
      if (!doc) continue;
      const existing = await prisma.consentRecord.findFirst({ where: { accountId, document: kind, version: doc.version } });
      if (!existing) await prisma.consentRecord.create({ data: { accountId, document: kind, version: doc.version } });
    }
  }

  for (const w of WORKS) {
    const work = await prisma.work.upsert({ where: { slug: w.slug }, create: w, update: w });

    const chapter = SCHEDULED_CHAPTERS.find((c) => c.workSlug === w.slug);
    if (chapter) {
      // Clear + recreate so reseeding doesn't accumulate duplicate scheduled chapters.
      // Clear dependent ReadingProgress/Reaction rows first (same guard as the published-chapter
      // block below) — without it the deleteMany 500s on ReadingProgress_chapterId_fkey once any
      // account has opened a scheduled chapter on a re-run over an existing DB.
      const staleScheduled = await prisma.chapter.findMany({ where: { workId: work.id, status: 'scheduled' }, select: { id: true } });
      if (staleScheduled.length) {
        const ids = staleScheduled.map((c) => c.id);
        await prisma.readingProgress.deleteMany({ where: { chapterId: { in: ids } } });
        await prisma.reaction.deleteMany({ where: { targetType: 'chapter', targetId: { in: ids } } });
      }
      await prisma.chapter.deleteMany({ where: { workId: work.id, status: 'scheduled' } });
      await prisma.chapter.create({
        data: { workId: work.id, number: chaptersFor(w).length + 1, status: 'scheduled', publishAt: chapter.publishAt },
      });
    }
  }

  await prisma.announcement.deleteMany({});
  for (const a of ANNOUNCEMENTS) {
    await prisma.announcement.create({ data: a });
  }

  for (const c of CONTESTS) {
    await prisma.contest.upsert({ where: { id: c.id }, create: c, update: c });
  }

  {
    const author = await prisma.account.upsert({
      where: { email: NEWS_AUTHOR.email },
      create: { ...NEWS_AUTHOR, passwordHash: hash, role: 'maintainer', birthdate: new Date('1990-01-01'), emailVerifiedAt: new Date() },
      update: { displayName: NEWS_AUTHOR.displayName },
    });
    for (const { daysAgo, status = 'published', scheduledInDays, ...a } of ARTICLES) {
      const data = {
        ...a, status, authorId: author.id, contestId: a.contestId ?? null,
        publishedAt: status === 'published' || status === 'unpublished' ? inDays(-daysAgo) : null,
        scheduledAt: scheduledInDays ? inDays(scheduledInDays) : null,
      };
      await prisma.article.upsert({ where: { id: a.id }, create: data, update: data });
    }
  }

  for (const p of EDITOR_PICKS) {
    const work = await prisma.work.findUnique({ where: { slug: p.workSlug } });
    if (!work) continue;
    // Clear + recreate so reseeding doesn't accumulate duplicate picks for the same work.
    await prisma.editorPick.deleteMany({ where: { workId: work.id, editorId: null } }); // platform picks only: an editor's vitrine is theirs
    await prisma.editorPick.create({ data: { workId: work.id, blurb: p.blurb, order: p.order } });
  }

  for (const c of CREATORS) {
    const account = await prisma.account.upsert({
      where: { email: c.email },
      // emailVerifiedAt must be set at creation (F-11 blocks login otherwise) — a genuinely fresh
      // DB hits this `create` branch and camille.roux (the login-tested e2e fixture) was otherwise
      // stuck unverified, 403-ing every login and stalling every e2e spec that signs in as her.
      create: { email: c.email, displayName: c.displayName, passwordHash: hash, profileSlug: c.slug, role: 'utilisateur', birthdate: c.birthdate, emailVerifiedAt: new Date() },
      update: { displayName: c.displayName, profileSlug: c.slug, birthdate: c.birthdate },
    });
    await ensureConsent(account.id);
    // DR-3: city 'Lyon' matches the prototype's "Scénariste · Lyon" / "Dessinateur · Lyon" sidebar rows.
    // MC-1: country/region/availability/tags so these creators also appear in the partner directory.
    const creatorProfile = { accountId: account.id, creatorRoles: [c.role], trendingScore: 100, city: 'Lyon', country: c.country, region: c.region, availability: c.availability, tags: c.tags, seekingProjectLength: c.seekingProjectLength ?? null, seekingTargetRole: c.seekingTargetRole ?? null };
    await prisma.profile.upsert({
      where: { accountId: account.id },
      create: creatorProfile,
      update: creatorProfile,
    });
  }

  // MC-5: the login-tested e2e account (dr1-camille-roux) applies to a call via the portfolio path,
  // so ensure she has 2 selectable PortfolioItems. Clear + recreate so reseeding never duplicates.
  {
    const acc = await prisma.account.findUnique({ where: { profileSlug: 'dr1-camille-roux' }, select: { id: true } });
    const prof = acc && (await prisma.profile.findUnique({ where: { accountId: acc.id }, select: { id: true } }));
    if (prof) {
      await prisma.portfolioItem.deleteMany({ where: { profileId: prof.id } });
      for (let i = 0; i < 2; i++) {
        await prisma.portfolioItem.create({
          data: { profileId: prof.id, image: `https://example.com/portfolio/dr1-camille-roux-${i}.jpg`, caption: `Échantillon ${i + 1}`, order: i },
        });
      }
    }
  }

  // MC-6: dedicated "Mes candidatures" e2e account (see MC6_APPLICANT_ACCOUNT comment above for why
  // it's not dr1-camille-roux) + 2 PortfolioItems (same pattern as camille's above, needed for the
  // apply modal's portfolio-pick path in mc6-mes-candidatures.spec.ts's reapply test). Must run
  // before the MC-6 applications block below, which looks this account up.
  {
    const account = await prisma.account.upsert({
      where: { email: MC6_APPLICANT_ACCOUNT.email },
      create: { email: MC6_APPLICANT_ACCOUNT.email, displayName: MC6_APPLICANT_ACCOUNT.displayName, passwordHash: hash, profileSlug: MC6_APPLICANT_ACCOUNT.slug, role: 'utilisateur', emailVerifiedAt: new Date() },
      update: { displayName: MC6_APPLICANT_ACCOUNT.displayName, profileSlug: MC6_APPLICANT_ACCOUNT.slug, emailVerifiedAt: new Date() },
    });
    await ensureConsent(account.id);
    const profileData = { accountId: account.id, creatorRoles: [MC6_APPLICANT_ACCOUNT.role] };
    const profile = await prisma.profile.upsert({ where: { accountId: account.id }, create: profileData, update: profileData });
    await prisma.portfolioItem.deleteMany({ where: { profileId: profile.id } });
    for (let i = 0; i < 2; i++) {
      await prisma.portfolioItem.create({
        data: { profileId: profile.id, image: `https://example.com/portfolio/${MC6_APPLICANT_ACCOUNT.slug}-${i}.jpg`, caption: `Échantillon ${i + 1}`, order: i },
      });
    }
  }

  // MC-7: dedicated login-tested call OWNER for "Mes appels à projets" e2e. Must run before the
  // PROJECT_CALLS loop below, which resolves mc7-call-nocturne's authorSlug → this account's id.
  {
    const account = await prisma.account.upsert({
      where: { email: MC7_OWNER_ACCOUNT.email },
      create: { email: MC7_OWNER_ACCOUNT.email, displayName: MC7_OWNER_ACCOUNT.displayName, passwordHash: hash, profileSlug: MC7_OWNER_ACCOUNT.slug, role: 'utilisateur', emailVerifiedAt: new Date() },
      update: { displayName: MC7_OWNER_ACCOUNT.displayName, profileSlug: MC7_OWNER_ACCOUNT.slug, emailVerifiedAt: new Date() },
    });
    await ensureConsent(account.id);
    const profileData = { accountId: account.id, creatorRoles: [MC7_OWNER_ACCOUNT.role] };
    await prisma.profile.upsert({ where: { accountId: account.id }, create: profileData, update: profileData });
  }

  // MC-1: partner-directory creator fixtures (Account + Profile + 2 PortfolioItems each).
  for (const p of PARTNERS) {
    const account = await prisma.account.upsert({
      where: { email: p.email },
      create: { email: p.email, displayName: p.displayName, passwordHash: hash, profileSlug: p.slug, role: 'utilisateur', emailVerifiedAt: new Date() },
      update: { displayName: p.displayName, profileSlug: p.slug },
    });
    await ensureConsent(account.id);
    const profileData = { accountId: account.id, creatorRoles: [p.role], trendingScore: p.trendingScore, country: p.country, region: p.region, availability: p.availability, tags: p.tags, seekingProjectLength: p.seekingProjectLength ?? null };
    const profile = await prisma.profile.upsert({
      where: { accountId: account.id },
      create: profileData,
      update: profileData,
    });
    // Clear + recreate 2 ordered portfolio thumbs so reseeding never accumulates duplicates.
    await prisma.portfolioItem.deleteMany({ where: { profileId: profile.id } });
    for (let i = 0; i < 2; i++) {
      await prisma.portfolioItem.create({
        data: { profileId: profile.id, image: `https://example.com/portfolio/${p.slug}-${i}.jpg`, order: i },
      });
    }
  }

  // MC-4: "Appels à projets" board rows. deleteMany + create (like ANNOUNCEMENTS) — no natural key.
  // `authorSlug` resolves to the owner's Account id so the login account owns one call.
  // MC-5: applications FK-reference calls (onDelete: Restrict), so wipe them first — this also resets
  // applicationCount to the fixture values below, keeping the MC-5 apply e2e repeatable across reseeds.
  // Optional-chained: the Application model ships with MC-5; older checkouts/CI clients lack it.
  // MC-4X: ApplicationAsset cascades on application delete; ProjectCallAsset cascades on call delete.
  // The explicit projectCallAsset.deleteMany is a no-op safety (Cascade covers it).
  // F-5: notifications reference applications/calls by opaque refId (no FK), so wiping applications
  // here would orphan every "someone applied to your call" notification. The seed creates zero
  // notifications, so a full reset is safe and keeps reseed idempotent — without it, runtime/e2e
  // application notifications pile up across reseeds (owners saw phantom "applied" notifications with
  // nothing in their received list).
  await prisma.notification?.deleteMany({});
  await prisma.application?.deleteMany({});
  await prisma.projectCallAsset?.deleteMany({});
  await prisma.projectCall.deleteMany({});
  for (const call of PROJECT_CALLS) {
    // MC-4X §8: fixtures still declare authorRole + seekingRoles; derive authorRoles[] + 1 seat each.
    const { authorSlug, authorRole, ...data } = call;
    data.authorRoles = [authorRole];
    data.seats = Object.fromEntries((data.seekingRoles || []).map((r) => [r, 1]));
    if (authorSlug) {
      const owner = await prisma.account.findUnique({ where: { profileSlug: authorSlug }, select: { id: true } });
      data.authorId = owner?.id ?? null;
    }
    await prisma.projectCall.create({ data });
  }

  // MC-6: seed the dedicated MC6_APPLICANT_ACCOUNT's own applications (one per status) to the
  // mc6-call-* calls. Runs after her PortfolioItems exist (block above) — reuse her first one as
  // the denormalized sampleUrl. QA fix: moved off dr1-camille-roux (see MC6_APPLICANT_ACCOUNT
  // comment) to stop racing mc5-apply-call.spec.ts's camille mutations under parallel workers.
  {
    const applicant = await prisma.account.findUnique({ where: { profileSlug: MC6_APPLICANT_ACCOUNT.slug }, select: { id: true } });
    const profile = applicant && (await prisma.profile.findUnique({ where: { accountId: applicant.id }, select: { id: true } }));
    const sample = profile && (await prisma.portfolioItem.findFirst({ where: { profileId: profile.id }, orderBy: { order: 'asc' }, select: { id: true, image: true } }));
    if (applicant && sample) {
      for (const app of MY_APPLICATIONS) {
        // MC-4X: the sample now lives in ApplicationAsset (position 0); sampleUrl stays denormalized.
        await prisma.application.create({
          data: {
            callId: app.callId,
            applicantId: applicant.id,
            sampleUrl: sample.image,
            message: '',
            status: app.status,
            createdAt: app.createdAt,
            assets: {
              create: [{ portfolioItemId: sample.id, url: sample.image, kind: 'image', position: 0 }],
            },
          },
        });
      }
    }
  }

  // MC-7: seed the applications RECEIVED on the owner's calls (mc7-call-nocturne + round-3's
  // mc7-call-brouillon). Each applicant is an existing scénariste seed account with PortfolioItems
  // (created above); reuse its first one as the sample (position 0). appliedAs = 'scenariste' (both
  // calls' seekingRole).
  for (const app of MC7_RECEIVED) {
    const applicant = await prisma.account.findUnique({ where: { profileSlug: app.applicantSlug }, select: { id: true } });
    const profile = applicant && (await prisma.profile.findUnique({ where: { accountId: applicant.id }, select: { id: true } }));
    const sample = profile && (await prisma.portfolioItem.findFirst({ where: { profileId: profile.id }, orderBy: { order: 'asc' }, select: { id: true, image: true } }));
    if (applicant && sample) {
      await prisma.application.create({
        data: {
          callId: app.callId,
          applicantId: applicant.id,
          sampleUrl: sample.image,
          message: app.message,
          status: app.status,
          appliedAs: 'scenariste',
          createdAt: app.createdAt,
          assets: {
            create: [{ portfolioItemId: sample.id, url: sample.image, kind: 'image', position: 0 }],
          },
        },
      });
    }
  }

  // MC-8: the login-tested "Contacts & connexions" account + its network. Runs after PARTNERS (its
  // connections reference existing partner creators). Reset-safe: wipe the account's connections first.
  {
    const account = await prisma.account.upsert({
      where: { email: MC8_ACCOUNT.email },
      create: { email: MC8_ACCOUNT.email, displayName: MC8_ACCOUNT.displayName, passwordHash: hash, profileSlug: MC8_ACCOUNT.slug, role: 'utilisateur', emailVerifiedAt: new Date() },
      update: { displayName: MC8_ACCOUNT.displayName, profileSlug: MC8_ACCOUNT.slug, emailVerifiedAt: new Date() },
    });
    await ensureConsent(account.id);
    const profileData = { accountId: account.id, creatorRoles: [MC8_ACCOUNT.role], city: MC8_ACCOUNT.city };
    await prisma.profile.upsert({ where: { accountId: account.id }, create: profileData, update: profileData });

    // Idempotent reset. Deliberately wider than this one fixture account: e2e tests create
    // connections BETWEEN seeded accounts (MC8-E12 has dr1-yuki-moreau request the top MC-2
    // suggestion), and nothing else ever removes them — the e2e teardown only sweeps `qa_e2e_*` /
    // `deleted+*` accounts. Left narrow, a second local run got 409 "already connected" on a request
    // the test expects to succeed. Clearing every connection *between* seed-domain accounts makes the
    // whole fixture network reset-safe; the blocks below recreate the intended ones.
    //
    // Scoped to both endpoints being seed accounts, so a connection a real local user made to a
    // fixture is left alone.
    const seedAccountIds = (
      await prisma.account.findMany({ where: { email: { endsWith: '@seed.encre-et-plume.local' } }, select: { id: true } })
    ).map((a) => a.id);
    await prisma.connection.deleteMany({
      where: { requesterId: { in: seedAccountIds }, addresseeId: { in: seedAccountIds } },
    });
    // …plus anything touching this fixture account specifically (e.g. a qa_e2e_* counterpart).
    await prisma.connection.deleteMany({ where: { OR: [{ requesterId: account.id }, { addresseeId: account.id }] } });

    const idBySlug = async (slug) => (await prisma.account.findUnique({ where: { profileSlug: slug }, select: { id: true } }))?.id;

    for (const slug of MC8_ACCEPTED) {
      const otherId = await idBySlug(slug);
      if (otherId) {
        await prisma.connection.create({
          data: { requesterId: account.id, addresseeId: otherId, status: 'accepted', respondedAt: new Date(), context: '' },
        });
      }
    }
    for (const p of MC8_PENDING_FROM) {
      const fromId = await idBySlug(p.slug);
      if (fromId) {
        await prisma.connection.create({
          data: { requesterId: fromId, addresseeId: account.id, status: 'pending', context: p.context },
        });
      }
    }
  }

  // PUB-4: a few readers and creators follow Camille (profile counter + publish-notification audience).
  // Idempotent: reset the follow graph between seed accounts, then recreate it. dr1-yuki-moreau is
  // deliberately NOT a follower: the PUB-4 e2e follows then unfollows as her.
  {
    const seedIds = (
      await prisma.account.findMany({ where: { email: { endsWith: '@seed.encre-et-plume.local' } }, select: { id: true } })
    ).map((a) => a.id);
    await prisma.follow.deleteMany({ where: { followerId: { in: seedIds }, creatorId: { in: seedIds } } });
    const creator = await prisma.account.findUnique({ where: { profileSlug: 'dr1-camille-roux' }, select: { id: true } });
    const followers = await prisma.account.findMany({
      where: { profileSlug: { in: ['mc1-theo-m', 'mc1-lea-b', 'mc1-hugo-d'] } },
      select: { id: true },
    });
    if (creator) {
      await prisma.follow.createMany({
        data: followers.map((f) => ({ followerId: f.id, creatorId: creator.id })),
        skipDuplicates: true,
      });
    }
  }

  // MC-3 (CS-1 seam): projects owned by the login-tested sender (dr1-camille-roux) so the invite
  // modal's optional project picker renders. mc2-sans-profil stays project-less → empty-picker hint.
  // Idempotent: upsert on fixed ids. CS-1 will own real project creation.
  const camille = await prisma.account.findUnique({ where: { profileSlug: 'dr1-camille-roux' } });
  if (camille) {
    for (const p of PROJECTS) {
      // Every Project MUST carry the Work half of the CS-1 bridge (projects.service.ts:221 creates
      // both in one transaction). Without it `GET /projects/:slug` 404s « Projet introuvable » for
      // the owner — CS-2/CS-3/CS-7/CS-10 all hang off Work (the CS-10 permission model lives on
      // WorkCreator). Upsert-by-slug so `lames-de-brume`, which already exists as a DR work, is
      // REUSED, not duplicated; a fresh work stays out of the catalog (`publishedAt: null`).
      const work = await prisma.work.upsert({
        where: { slug: p.slug },
        create: { slug: p.slug, title: p.title, genre: p.genre ?? 'Fantastique' },
        update: {},
      });
      // …and the owner's group row, so "Gérer le groupe" (CS-10) resolves for these projects too.
      // `order` appends after the work's declared WORK_CREATORS team (which this loop runs BEFORE):
      // two creators sharing order 0 make the derived meta line's name order nondeterministic.
      const teamSize = WORK_CREATORS.filter((wc) => wc.workSlug === p.slug).length;
      await prisma.workCreator.upsert({
        where: { workId_accountId: { workId: work.id, accountId: camille.id } },
        create: { workId: work.id, accountId: camille.id, role: 'scenariste', order: teamSize, groupRole: 'leader', sharePct: 100 },
        update: { groupRole: 'leader' },
      });
      const data = { ownerId: camille.id, title: p.title, kind: p.kind, genre: p.genre, status: p.status, cover: null, slug: p.slug, step: p.step, nextReleaseAt: p.nextReleaseAt, workId: work.id };
      await prisma.project.upsert({ where: { id: p.id }, create: { id: p.id, ...data }, update: data });
    }

    // CS-16: a project Camille deleted five days ago, still inside its 30-day grace window, so
    // « Mes projets » shows a « Supprimés » row with « Restaurer ».
    {
      const slug = 'carnets-de-la-maree';
      const work = await prisma.work.upsert({ where: { slug }, create: { slug, title: 'Carnets de la marée', genre: 'Seinen' }, update: {} });
      await prisma.workCreator.upsert({
        where: { workId_accountId: { workId: work.id, accountId: camille.id } },
        create: { workId: work.id, accountId: camille.id, role: 'scenariste', order: 0, groupRole: 'leader', sharePct: 100 },
        update: { groupRole: 'leader' },
      });
      const data = { ownerId: camille.id, title: 'Carnets de la marée', kind: 'Manga', genre: 'Seinen', status: 'en cours', cover: null, slug, workId: work.id, deletedAt: new Date(Date.now() - 5 * 86_400_000), deletedById: camille.id };
      await prisma.project.upsert({ where: { slug }, create: data, update: { deletedAt: data.deletedAt, deletedById: camille.id } });
    }

    // Remove the duplicate Work left behind by the old `spectres-avril` project fixture. Best-effort
    // and only when nothing points at it — a work still owned by a project is never touched.
    for (const slug of DUPLICATE_WORK_SLUGS) {
      try {
        const dup = await prisma.work.findUnique({ where: { slug }, select: { id: true, project: { select: { id: true } } } });
        if (!dup || dup.project) continue;
        await prisma.chapter.deleteMany({ where: { workId: dup.id } });
        await prisma.workCreator.deleteMany({ where: { workId: dup.id } });
        await prisma.work.delete({ where: { id: dup.id } });
        console.log(`[seed] removed duplicate work « ${slug} » (kept the published « spectres-davril »)`);
      } catch (err) {
        console.warn(`[seed] could not remove duplicate work « ${slug} »:`, err.message);
      }
    }

    // Converge DBs seeded before a fixture was retired (see RETIRED_PROJECT_SLUGS). Deleted in
    // dependency order — Page → Chapter → Project → WorkCreator → Work — because none of those
    // relations cascade. Best-effort: a fixture nobody can open must never block the seed.
    for (const slug of RETIRED_PROJECT_SLUGS) {
      try {
        const stale = await prisma.project.findUnique({ where: { slug }, select: { id: true, workId: true } });
        if (!stale) continue;
        await prisma.page.deleteMany({ where: { projectId: stale.id } });
        await prisma.chapter.deleteMany({ where: { workId: stale.workId } });
        await prisma.project.delete({ where: { id: stale.id } });
        await prisma.workCreator.deleteMany({ where: { workId: stale.workId } });
        await prisma.work.delete({ where: { id: stale.workId } });
        console.log(`[seed] removed retired fixture project « ${slug} » (a collection is not a Project)`);
      } catch (err) {
        console.warn(`[seed] could not remove retired fixture « ${slug} »:`, err.message);
      }
    }

    // MC-3 (receive side): collaboration invitations RECEIVED by the demo login (Camille) FROM other
    // seeded creators, across every status so the /invitations inbox renders each variant. The verb
    // shown is the inviter's complementary craft (dessinateur → "écrire", scenariste → "dessiner").
    // Idempotent: wipe Camille's received invitations first, then recreate (invitations use cuid ids,
    // so there is no stable id to upsert on).
    await prisma.invitation.deleteMany({ where: { toUserId: camille.id } });
    const RECEIVED_INVITATIONS = [
      { fromSlug: 'dr1-yuki-moreau', projectId: FID['mc3-proj-lames-de-brume'], status: 'pending', createdAt: inDays(0),
        message: "J'ai adoré ton encrage sur Onibi, ton trait collerait parfaitement à l'ambiance pluvieuse du tome 2. J'imagine un récit en quatre arcs, beaucoup de scènes nocturnes, un chapitre par mois. Dis-moi ce que tu en penses !" },
      { fromSlug: 'mc1-ines-k', projectId: null, status: 'pending', createdAt: inDays(-1),
        message: "J'ai l'univers et les décors, mais il me manque une vraie histoire. Ça te tenterait ? J'ai déjà une vingtaine de planches de recherches et un bestiaire complet." },
      { fromSlug: 'mc1-theo-m', projectId: FID['mc3-proj-spectres-avril'], status: 'pending', createdAt: inDays(-2),
        message: 'Une idée de one-shot fantastique, on en parle ?' },
      // Was « Carnet d'encre » — a retired fixture (a collection, never a Project). An invitation is a
      // collaboration on a manga/roman, so it moved to Spectres d'Avril, which gains its second member.
      { fromSlug: 'mc1-hugo-d', projectId: FID['mc3-proj-spectres-avril'], status: 'accepted', createdAt: inDays(-4), respondedAt: inDays(-3),
        message: 'On lance le projet ensemble, hâte de commencer !' },
      { fromSlug: 'mc1-lea-b', projectId: null, status: 'declined', createdAt: inDays(-8), respondedAt: inDays(-7),
        message: 'Une comédie romantique légère, ça te tente ?' },
    ];
    for (const inv of RECEIVED_INVITATIONS) {
      const from = await prisma.account.findUnique({ where: { profileSlug: inv.fromSlug } });
      if (!from) continue;
      await prisma.invitation.create({
        data: {
          fromUserId: from.id,
          toUserId: camille.id,
          projectId: inv.projectId,
          message: inv.message,
          status: inv.status,
          createdAt: inv.createdAt,
          respondedAt: inv.respondedAt ?? null,
        },
      });
    }

    // MC-3 Mode B × CS-2: Lames de Brume takes join requests (« Demandes de collaboration »), and Sora asks to join
    // its team; Camille (the only leader) decides it from « Reçues ». Rebuilt each run.
    await prisma.project.update({ where: { id: FID['mc3-proj-lames-de-brume'] }, data: { collabOpen: true } });
    await prisma.invitation.deleteMany({ where: { kind: 'join', projectId: FID['mc3-proj-lames-de-brume'] } });
    const sora = await prisma.account.findUnique({ where: { profileSlug: 'mc1-sora-t' }, select: { id: true } });
    if (sora) {
      await prisma.invitation.create({
        data: {
          kind: 'join',
          fromUserId: sora.id,
          projectId: FID['mc3-proj-lames-de-brume'],
          status: 'pending',
          createdAt: inDays(-1),
          message: "Je suis votre série depuis le premier chapitre. J'encre au pinceau et je peux reprendre les décors de brume pour le tome 2, si l'équipe est partante.",
        },
      });
    }
  }

  // DR-10: minor test account (no creator profile — a plain reader). emailVerifiedAt is set at
  // creation so it is immediately loginable (F-11 blocks login otherwise) for QA/e2e.
  const minorAccount = await prisma.account.upsert({
    where: { email: MINOR_ACCOUNT.email },
    create: {
      email: MINOR_ACCOUNT.email,
      displayName: MINOR_ACCOUNT.displayName,
      passwordHash: hash,
      profileSlug: MINOR_ACCOUNT.slug,
      role: 'utilisateur',
      birthdate: MINOR_ACCOUNT.birthdate,
      emailVerifiedAt: new Date(),
    },
    update: {
      displayName: MINOR_ACCOUNT.displayName,
      profileSlug: MINOR_ACCOUNT.slug,
      birthdate: MINOR_ACCOUNT.birthdate,
      emailVerifiedAt: new Date(),
    },
  });
  await ensureConsent(minorAccount.id);

  // MC-2: sparse-profile creator (creatorRoles set, but tags/seekingGenres empty) → suggestions empty state.
  {
    const account = await prisma.account.upsert({
      where: { email: MC2_SPARSE_ACCOUNT.email },
      create: { email: MC2_SPARSE_ACCOUNT.email, displayName: MC2_SPARSE_ACCOUNT.displayName, passwordHash: hash, profileSlug: MC2_SPARSE_ACCOUNT.slug, role: 'utilisateur', emailVerifiedAt: new Date() },
      update: { displayName: MC2_SPARSE_ACCOUNT.displayName, profileSlug: MC2_SPARSE_ACCOUNT.slug, emailVerifiedAt: new Date() },
    });
    await ensureConsent(account.id);
    const sparseProfile = { accountId: account.id, creatorRoles: [MC2_SPARSE_ACCOUNT.role], tags: [], seekingGenres: [] };
    await prisma.profile.upsert({ where: { accountId: account.id }, create: sparseProfile, update: sparseProfile });
  }

  // DR-3: wire the creative team (WorkCreator) onto the showcase manga.
  for (const wc of WORK_CREATORS) {
    const work = await prisma.work.findUnique({ where: { slug: wc.workSlug } });
    const account = await prisma.account.findUnique({ where: { profileSlug: wc.accountSlug } });
    if (!work || !account) continue;
    await prisma.workCreator.upsert({
      where: { workId_accountId: { workId: work.id, accountId: account.id } },
      create: { workId: work.id, accountId: account.id, role: wc.role, order: wc.order },
      update: { role: wc.role, order: wc.order },
    });
  }

  // DR-3: published chapters, planches, funding goals, reviews for the showcase manga(s).
  // Each list is cleared and recreated per work (scoped) so reseeding never accumulates duplicates.
  for (const w of WORKS) {
    const chapters = chaptersFor(w);
    const work = await prisma.work.findUnique({ where: { slug: w.slug } });
    if (!work) continue;
    // DR-11: ReadingProgress FK's to Chapter (no cascade) — delete stale progress rows on the
    // about-to-be-wiped chapters first, otherwise this deleteMany 500s once any account (seeded
    // or live-tested) has read a chapter here. READING_PROGRESS below recreates fresh rows against
    // the new chapter ids later in this same run.
    // DR-9: Reaction.targetId is a plain string (no FK), so it won't 500, but the chapter's id
    // changes on every reseed — without this, stale chapter-like Reaction rows would accumulate
    // forever. REACTIONS below recreates fresh rows against the new chapter ids.
    const staleChapters = await prisma.chapter.findMany({ where: { workId: work.id, status: 'published' }, select: { id: true } });
    if (staleChapters.length) {
      await prisma.readingProgress.deleteMany({ where: { chapterId: { in: staleChapters.map((c) => c.id) } } });
      await prisma.reaction.deleteMany({ where: { targetType: 'chapter', targetId: { in: staleChapters.map((c) => c.id) } } });
      // CS-7 R2-1d: a board card cannot outlive its chapter (`Page.chapterId` is NOT NULL), and the
      // showcase works double as seeded PROJECTS — anyone who adds a card to one of these chapters
      // from the studio makes this deleteMany fail on the next reseed. Their children all cascade.
      await prisma.page.deleteMany({ where: { chapterId: { in: staleChapters.map((c) => c.id) } } });
    }
    await prisma.chapter.deleteMany({ where: { workId: work.id, status: 'published' } });
    for (const c of chapters) {
      await prisma.chapter.create({
        data: {
          workId: work.id,
          number: c.number,
          title: c.title,
          status: 'published',
          publishAt: c.publishAt,
          likeCount: c.likeCount,
          premium: c.premium ?? false,
          prose: c.prose ?? null,
        },
      });
    }
    // Seed-coherence pass: the column is DERIVED from the rows just created, never asserted. Same
    // rule as `syncWorkChapterCount()` (api/src/works/chapter-count.ts) — published AND already due.
    const chapterCount = await prisma.chapter.count({
      where: { workId: work.id, status: 'published', publishAt: { lte: new Date() } },
    });
    await prisma.work.update({ where: { id: work.id }, data: { chapterCount } });
  }

  // DR-4: reader pages (Planche rows with chapterId set) for the showcase manga's free chapters.
  // Cleared+recreated per chapter (scoped by chapterId, not workId, so this never touches the
  // DR-3 work-level grid planches created above).
  for (const [slug, chapterPages] of Object.entries(CHAPTER_PAGES)) {
    const work = await prisma.work.findUnique({ where: { slug } });
    if (!work) continue;
    for (const [number, pages] of Object.entries(chapterPages)) {
      const chapter = await prisma.chapter.findFirst({ where: { workId: work.id, number: Number(number) } });
      if (!chapter) continue;
      await prisma.planche.deleteMany({ where: { chapterId: chapter.id } });
      for (const p of pages) {
        await prisma.planche.create({ data: { workId: work.id, chapterId: chapter.id, caption: p.caption, order: p.order } });
      }
    }
  }

  // DR-4: favorites for the "★ MES FAVORIS" quick-switch (read-only this round; DR-9 owns toggling).
  for (const f of FAVORITES) {
    const account = await prisma.account.findUnique({ where: { profileSlug: f.accountSlug } });
    const work = await prisma.work.findUnique({ where: { slug: f.workSlug } });
    if (!account || !work) continue;
    await prisma.favorite.upsert({
      where: { accountId_workId: { accountId: account.id, workId: work.id } },
      create: { accountId: account.id, workId: work.id },
      update: {},
    });
  }

  // DR-15: « Mes séries » of the calendar = the favorites' works, followed for their releases too.
  for (const f of FAVORITES) {
    const account = await prisma.account.findUnique({ where: { profileSlug: f.accountSlug } });
    const work = await prisma.work.findUnique({ where: { slug: f.workSlug } });
    if (!account || !work) continue;
    await prisma.releaseFollow.upsert({
      where: { accountId_workId: { accountId: account.id, workId: work.id } },
      create: { accountId: account.id, workId: work.id },
      update: {},
    });
  }

  // DR-11: reading-history/resume fixtures — upsert on the model's own unique key so reseeding
  // never accumulates duplicates or clobbers other accounts' progress.
  for (const rp of READING_PROGRESS) {
    const account = await prisma.account.findUnique({ where: { profileSlug: rp.accountSlug } });
    const work = await prisma.work.findUnique({ where: { slug: rp.workSlug } });
    if (!account || !work) continue;
    const chapter = await prisma.chapter.findFirst({ where: { workId: work.id, number: rp.chapterNumber } });
    if (!chapter) continue;
    await prisma.readingProgress.upsert({
      where: { accountId_chapterId: { accountId: account.id, chapterId: chapter.id } },
      create: { accountId: account.id, chapterId: chapter.id, workId: work.id, page: rp.page },
      update: { page: rp.page },
    });
  }

  // DR-8: "Ma liste" watchlist fixtures — upsert on the model's own unique key so reseeding never
  // accumulates duplicates.
  for (const w of WATCHLIST) {
    const account = await prisma.account.findUnique({ where: { profileSlug: w.accountSlug } });
    const work = await prisma.work.findUnique({ where: { slug: w.workSlug } });
    if (!account || !work) continue;
    await prisma.watchlistItem.upsert({
      where: { accountId_workId: { accountId: account.id, workId: work.id } },
      create: { accountId: account.id, workId: work.id },
      update: {},
    });
  }

  for (const [slug, planches] of Object.entries(WORK_PLANCHES)) {
    const work = await prisma.work.findUnique({ where: { slug } });
    if (!work) continue;
    // DR-4: scoped to chapterId:null — these are work-level grid planches, distinct from the
    // chapterId-set reader pages created above; an unscoped deleteMany would wipe those too.
    await prisma.planche.deleteMany({ where: { workId: work.id, chapterId: null } });
    for (const p of planches) {
      await prisma.planche.create({ data: { workId: work.id, caption: p.caption, order: p.order } });
    }
  }

  for (const [slug, goals] of Object.entries(WORK_FUNDING_GOALS)) {
    const work = await prisma.work.findUnique({ where: { slug } });
    if (!work) continue;
    await prisma.fundingGoal.deleteMany({ where: { workId: work.id } });
    for (const g of goals) {
      await prisma.fundingGoal.create({ data: { workId: work.id, title: g.title, description: g.description, targetCents: g.targetCents, order: g.order } });
    }
  }
  for (const [slug, goals] of Object.entries(PROFILE_FUNDING_GOALS)) {
    const account = await prisma.account.findUnique({ where: { profileSlug: slug }, select: { id: true } });
    if (!account) continue;
    await prisma.fundingGoal.deleteMany({ where: { accountId: account.id } });
    for (const g of goals) await prisma.fundingGoal.create({ data: { accountId: account.id, ...g } });
  }

  for (const [slug, reviews] of Object.entries(WORK_REVIEWS)) {
    const work = await prisma.work.findUnique({ where: { slug } });
    if (!work) continue;
    await prisma.review.deleteMany({ where: { workId: work.id } });
    for (const r of reviews) {
      const authorId = r.authorSlug
        ? (await prisma.account.findUnique({ where: { profileSlug: r.authorSlug }, select: { id: true } }))?.id ?? null
        : null;
      await prisma.review.create({ data: { workId: work.id, authorId, authorName: r.authorName, storyRating: r.storyRating, artRating: r.artRating, text: r.text } });
    }
  }

  // DR-5: gallery "Galerie" illustrations. Upserted by explicit `id` (same pattern as CONTESTS —
  // Illustration has no other natural unique field) so re-seeding never accumulates duplicates.
  for (const i of ILLUSTRATIONS) {
    const account = i.artistAccountSlug ? await prisma.account.findUnique({ where: { profileSlug: i.artistAccountSlug } }) : null;
    const data = {
      title: i.title,
      artistId: account ? account.id : null,
      artistName: i.artistName,
      category: i.category,
      genres: i.genres,
      image: null,
      width: i.width ?? null,
      height: i.height ?? null,
      description: i.description ?? null,
      hashtags: normalizeHashtags(i.hashtags ?? []),
      tools: i.tools ?? null,
      license: i.license ?? null,
      likeCount: i.likeCount,
      weeklyLikeDelta: i.weeklyLikeDelta,
      publishedAt: i.publishAt,
    };
    await prisma.illustration.upsert({ where: { id: i.id }, create: { id: i.id, ...data }, update: data });
  }

  // PUB-7: contest entries, public votes and one jury comment visible to the applicant (one internal
  // note that must never be served). Idempotent: entries upsert on (contest, participant), votes dedupe.
  {
    const contestId = FID['dr2-contest-1'];
    const yuki = await prisma.account.findUnique({ where: { profileSlug: 'dr1-yuki-moreau' } });
    const theo = await prisma.account.findUnique({ where: { profileSlug: 'mc1-theo-m' } });
    const encre = await prisma.work.findUnique({ where: { slug: 'encre-blanche' }, select: { id: true, creators: { where: { retiredAt: null }, take: 1, select: { accountId: true } } } });
    const planned = [
      yuki && { participantId: yuki.id, illustrationId: FID['dr5-illus-1'], workId: null },
      encre?.creators[0] && encre.creators[0].accountId !== yuki?.id && { participantId: encre.creators[0].accountId, workId: encre.id, illustrationId: null },
    ].filter(Boolean);
    const entries = [];
    for (const e of planned) {
      entries.push(await prisma.contestEntry.upsert({ where: { contestId_participantId: { contestId, participantId: e.participantId } }, create: { contestId, ...e }, update: e }));
    }
    if (theo) {
      for (const e of entries) {
        if (e.participantId === theo.id) continue;
        await prisma.contestVote.upsert({ where: { entryId_voterId: { entryId: e.id, voterId: theo.id } }, create: { entryId: e.id, voterId: theo.id }, update: {} });
      }
    }
    if (entries[0]) {
      await prisma.contestEntryComment.deleteMany({ where: { entryId: entries[0].id } });
      await prisma.contestEntryComment.createMany({
        data: [
          { entryId: entries[0].id, body: 'Un contraste très maîtrisé entre les aplats noirs et les reflets, la composition guide bien le regard.', visibleToApplicant: true },
          { entryId: entries[0].id, body: 'Note interne : à départager avec la deuxième participation au second tour.', visibleToApplicant: false },
        ],
      });
    }
  }

  // Sweep collections left behind by previous e2e runs. DR-12's specs create timestamped
  // `qa-…-collection-<ms>` Works and only delete some of them; a failed run deletes none. Nothing else
  // removes them — the e2e teardown scopes to `qa_e2e_*` ACCOUNTS, and these Works hang off seeded
  // ones. They accumulate (22 after a handful of runs), flood the Galerie "Collections" listing and
  // push the seeded "Carnet d'Encre" card out of view, so DR-12 E3/E6 fail on every run after the
  // first. No seeded fixture uses the `qa-` prefix, so this only ever removes test debris.
  //
  // IllustrationCollection cascades from Work, but WorkCreator does not — clear it first. Best-effort:
  // a stray dependent must never take the whole seed down with it.
  //
  // The same applies to the illustrations those specs publish (titled "QA …", cuid ids — seeded ones
  // are `dr5-*` with French titles). Left behind they inflate the owner's "Ajouter des illustrations"
  // picker from 4 entries to 24, pushing the target checkbox below the dialog fold so E3's `.check()`
  // times out with "element is outside of the viewport".
  {
    // …but ONLY bare collection Works. The CS-* e2e specs create `qa-…` projects through the real
    // CS-1 route, so those Works carry a Project + Chapters + Pages; deleting the Work row trips
    // `Chapter_workId_fkey` and the whole sweep aborts (nothing gets cleaned, every run warns).
    // That debris belongs to the e2e teardown, which owns the account tree — leave it alone.
    const strayWorks = await prisma.work.findMany({
      where: { slug: { startsWith: 'qa-' }, project: null, chapters: { none: {} } },
      select: { id: true },
    });
    const strayIllus = await prisma.illustration.findMany({ where: { title: { startsWith: 'QA ' } }, select: { id: true } });
    try {
      if (strayWorks.length > 0) {
        const ids = strayWorks.map((w) => w.id);
        await prisma.workCreator.deleteMany({ where: { workId: { in: ids } } });
        await prisma.work.deleteMany({ where: { id: { in: ids } } });
      }
      if (strayIllus.length > 0) {
        // IllustrationCollection cascades from Illustration. Reaction does NOT have a foreign key —
        // it addresses rows by (targetType, targetId) — so it neither blocks the delete nor cleans
        // itself up; sweep it explicitly to avoid orphan like/save rows.
        const ids = strayIllus.map((i) => i.id);
        await prisma.reaction.deleteMany({ where: { targetType: 'illustration', targetId: { in: ids } } });
        await prisma.illustration.deleteMany({ where: { id: { in: ids } } });
      }
    } catch (err) {
      console.warn(
        `[seed] could not sweep e2e debris (${strayWorks.length} collection(s), ${strayIllus.length} illustration(s)):`,
        err.message,
      );
    }
  }

  // DR-12: illustration collection "Carnet d'Encre" — a Work (format 'Illustration(s)') owned by the
  // login-tested creator Yuki Moreau (dr1-yuki-moreau, creatorRoles ['dessinateur']) via a WorkCreator
  // row, with 3 of her own seeded illustrations as ordered members. Gives QA the drawn "Carnet d'Encre"
  // fixture (prototype line 3122) + gives the e2e a second/third owned illustration to add/remove/reorder.
  {
    const owner = await prisma.account.findUnique({ where: { profileSlug: 'dr1-yuki-moreau' }, select: { id: true } });
    // Yuki's own seeded illustrations (artistAccountSlug: 'dr1-yuki-moreau'): illus-1, illus-3, illus-6, illus-11.
    const memberIds = [FID['dr5-illus-1'], FID['dr5-illus-3'], FID['dr5-illus-6']];
    if (owner) {
      const collectionData = {
        slug: 'carnet-d-encre',
        title: "Carnet d'Encre",
        format: 'Illustration(s)',
        genre: 'Art',
        themes: [],
        audienceRating: 'Tous publics',
        publishedAt: inDays(-30),
        synopsis: "Un carnet d'encre : recueil de recherches, planches et études réunies en une seule collection.",
      };
      const collection = await prisma.work.upsert({
        where: { slug: 'carnet-d-encre' },
        create: collectionData,
        update: collectionData,
      });
      // WorkCreator (owner) — upsert on the (workId, accountId) unique key.
      await prisma.workCreator.upsert({
        where: { workId_accountId: { workId: collection.id, accountId: owner.id } },
        create: { workId: collection.id, accountId: owner.id, role: 'dessinateur', order: 0 },
        update: {},
      });
      // Membership rows (order 0/1/2). Clear + recreate so reseeding never leaves stale order.
      await prisma.illustrationCollection.deleteMany({ where: { workId: collection.id } });
      for (let i = 0; i < memberIds.length; i++) {
        await prisma.illustrationCollection.create({
          data: { workId: collection.id, illustrationId: memberIds[i], order: i },
        });
      }
    }
  }

  // MR-1: support tiers + a few active supporters with their earnings (see SUPPORT_TIERS). Idempotent:
  // fixed ids, upserts; the split version is reused when it already names the same shares.
  {
    const scopeIdOf = async (t) =>
      t.scope === 'project'
        ? (await prisma.work.findUnique({ where: { slug: t.target }, select: { id: true } }))?.id
        : (await prisma.account.findUnique({ where: { profileSlug: t.target }, select: { id: true } }))?.id;
    for (const t of SUPPORT_TIERS) {
      const scopeId = await scopeIdOf(t);
      if (!scopeId) continue;
      const data = { scope: t.scope, scopeId, name: t.name, priceCents: t.priceCents, perks: t.perks, popular: t.popular, order: t.order, deletedAt: null };
      await prisma.supportTier.upsert({ where: { id: t.id }, create: { id: t.id, ...data }, update: data });
    }
    // Owner of each scope (the work's project owner, a profile's account) → its version 1 split, 100 %.
    const owner = await prisma.account.findUnique({ where: { profileSlug: 'dr1-camille-roux' }, select: { id: true } });
    const splits = new Map();
    const splitOf = async (scope, scopeId, ownerId) => {
      if (!splits.has(scopeId)) {
        splits.set(scopeId, await prisma.revenueSplit.upsert({
          where: { scope_scopeId_version: { scope, scopeId, version: 1 } },
          create: { scope, scopeId, version: 1, shares: [{ accountId: ownerId, pct: 100 }] },
          update: {},
        }));
      }
      return splits.get(scopeId);
    };
    for (const s of SUPPORT_SUBSCRIPTIONS) {
      const supporter = await prisma.account.findUnique({ where: { profileSlug: s.supporterSlug }, select: { id: true } });
      const tier = SUPPORT_TIERS.find((t) => t.id === s.tierId);
      const scopeId = tier && (await scopeIdOf(tier));
      const ownerId = tier?.scope === 'profile' ? scopeId : owner?.id;
      if (!supporter || !tier || !scopeId || !ownerId) continue;
      const split = await splitOf(tier.scope, scopeId, ownerId);
      const startedAt = inDays(-s.startedDaysAgo);
      const periodEnd = inDays(s.periodEndInDays ?? 30 - s.startedDaysAgo);
      const data = {
        supporterId: supporter.id, scope: tier.scope, scopeId, tierId: s.tierId, status: s.status ?? 'active',
        providerRef: `sub_seed_${s.id.slice(-4)}`, startedAt, currentPeriodEnd: periodEnd,
        cancelledAt: s.cancelledDaysAgo === undefined ? null : inDays(-s.cancelledDaysAgo),
        nextTierId: s.nextTierId ?? null,
      };
      await prisma.subscription.upsert({ where: { id: s.id }, create: { id: s.id, ...data }, update: data });
      // Every paid month: the first charge at `startedAt`, then a renewal every 30 days up to the month that
      // paid up to `periodEnd` (a refused renewal: the month before it), which keeps its historic ref.
      const latest = new Date(Math.max(startedAt.getTime(), periodEnd.getTime() - 30 * DAY_MS));
      const months = Math.floor((latest.getTime() - startedAt.getTime()) / (30 * DAY_MS));
      const charge = (providerRef, earnedAt, reason, t, amountCents) => {
        const earning = { kind: 'subscription', scope: tier.scope, scopeId, amountCents, currency: 'eur', earnedAt, subscriptionId: s.id, splitId: split.id, tierId: t.id, reason };
        // update: earnedAt never moves (written once); the MR-5 tier and reason converge on older DBs.
        return prisma.earning.upsert({ where: { providerRef }, create: { providerRef, ...earning }, update: { amountCents, tierId: t.id, reason } });
      };
      const first = SUPPORT_TIERS.find((t) => t.id === s.upgradedFrom?.tierId) ?? tier;
      for (let k = 0; k <= months; k++) {
        const ref = k === months ? `in_seed_${s.id.slice(-4)}` : `in_seed_${s.id.slice(-4)}_m${k}`;
        const at = k === 0 ? startedAt : new Date(latest.getTime() - (months - k) * 30 * DAY_MS);
        await charge(ref, at, k === 0 ? 'first' : 'renewal', k === 0 ? first : tier, k === 0 ? first.priceCents : tier.priceCents);
      }
      if (s.upgradedFrom) {
        // The proration of the rest of the paid month at the new price (what the provider charges an upgrade).
        const left = (periodEnd.getTime() - inDays(-s.upgradedFrom.daysAgo).getTime()) / (30 * DAY_MS);
        const amount = Math.round((tier.priceCents - first.priceCents) * left);
        await charge(`in_seed_${s.id.slice(-4)}_up`, inDays(-s.upgradedFrom.daysAgo), 'upgrade', tier, amount);
      }
    }
  }

  // MR-3: paid donations + their earnings (see DONATIONS). Idempotent: fixed ids, upserts; the scope's
  // version 1 split is reused (created here for Yuki's profile, by the MR-1 block for the work).
  {
    const HOUR_MS = 3600 * 1000;
    for (const d of DONATIONS) {
      const scopeId =
        d.scope === 'project'
          ? (await prisma.work.findUnique({ where: { slug: d.target }, select: { id: true } }))?.id
          : (await prisma.account.findUnique({ where: { profileSlug: d.target }, select: { id: true } }))?.id;
      const donor = await prisma.account.findUnique({ where: { profileSlug: d.donorSlug }, select: { id: true } });
      const owner = d.scope === 'project'
        ? (await prisma.account.findUnique({ where: { profileSlug: 'dr1-camille-roux' }, select: { id: true } }))?.id
        : scopeId;
      if (!scopeId || !donor || !owner) continue;
      const split = await prisma.revenueSplit.upsert({
        where: { scope_scopeId_version: { scope: d.scope, scopeId, version: 1 } },
        create: { scope: d.scope, scopeId, version: 1, shares: [{ accountId: owner, pct: 100 }] },
        update: {},
      });
      const paidAt = new Date(Date.now() - d.hoursAgo * HOUR_MS);
      const providerRef = `pi_seed_${d.id.slice(-4)}`;
      const data = {
        donorId: donor.id, scope: d.scope, scopeId, amountCents: d.amountCents, message: d.message, status: 'paid',
        providerRef, paidAt, thankedAt: d.thanked ? new Date(paidAt.getTime() + 2 * HOUR_MS) : null, createdAt: paidAt,
      };
      // update: {} so a reseed never moves paidAt away from its Earning's earnedAt (both written once).
      await prisma.donation.upsert({ where: { id: d.id }, create: { id: d.id, ...data }, update: {} });
      const earning = { kind: 'donation', scope: d.scope, scopeId, amountCents: d.amountCents, currency: 'eur', earnedAt: paidAt, donationId: d.id, splitId: split.id };
      await prisma.earning.upsert({ where: { providerRef }, create: { providerRef, ...earning }, update: {} });
    }
  }

  // MR-6 « Versements »: Camille Roux (100 % of « Lames de Brume ») has her IBAN on file (the prototype's
  // « ····4471 », verified) and was paid on the 1st of each of the last three months, plus one first payout
  // for everything older; this month's earnings are her « Solde disponible ». Yuki Moreau has no method yet
  // (the « Ajoutez un IBAN » state). Written once: skipped when Camille already has payouts (a payout settles
  // fixed earnings; a reseed next month must not move them).
  {
    const camille = await prisma.account.findUnique({ where: { profileSlug: 'dr1-camille-roux' }, select: { id: true } });
    const lames = await prisma.work.findUnique({ where: { slug: 'lames-de-brume' }, select: { id: true } });
    if (camille && lames) {
      const method = { ibanLast4: '4471', providerRef: 'acct_seed_camille', verified: true };
      await prisma.payoutMethod.upsert({ where: { accountId: camille.id }, create: { accountId: camille.id, ...method }, update: method });
      if ((await prisma.payout.count({ where: { creatorId: camille.id } })) === 0) {
        const now = new Date();
        const monthStart = (back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
        const earnings = await prisma.earning.findMany({
          where: { scope: 'project', scopeId: lames.id, earnedAt: { lt: monthStart(0) } },
          select: { id: true, amountCents: true, earnedAt: true, split: { select: { shares: true } } },
          orderBy: { earnedAt: 'asc' },
        });
        // Her share under each earning's own version (every seeded version gives her 100 %).
        const mine = earnings
          .map((e) => ({ ...e, cents: Math.floor((e.amountCents * (e.split.shares.find((x) => x.accountId === camille.id)?.pct ?? 0)) / 100) }))
          .filter((e) => e.cents > 0);
        // Payout k settles [from, to) and is paid on `to` (the 1st); k = 3 takes everything before three months ago.
        const slots = [
          { from: new Date(0), to: monthStart(3) },
          { from: monthStart(3), to: monthStart(2) },
          { from: monthStart(2), to: monthStart(1) },
          { from: monthStart(1), to: monthStart(0) },
        ];
        for (const slot of slots) {
          const items = mine.filter((e) => e.earnedAt >= slot.from && e.earnedAt < slot.to);
          const gross = items.reduce((sum, e) => sum + e.cents, 0);
          if (gross === 0) continue;
          const paidAt = new Date(slot.to.getTime() + 6 * 3600 * 1000); // the 06:00 UTC run
          await prisma.payout.create({
            data: {
              creatorId: camille.id,
              periodStart: items[0].earnedAt,
              periodEnd: items[items.length - 1].earnedAt,
              ...payoutBreakdown(gross),
              status: 'paid',
              destinationRef: method.providerRef,
              providerRef: `tr_seed_${slot.to.toISOString().slice(0, 7)}`,
              requestedAt: paidAt,
              paidAt,
              items: { create: items.map((e) => ({ earningId: e.id, accountId: camille.id, amountCents: e.cents })) },
            },
          });
        }
      }
    }
  }

  // MR-7 « Mes paiements »: every seeded charge gets its Payment and receipt number (the function the migration ran:
  // charges already numbered are skipped), and Léa Bernard asked for a refund of her 20 € gift to « Lames de Brume »:
  // she meant to give 10 € (« Remboursement demandé », for the staff in AD-12). Written once.
  {
    // Receipts are frozen when issued: the issuer and the legal notice's link of today.
    const legalUrl = `${(process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',')[0].trim()}/mentions-legales`;
    await prisma.$queryRaw`SELECT ep_payments_from_earnings(${RECEIPT_ISSUER}, ${legalUrl})`;
    const lea = await prisma.account.findUnique({ where: { profileSlug: 'mc1-lea-b' }, select: { id: true } });
    const gift = await prisma.payment.findFirst({ where: { refId: '00000000-0000-7000-8000-000000001821' }, select: { id: true } });
    if (lea && gift && (await prisma.refundRequest.count({ where: { paymentId: gift.id } })) === 0) {
      await prisma.refundRequest.create({
        data: { paymentId: gift.id, requesterId: lea.id, reason: 'wrong_amount', details: "Je voulais donner 10 €, j'ai saisi 20 € par erreur." },
      });
    }
  }

  // AD-12 « Finances »: a chargeback on one of the gifts to « Lames de Brume » (the bank says the card was used without
  // its holder's consent; evidence due in 9 days), held from Camille's balance as the ledger does it (an entry reversing
  // the earning against its own split version); and one correction of Camille's balance by the admin (the commission
  // of November's payout was taken twice: the excess goes back to her as it is, a correction being no revenue, so no new
  // commission on it), with its audit row (the AD-10 log gets it from the trigger). Written once.
  {
    const admin = await prisma.account.findFirst({ where: { role: 'admin', deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    const camille = await prisma.account.findUnique({ where: { profileSlug: 'dr1-camille-roux' }, select: { id: true } });
    const lames = await prisma.work.findUnique({ where: { slug: 'lames-de-brume' }, select: { id: true } });
    const lea = await prisma.account.findUnique({ where: { profileSlug: 'mc1-lea-b' }, select: { id: true } });
    const pspDisputeId = 'dp_seed_lames_1';
    if (lames && !(await prisma.dispute.findUnique({ where: { pspDisputeId } }))) {
      const p = await prisma.payment.findFirst({
        where: { scope: 'project', scopeId: lames.id, status: 'paid', kind: 'donation', earningId: { not: null }, refundedCents: 0, ...(lea && { payerId: { not: lea.id } }), disputes: { none: {} } },
        orderBy: { paidAt: 'desc' },
        include: { earning: true },
      });
      if (p?.earning) {
        const at = new Date(Date.now() - 2 * 24 * 3600 * 1000);
        const o = p.earning;
        await prisma.earning.create({
          data: {
            kind: o.kind, scope: o.scope, scopeId: o.scopeId, amountCents: -p.amountCents, currency: o.currency, earnedAt: at, providerRef: pspDisputeId,
            subscriptionId: o.subscriptionId, donationId: o.donationId, tierId: o.tierId, reason: 'dispute', splitId: o.splitId, reversesId: o.id,
          },
        });
        await prisma.dispute.create({
          data: { paymentId: p.id, pspDisputeId, status: 'evidence_required', amountCents: p.amountCents, reason: 'fraudulent', dueBy: new Date(Date.now() + 9 * 24 * 3600 * 1000), createdAt: at },
        });
      }
    }
    const key = '00000000-0000-7000-8000-00000000ad12';
    if (admin && camille && !(await prisma.financeAudit.findUnique({ where: { idempotencyKey: key } }))) {
      const reason = "Commission du versement du 1er novembre prélevée deux fois : l'écart vous est reversé tel quel, sans nouvelle commission.";
      await prisma.$transaction([
        prisma.balanceAdjustment.create({ data: { creatorId: camille.id, amountCents: 640, reason, adminId: admin.id } }),
        prisma.financeAudit.create({ data: { actorId: admin.id, action: 'balance_adjusted', targetType: 'account', targetId: camille.id, amountCents: 640, reason, idempotencyKey: key } }),
      ]);
    }
  }

  // DR-9: pre-active chapter/illustration Reaction fixtures — upsert on the model's own unique key
  // so reseeding never accumulates duplicates.
  for (const r of REACTIONS) {
    const account = await prisma.account.findUnique({ where: { profileSlug: r.accountSlug } });
    if (!account) continue;
    let targetId;
    if (r.targetType === 'chapter') {
      const work = await prisma.work.findUnique({ where: { slug: r.workSlug } });
      const chapter = work ? await prisma.chapter.findFirst({ where: { workId: work.id, number: r.chapterNumber } }) : null;
      targetId = chapter ? chapter.id : null;
    } else {
      targetId = r.illustrationId;
    }
    if (!targetId) continue;
    await prisma.reaction.upsert({
      where: { accountId_targetType_targetId_kind: { accountId: account.id, targetType: r.targetType, targetId, kind: r.kind } },
      create: { accountId: account.id, targetType: r.targetType, targetId, kind: r.kind },
      update: {},
    });
  }
}

// Studio demo (owner, 2026-12-13) — its own project, rebuilt each run; see seed-studio-demo.js.
const { seedStudioDemo } = require('./seed-studio-demo');

// AD-2: a few reports so the « Signalements » queue is populated (one per status group), idempotent.
async function seedReports() {
  const reporters = await prisma.account.findMany({ where: { profileSlug: { in: ['dr1-yuki-moreau', 'dr1-camille-roux'] } } });
  const theo = await prisma.account.findUnique({ where: { profileSlug: 'mc1-theo-m' } });
  const work = await prisma.work.findFirst({ where: { publishedAt: { not: null } }, orderBy: { createdAt: 'asc' }, select: { id: true, title: true, slug: true } });
  if (reporters.length < 2 || !theo || !work) return;
  const rows = [
    { reporterId: reporters[0].id, targetType: 'profile', targetId: theo.id, reason: 'usurpation', details: "Ce profil reprend les planches d'une autre personne.", status: 'queued', targetTitle: theo.displayName, targetPath: `/${theo.profileSlug}` },
    { reporterId: reporters[1].id, targetType: 'work', targetId: work.id, reason: 'spam', details: 'Le résumé contient des liens publicitaires.', status: 'reviewing', targetTitle: work.title, targetPath: `/oeuvre/${work.slug}` },
    { reporterId: reporters[1].id, targetType: 'profile', targetId: theo.id, reason: 'contenu_sensible', details: null, status: 'dismissed', targetTitle: theo.displayName, targetPath: `/${theo.profileSlug}`, resolutionAction: 'dismiss', resolutionNote: 'Contenu conforme à la charte.', resolvedAt: new Date() },
  ];
  for (const r of rows) {
    const exists = await prisma.report.findFirst({ where: { reporterId: r.reporterId, targetType: r.targetType, targetId: r.targetId, reason: r.reason } });
    if (exists) continue;
    const report = await prisma.report.create({ data: r });
    // The decision lands in the append-only history too.
    if (r.resolutionAction) {
      await prisma.reportAction.create({ data: { reportId: report.id, actorId: null, action: r.resolutionAction, note: r.resolutionNote } });
      // ...and the person who filed it heard the decision (same copy as ReportsAdminService.tellReporter).
      await prisma.notification.create({
        data: { recipientId: r.reporterId, type: 'report_outcome', refId: report.id, message: `Votre signalement sur « ${r.targetTitle} » a été examiné : l'équipe éditoriale n'a pas relevé de manquement aux règles.` },
      });
    }
  }
}

// AD-14: a small inbox for « Assistance »: one new bug report with its technical context, one open account problem
// with a note, one resolved question with the reply that closed it. Idempotent on the message text.
async function seedSupportTickets() {
  const yuki = await prisma.account.findUnique({ where: { profileSlug: 'dr1-yuki-moreau' } });
  const staff = await prisma.account.findFirst({ where: { role: 'maintainer', deletedAt: null }, select: { id: true } });
  const rows = [
    { category: 'bug', accountId: yuki?.id, name: yuki?.displayName ?? 'Yuki Moreau', email: yuki?.email ?? 'yuki@example.com', status: 'new', message: "Le lecteur se fige quand j'ouvre la planche 3 du chapitre 2.\nJ'ai essayé sur deux navigateurs.", context: { url: '/oeuvre/neon-sutra/chapitre-2', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Firefox/128.0', requestId: 'req-7c1e3a' } },
    { category: 'account', name: 'Camille Roux', email: 'camille.roux@example.com', status: 'open', message: "Je ne reçois plus l'e-mail de confirmation de mon adresse.", events: [{ kind: 'note', body: 'Vérifié : le message est parti, probablement dans les courriers indésirables.' }] },
    { category: 'general', name: 'Théo Martin', email: 'theo.martin@example.com', status: 'resolved', message: 'Comment ajouter une personne à mon projet de manga ?', events: [{ kind: 'reply', body: "Depuis la page du projet, ouvrez l'onglet Membres puis invitez la personne par son profil." }] },
  ];
  for (const { events = [], ...r } of rows) {
    if (await prisma.supportTicket.findFirst({ where: { message: r.message }, select: { id: true } })) continue;
    const t = await prisma.supportTicket.create({ data: r });
    for (const e of events) await prisma.supportTicketEvent.create({ data: { ticketId: t.id, actorId: staff?.id ?? null, ...e } });
  }
}

// AD-4: one revoked illustration so the « Contenus » console's « Masqué » filter and the revoked banner have a
// real case (the AD-2 report above already makes a work « Signalé »). Reversible; idempotent through its audit row.
async function seedModeration() {
  const admin = await prisma.account.findFirst({ where: { role: 'admin' }, select: { id: true } });
  const id = FID['dr5-illus-12']; // « Spectre d'avril »
  if (!admin || (await prisma.moderationAction.findFirst({ where: { targetType: 'illustration', targetId: id }, select: { id: true } }))) return;
  const { count } = await prisma.illustration.updateMany({ where: { id, moderationStatus: 'visible' }, data: { moderationStatus: 'hidden' } });
  if (!count) return;
  await prisma.moderationAction.create({
    data: {
      targetType: 'illustration', targetId: id, action: 'hide', actorId: admin.id, actorWasStaff: true,
      note: "Reprise non créditée d'une illustration publiée ailleurs. Elle sera rétablie dès réception de l'autorisation de l'artiste d'origine.",
    },
  });
}

// AD-6: one banned account (no published content) so the « Utilisateurs » console's « Banni » filter and the
// Débannir action have a real case. Idempotent: the account is upserted, the sanction only created when it has none.
async function seedBan() {
  const admin = await prisma.account.findFirst({ where: { role: 'admin' }, select: { id: true } });
  if (!admin) return;
  const at = new Date('2026-12-01T10:00:00Z');
  const account = await prisma.account.upsert({
    where: { email: 'lucas.perrin@seed.encre-et-plume.local' },
    create: { email: 'lucas.perrin@seed.encre-et-plume.local', displayName: 'Lucas Perrin', passwordHash: bcrypt.hashSync('password123', 10), profileSlug: 'ad6-lucas-perrin', birthdate: new Date('1998-06-12'), emailVerifiedAt: at, bannedAt: at },
    update: {},
  });
  if (await prisma.sanction.findFirst({ where: { userId: account.id }, select: { id: true } })) return;
  await prisma.sanction.create({
    data: { userId: account.id, type: 'ban', reason: "Messages injurieux répétés envers d'autres membres, malgré deux avertissements.", sourceContext: 'profil', sourceId: account.id, startsAt: at, actorId: admin.id },
  });
}

// AD-13: the lower levels and the appeals queue. A warning to acknowledge, a running 7-day suspension, and a pending
// appeal on it and on Lucas Perrin's ban (a decided one is left to the staff to produce). Idempotent per account.
// The `suspended:` Redis flag is not seeded: the nightly sweep (or the next suspension write) sets it.
async function seedSanctions() {
  const admin = await prisma.account.findFirst({ where: { role: 'admin' }, select: { id: true } });
  if (!admin) return;
  const now = Date.now();
  const mk = (email, displayName, slug) =>
    prisma.account.upsert({
      where: { email },
      create: { email, displayName, passwordHash: bcrypt.hashSync('password123', 10), profileSlug: slug, birthdate: new Date('1996-03-04'), emailVerifiedAt: new Date(now) },
      update: {},
    });
  const warned = await mk('mathilde.roux@seed.encre-et-plume.local', 'Mathilde Roux', 'ad13-mathilde-roux');
  const suspended = await mk('hugo.meyer@seed.encre-et-plume.local', 'Hugo Meyer', 'ad13-hugo-meyer');
  if (!(await prisma.sanction.findFirst({ where: { userId: warned.id }, select: { id: true } }))) {
    await prisma.sanction.create({ data: { userId: warned.id, type: 'warning', reason: 'Ton agressif dans les commentaires de la planche 4 de « Spectres d’avril ».', sourceContext: 'profil', sourceId: warned.id, startsAt: new Date(now - 2 * 86_400_000), actorId: admin.id } });
  }
  if (!(await prisma.sanction.findFirst({ where: { userId: suspended.id }, select: { id: true } }))) {
    const s = await prisma.sanction.create({ data: { userId: suspended.id, type: 'suspension', reason: 'Publication répétée de liens promotionnels dans les commentaires.', sourceContext: 'profil', sourceId: suspended.id, startsAt: new Date(now - 86_400_000), endsAt: new Date(now + 6 * 86_400_000), actorId: admin.id } });
    await prisma.appeal.create({ data: { sanctionId: s.id, userId: suspended.id, message: 'Les liens menaient vers ma propre page de portfolio, je ne savais pas que c’était interdit. Je ne le referai pas.', createdAt: new Date(now - 3_600_000) } });
  }
  const ban = await prisma.sanction.findFirst({ where: { type: 'ban', user: { email: 'lucas.perrin@seed.encre-et-plume.local' }, appeal: null }, select: { id: true, userId: true } });
  if (ban) await prisma.appeal.create({ data: { sanctionId: ban.id, userId: ban.userId, message: 'Je reconnais mes messages et je m’en excuse. Je demande une seconde chance.', createdAt: new Date(now - 7_200_000) } });
}

// AD-3: two unverified editor accounts with a pending verification request (the admin « Comptes éditeurs » queue)
// and one already approved, idempotent (a request per account is only created when it has none).
// PE-5: a fortnight of daily reads per public work (the F-23 rollup series), the last week climbing for
// some titles and flat or falling for others, so « Tendances » shows both lists. Idempotent (upsert SETS).
async function seedTrends() {
  const shape = {
    'spectres-davril': [20, 52],
    'lames-de-brume': [30, 44],
    onibi: [24, 31],
    'encre-blanche': [18, 38],
    'neon-sutra': [60, 62],
    vertige: [40, 22],
  };
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (const [slug, [before, now]] of Object.entries(shape)) {
    const work = await prisma.work.findUnique({ where: { slug }, select: { id: true } });
    if (!work) continue;
    for (let back = 1; back <= 14; back++) {
      const day = new Date(today.getTime() - back * 864e5);
      const value = (back <= 7 ? now : before) + ((back * 7) % 5);
      await prisma.dailyStat.upsert({
        where: { day_metric_dim: { day, metric: 'reads', dim: work.id } },
        create: { day, metric: 'reads', dim: work.id, value },
        update: { value },
      });
    }
  }
}

async function seedEditorAccounts() {
  const hash = bcrypt.hashSync('password123', 10);
  const admin = await prisma.account.findFirst({ where: { role: 'admin' }, select: { id: true } });
  const editors = [
    { email: 'editions.kodama@seed.encre-et-plume.local', displayName: 'Mathilde Vasseur', slug: 'ad3-mathilde-vasseur', house: 'Éditions Kodama', website: 'https://editions-kodama.example.fr', message: "Maison indépendante spécialisée dans le manga d'auteur, nous lançons une collection seinen et cherchons de nouveaux talents francophones.", status: 'pending' },
    { email: 'atelier.hoshi@seed.encre-et-plume.local', displayName: 'Antoine Lefèvre', slug: 'ad3-antoine-lefevre', house: 'Atelier Hoshi', website: null, message: 'Petite structure de bande dessinée numérique, nous souhaitons repérer des séries courtes à adapter en recueil.', status: 'pending' },
    { email: 'maison.tsubaki@seed.encre-et-plume.local', displayName: 'Sophie Marchand', slug: 'ad3-sophie-marchand', house: 'Maison Tsubaki', website: 'https://maison-tsubaki.example.fr', message: null, status: 'approved' },
  ];
  for (const e of editors) {
    const approved = e.status === 'approved';
    const account = await prisma.account.upsert({
      where: { email: e.email },
      create: { email: e.email, displayName: e.displayName, passwordHash: hash, profileSlug: e.slug, role: 'editor', verified: approved, birthdate: new Date('1985-03-20'), emailVerifiedAt: new Date() },
      update: {},
    });
    // Task 35: an approved house has its « Ma maison » row (the migration backfills existing databases).
    if (approved) await prisma.publisherHouse.upsert({ where: { accountId: account.id }, create: { accountId: account.id, name: e.house, website: e.website }, update: {} });
    if (await prisma.editorVerificationRequest.findFirst({ where: { accountId: account.id }, select: { id: true } })) continue;
    await prisma.editorVerificationRequest.create({
      data: { accountId: account.id, houseName: e.house, website: e.website, message: e.message, status: e.status, decidedAt: approved ? new Date() : null, decidedById: approved ? admin?.id ?? null : null },
    });
  }

  // PE-2 radar: the verified house declares its editorial line (its profile tags), and a few seed
  // creators gain readers 40 and 5 days ago so « abonnés » and « croissance » read like a real month.
  const tsubaki = await prisma.account.findUnique({ where: { email: 'maison.tsubaki@seed.encre-et-plume.local' }, select: { id: true } });
  if (tsubaki) await prisma.profile.upsert({ where: { accountId: tsubaki.id }, create: { accountId: tsubaki.id, tags: ['Seinen', 'Josei', 'Fantastique'] }, update: { tags: ['Seinen', 'Josei', 'Fantastique'] } });
  // PE-1 « Votre vitrine »: the house's three slots in the « Sélection éditeur » rail, in its editorial line.
  if (tsubaki) {
    await prisma.editorPick.deleteMany({ where: { editorId: tsubaki.id } });
    const vitrine = [['lames-de-brume', 'Lames de Brume'], ['spectres-davril', "Spectres d'Avril"], ['encre-blanche', 'Encre Blanche']];
    for (const [order, [slug, title]] of vitrine.entries()) {
      const w = await prisma.work.findUnique({ where: { slug }, select: { id: true } });
      if (w) await prisma.editorPick.create({ data: { editorId: tsubaki.id, workId: w.id, order, blurb: `« ${title} » repéré par Maison Tsubaki` } });
    }
  }
  // PE-6: Maison Tsubaki organizes the seeded prize (so its entries can be managed) and has one contest in preparation,
  // submitted yesterday for the staff's approval (AD-9 « En attente »).
  if (tsubaki) {
    const brief = { contentTypes: ['manga', 'illustration'], lengthTypes: ['oneshot', 'court'], genres: ['Seinen'], level: 'ouvert', participation: 'solo', winnerCount: 3, judgingCriteria: ['Narration', 'Dessin', 'Originalité'], scoreScale: 10 };
    await prisma.contest.update({ where: { id: FID['dr2-contest-1'] }, data: { organizerId: tsubaki.id, branding: 'Maison Tsubaki', ...brief } }); // PE-6: presented by the house
    const draft = { category: 'CONCOURS', title: 'Prix Tsubaki du premier chapitre', subtitle: 'Concours en préparation', ctaLabel: 'Participer', href: '/concours', theme: 'Premier chapitre', description: '<p>Un premier chapitre de 20 à 40 planches, au regard de notre ligne seinen.</p>', prizes: ["1re place : un contrat d'édition", '2e place : un accompagnement éditorial'], endsAt: inDays(60), organizerId: tsubaki.id, publishedAt: null, submittedAt: inDays(-1), ...brief, genres: ['Seinen', 'Fantastique'], contentTypes: ['manga'] };
    await prisma.contest.upsert({ where: { id: '00000000-0000-7000-8000-000000000102' }, create: { id: '00000000-0000-7000-8000-000000000102', ...draft }, update: draft });
  }
  // AD-9: a platform contest (no organizer account, drafted by staff), and a jury member appointed to the seeded prize.
  const platformId = '00000000-0000-7000-8000-000000000103';
  const platform = { category: 'CONCOURS', title: 'Prix de la plateforme : le regard neuf', subtitle: 'Concours en préparation', ctaLabel: 'Participer', href: `/concours/${platformId}`, theme: 'Le regard neuf', description: '<p>Une illustration ou un one-shot qui porte un regard neuf sur un genre établi.</p>', prizes: ['1re place : une mise en avant sur la page d\'accueil', '2e place : un entretien avec la rédaction'], endsAt: inDays(45), organizerId: null, publishedAt: null, contentTypes: ['manga', 'illustration'], lengthTypes: ['oneshot', 'illustration-seule'], genres: [], level: 'ouvert', participation: 'solo', winnerCount: 2, judgingCriteria: ['Originalité', 'Dessin', 'Respect du thème'], scoreScale: 10 };
  await prisma.contest.upsert({ where: { id: platformId }, create: { id: platformId, ...platform }, update: platform });
  await prisma.contest.update({ where: { id: FID['dr2-contest-1'] }, data: { publicWeight: 30 } });
  const juror = await prisma.account.findUnique({ where: { profileSlug: 'dr1-yuki-moreau' }, select: { id: true } });
  if (juror && admin) await prisma.contestReviewer.upsert({ where: { contestId_accountId: { contestId: FID['dr2-contest-1'], accountId: juror.id } }, create: { contestId: FID['dr2-contest-1'], accountId: juror.id, addedById: admin.id }, update: {} });
  const day = 86_400_000;
  const gains = [
    ['dr1-yuki-moreau', ['mc1-theo-m', 'mc1-lea-b'], 40],
    ['dr1-yuki-moreau', ['mc1-hugo-d'], 5],
    ['dr1-camille-roux', ['mc1-theo-m'], 40],
  ];
  for (const [creatorSlug, followerSlugs, ago] of gains) {
    const creator = await prisma.account.findUnique({ where: { profileSlug: creatorSlug }, select: { id: true } });
    const followers = await prisma.account.findMany({ where: { profileSlug: { in: followerSlugs } }, select: { id: true } });
    if (creator) await prisma.follow.createMany({ data: followers.map((f) => ({ followerId: f.id, creatorId: creator.id, createdAt: new Date(Date.now() - ago * day) })), skipDuplicates: true });
  }

  // PE-4: Maison Tsubaki's proposals, one in negotiation and one signed, each with its who/when history.
  // Idempotent: skipped once the house has a proposal for that talent.
  if (!tsubaki) return;
  const contracts = [
    {
      talentSlug: 'dr1-yuki-moreau', workSlug: 'lames-de-brume', scope: 'Lames de Brume, édition papier des tomes 1 et 2', contractType: 'edition', amountCents: 400000, royaltyBps: 800,
      message: 'Votre trait sur Lames de Brume correspond à notre nouvelle collection seinen. Nous aimerions en publier une édition papier en librairie.',
      steps: [['proposed', 'editor', 12], ['negotiation', 'talent', 9]],
    },
    {
      talentSlug: 'dr1-camille-roux', scope: 'Vertige, scénario d\'un tome inédit', contractType: 'commande', amountCents: 250000, royaltyBps: null,
      message: 'Nous cherchons une plume pour un tome inédit de Vertige, à paraître au printemps.',
      steps: [['proposed', 'editor', 30], ['negotiation', 'editor', 25], ['signed', 'talent', 20]],
    },
  ];
  for (const c of contracts) {
    const talent = await prisma.account.findUnique({ where: { profileSlug: c.talentSlug }, select: { id: true } });
    // CS-11: the Lames de Brume offer binds the shared title, so Camille co-signs it with Yuki.
    const work = c.workSlug ? await prisma.work.findUnique({ where: { slug: c.workSlug }, select: { id: true } }) : null;
    if (talent && work) await prisma.contractProposal.updateMany({ where: { editorId: tsubaki.id, talentId: talent.id, scope: c.scope, workId: null }, data: { workId: work.id } });
    if (!talent || (await prisma.contractProposal.findFirst({ where: { editorId: tsubaki.id, talentId: talent.id }, select: { id: true } }))) continue;
    const at = (ago) => new Date(Date.now() - ago * day);
    const [last] = c.steps.slice(-1);
    await prisma.contractProposal.create({
      data: {
        editorId: tsubaki.id, talentId: talent.id, houseName: 'Maison Tsubaki', scope: c.scope, contractType: c.contractType,
        amountCents: c.amountCents, royaltyBps: c.royaltyBps, message: c.message, status: last[0], workId: work?.id ?? null,
        createdAt: at(c.steps[0][2]), signedAt: last[0] === 'signed' ? at(last[2]) : null,
        events: { create: c.steps.map(([status, side, ago]) => ({ status, actorId: side === 'editor' ? tsubaki.id : talent.id, at: at(ago) })) },
      },
    });
  }
}

// CS-11 « Droits & licence » for the two co-authored studio projects: Lames de Brume is fully accepted (its chapters
// publish), Spectres d'Avril changed its terms last week and still waits on Inès. Idempotent: skipped once a work has
// an agreement. Each step also lands in the group history, as the service writes it.
async function seedRights() {
  const day = 86_400_000;
  const all = { publication: true, promotion: true, concours: true, espace_editeurs: true };
  const rows = [
    { slug: 'lames-de-brume', ownershipModel: 'equal', clauses: all, notes: null, acceptedBy: null, daysAgo: 40 },
    {
      slug: 'spectres-davril', ownershipModel: 'by_revenue_share', clauses: { ...all, concours: false },
      notes: "L'univers et les personnages restent communs au groupe. Les extraits promotionnels sont choisis ensemble avant chaque sortie.",
      acceptedBy: ['dr1-camille-roux', 'mc1-noe-p'], daysAgo: 6,
    },
  ];
  for (const r of rows) {
    const project = await prisma.project.findUnique({ where: { slug: r.slug }, select: { id: true, ownerId: true, workId: true } });
    if (!project || (await prisma.rightsAgreement.findFirst({ where: { workId: project.workId }, select: { id: true } }))) continue;
    const members = await prisma.workCreator.findMany({ where: { workId: project.workId, retiredAt: null }, select: { accountId: true, account: { select: { profileSlug: true } } } });
    const at = new Date(Date.now() - r.daysAgo * day);
    const base = { projectId: project.id, workId: project.workId };
    const agreement = await prisma.rightsAgreement.create({
      data: { workId: project.workId, version: 1, ownershipModel: r.ownershipModel, clauses: r.clauses, notes: r.notes, createdById: project.ownerId, createdAt: at },
    });
    await prisma.groupEvent.create({ data: { ...base, actorId: project.ownerId, kind: 'rights_changed', after: { version: 1, ownershipModel: r.ownershipModel, clauses: r.clauses }, createdAt: at } });
    // The withdrawn clauses the promotion and editor-space surfaces filter on (RightsService keeps them in step).
    await prisma.work.update({ where: { id: project.workId }, data: { rightsOptOuts: Object.keys(r.clauses).filter((k) => r.clauses[k] === false) } });
    for (const [i, m] of members.entries()) {
      if (r.acceptedBy && !r.acceptedBy.includes(m.account.profileSlug)) continue;
      const when = new Date(at.getTime() + (i + 1) * 3_600_000);
      await prisma.rightsConsent.create({ data: { agreementId: agreement.id, accountId: m.accountId, agreementVersion: 1, acceptedAt: when } });
      await prisma.groupEvent.create({ data: { ...base, actorId: m.accountId, subjectId: m.accountId, kind: 'rights_consented', after: { version: 1 }, createdAt: when } });
    }
  }
}

// PUB-2: a small thread on the first published illustration and chapter, idempotent (skipped once the target has comments).
async function seedComments() {
  const authors = await prisma.account.findMany({ where: { profileSlug: { in: ['dr1-yuki-moreau', 'dr1-camille-roux', 'mc1-theo-m'] } }, orderBy: { profileSlug: 'asc' } });
  if (authors.length < 3) return;
  const [camille, theo, yuki] = authors;
  const illustration = await prisma.illustration.findFirst({ where: { publishedAt: { not: null } }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  const chapter = await prisma.chapter.findFirst({ where: { status: 'published', allowComments: true, work: { publishedAt: { not: null } } }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  const threads = [
    illustration && { targetType: 'illustration', targetId: illustration.id, top: [[camille, "Les ombres à l'encre sont superbes, on sent le geste du pinceau."], [theo, 'La palette est très cohérente avec le reste de la série.']], reply: [yuki, 'Merci beaucoup pour ce retour !'] },
    chapter && { targetType: 'chapter', targetId: chapter.id, top: [[yuki, "Cette fin de chapitre m'a donné envie de lire la suite tout de suite."], [camille, 'Le rythme des dernières planches est parfait.']], reply: [theo, 'Rendez-vous au prochain chapitre.'] },
  ].filter(Boolean);
  for (const t of threads) {
    if (await prisma.comment.findFirst({ where: { targetType: t.targetType, targetId: t.targetId }, select: { id: true } })) continue;
    const parents = [];
    for (const [author, body] of t.top) {
      parents.push(await prisma.comment.create({ data: { targetType: t.targetType, targetId: t.targetId, authorId: author.id, body, heartCount: 1 } }));
      await prisma.commentHeart.create({ data: { commentId: parents[parents.length - 1].id, accountId: t.reply[0].id } });
    }
    await prisma.comment.create({ data: { targetType: t.targetType, targetId: t.targetId, authorId: t.reply[0].id, body: t.reply[1], parentId: parents[0].id } });
  }
}

// AD-10: session events for two demo members so « Mon activité » and the staff « Journal d'activité » have real rows
// (the audit records above reach the log through their triggers). Documentation IPs (RFC 5737). Idempotent per account.
async function seedActionLog() {
  const people = await prisma.account.findMany({ where: { profileSlug: { in: ['dr1-yuki-moreau', 'dr1-camille-roux'] } }, select: { id: true, profileSlug: true } });
  const day = 86_400_000;
  const now = Date.now();
  const firefox = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) Gecko/20100101 Firefox/133.0';
  const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1';
  for (const p of people) {
    if (await prisma.userActionLog.findFirst({ where: { actorId: p.id, action: 'login' }, select: { id: true } })) continue;
    const ip = p.profileSlug === 'dr1-yuki-moreau' ? '203.0.113.24' : '198.51.100.7';
    const rows = [
      { action: 'signup', at: 60, ip, userAgent: firefox },
      { action: 'login', at: 59, ip, userAgent: firefox },
      { action: 'profile_update', at: 59 },
      { action: 'preferences_update', at: 30 },
      { action: 'logout', at: 30, ip, userAgent: firefox },
      { action: 'login', at: 2, ip: '192.0.2.41', userAgent: safari },
      { action: 'profile_update', at: 1 },
    ];
    await prisma.userActionLog.createMany({
      data: rows.map((r, i) => ({ actorId: p.id, action: r.action, ip: r.ip ?? null, userAgent: r.userAgent ?? null, createdAt: new Date(now - r.at * day + i * 60_000) })),
    });
  }
}

main()
  .then(() => seedComments().catch((err) => console.warn('[seed] comments failed (non-fatal):', err.message)))
  .then(() => seedEditorAccounts().catch((err) => console.warn('[seed] editor accounts failed (non-fatal):', err.message)))
  .then(() => seedReports().catch((err) => console.warn('[seed] reports failed (non-fatal):', err.message)))
  .then(() => seedSupportTickets().catch((err) => console.warn('[seed] support tickets failed (non-fatal):', err.message)))
  .then(() => seedBan().catch((err) => console.warn('[seed] ban failed (non-fatal):', err.message)))
  .then(() => seedSanctions().catch((err) => console.warn('[seed] sanctions failed (non-fatal):', err.message)))
  .then(() => seedModeration().catch((err) => console.warn('[seed] moderation failed (non-fatal):', err.message)))
  .then(() => seedTrends().catch((err) => console.warn('[seed] trends failed (non-fatal):', err.message)))
  .then(() => seedRights().catch((err) => console.warn('[seed] rights failed (non-fatal):', err.message)))
  .then(() => seedStudioDemo(prisma).catch((err) => console.warn('[seed] studio demo failed (non-fatal):', err.message)))
  .then(() => seedActionLog().catch((err) => console.warn('[seed] action log failed (non-fatal):', err.message)))
  // PUB-1: every seeded chapter online carries its first-publication marker and go-live time, like the migration's backfill.
  .then(() =>
    prisma.$executeRaw`UPDATE "Chapter" SET "firstPublishedAt" = COALESCE("announcedAt", "publishAt"), "onlineAt" = COALESCE("onlineAt", "announcedAt", "publishAt") WHERE "status" = 'published' AND "firstPublishedAt" IS NULL`.catch((err) =>
      console.warn('[seed] chapter publication markers failed (non-fatal):', err.message),
    ),
  )
  .catch((err) => {
    process.stderr.write(String(err) + '\n');
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
