/* eslint-disable */
// Studio demo (owner, 2026-12-13): « Lame de fond », a manga owned by the demo login (Camille Roux) that
// fills every Studio screen the redesign draws — a finished chapter ready to publish, a chapter in production with planches
// at every stage (a double page, holders, due dates, one late, open corrections), an empty planned chapter,
// real planche images in MinIO for the Atelier, and a relay journal.
//
// Idempotent: the project is found by slug and its board, files, corrections and journal are rebuilt from
// scratch each run. Out of the public catalogue (Work.publishedAt stays null), so catalogue/home e2e fixtures
// are untouched. Nothing is published, then: a `published` chapter on a work outside the catalogue is a state no
// product flow writes (a publish puts the work in the catalogue), and it read as « online » to the CS-16 delete
// while the Studio said « not online » (owner, 2026-12-17: « a project that is not yet published » refused). Storage is best-effort: without S3 the planches simply have no image.
const { S3Client, PutObjectCommand, DeleteObjectsCommand } = require('@aws-sdk/client-s3');

const SLUG = 'lame-de-fond';
const KEY_PREFIX = 'asset/demo-lame-de-fond/';
const DAY = 86_400_000;
const at = (days, hours = 0) => new Date(Date.now() + days * DAY + hours * 3_600_000);

// Panel layouts (x, y, w, h in a 1400×1900 page): a few classic manga grids.
const LAYOUTS = [
  [[70, 70, 1260, 560], [70, 660, 610, 560], [720, 660, 610, 560], [70, 1250, 1260, 580]],
  [[70, 70, 610, 820], [720, 70, 610, 400], [720, 500, 610, 390], [70, 920, 1260, 910]],
  [[70, 70, 1260, 380], [70, 480, 400, 700], [500, 480, 830, 700], [70, 1210, 830, 620], [930, 1210, 400, 620]],
];

function pageSvg(width, label, style, layoutIndex) {
  const ink = style === 'nemu' ? '#9a9a99' : '#16130f';
  const stroke = style === 'nemu' ? 4 : 9;
  const dash = style === 'nemu' ? ' stroke-dasharray="18 10"' : '';
  const pages = width > 1400 ? [0, 1400] : [0];
  const panels = pages
    .flatMap((dx, i) => LAYOUTS[(layoutIndex + i) % LAYOUTS.length].map(([x, y, w, h]) => [x + dx, y, w, h]))
    .map(([x, y, w, h], i) => {
      const hatch = style !== 'nemu' && i % 3 === 1
        ? `<rect x="${x + 6}" y="${y + 6}" width="${w - 12}" height="${h - 12}" fill="url(#h)"/>`
        : '';
      return `${hatch}<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${ink}" stroke-width="${stroke}"${dash}/>`;
    })
    .join('');
  const fold = width > 1400 ? `<line x1="1400" y1="0" x2="1400" y2="1900" stroke="#c9c9c8" stroke-width="3"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="1900" viewBox="0 0 ${width} 1900">
  <defs><pattern id="h" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <line x1="0" y1="0" x2="0" y2="22" stroke="#16130f" stroke-width="3" opacity="0.35"/></pattern></defs>
  <rect width="100%" height="100%" fill="#ffffff"/>${panels}${fold}
  <text x="${width - 60}" y="1870" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="700" fill="${ink}">${label}</text>
</svg>`;
}

async function renderPng(width, label, style, layoutIndex) {
  const sharp = require('sharp');
  return sharp(Buffer.from(pageSvg(width, label, style, layoutIndex))).png({ compressionLevel: 9 }).toBuffer();
}

function s3() {
  if (!process.env.S3_ENDPOINT && !process.env.S3_BUCKET) return null;
  const endpoint = process.env.S3_ENDPOINT || '';
  return {
    bucket: process.env.S3_BUCKET || 'encre-et-plume-media',
    client: new S3Client({
      region: process.env.S3_REGION || 'us-east-1',
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID || '', secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '' },
      ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    }),
  };
}

// Chapter 2 « La rencontre »: what each planche shows. `holder` = « la main » (first assignee).
const CH2 = [
  { title: 'Le quai, au matin', stage: 'valide', art: 'encrage' },
  { title: 'Aya attend', stage: 'valide', art: 'encrage' },
  { title: 'Le cargo', stage: 'valide', art: 'encrage', double: true },
  { title: 'Trois heures de retard', stage: 'valide', art: 'encrage' },
  { title: 'Kenji arrive', stage: 'valide', art: 'encrage' },
  { title: 'Il ne viendra pas', stage: 'encrage', art: 'encrage', holder: 'camille', due: 4, version: 5 },
  // CS-19 Q3: Yuki (no « Fusion ») imported a NEW encrage for it; the link waits for Camille's « Intégrer ».
  { title: 'Un pas dans la flaque', stage: 'encrage', art: 'nemu', holder: 'camille', due: 9, proposedFile: { by: 'yuki', kind: 'encrage' } },
  // CS-19: Yuki (no « Fusion ») proposed the corrected nemu; it waits for Camille to integrate it.
  { title: 'Champ / contrechamp', stage: 'corrections', art: 'nemu', holder: 'yuki', due: -2, corrections: 3, proposed: { by: 'yuki', note: 'Bulle coupée après « désolé », Kenji recentré' } },
  { title: 'Le silence de Kenji', stage: 'nemu', art: 'nemu', holder: 'theo', due: 6 },
  { title: 'Retour au cargo', stage: 'nemu', holder: 'camille', due: 12 },
  { title: 'La marée monte', stage: 'nemu', art: 'nemu', holder: 'theo', double: true, version: 3, due: 14 },
  { title: 'Sans titre', stage: 'scenario' },
  { title: 'Sans titre', stage: 'scenario', holder: 'yuki' },
];

async function seedStudioDemo(prisma) {
  const [camille, yuki, theo] = await Promise.all(
    ['dr1-camille-roux', 'dr1-yuki-moreau', 'mc1-theo-m'].map((slug) =>
      prisma.account.findUnique({ where: { profileSlug: slug }, select: { id: true } }),
    ),
  );
  if (!camille || !yuki || !theo) {
    console.warn('[seed] studio demo skipped: a demo account is missing');
    return;
  }
  const who = { camille: camille.id, yuki: yuki.id, theo: theo.id };

  // ── Work + project + group ──────────────────────────────────────────────────
  const work = await prisma.work.upsert({
    where: { slug: SLUG },
    create: {
      slug: SLUG,
      title: 'Lame de fond',
      genre: 'Seinen',
      audienceRating: '16+',
      synopsis:
        "Aya attend sur un quai désert quelqu'un qui a promis de revenir. Kenji arrive avec trois heures de retard et une raison qu'il ne dira pas. Entre les hangars du port nord, une histoire de dettes, de marée et de ce qu'on choisit de taire.",
      hashtags: ['port', 'drame', 'huis clos', 'noir'],
    },
    update: {},
  });
  let project = await prisma.project.findUnique({ where: { slug: SLUG }, select: { id: true } });
  if (!project) {
    project = await prisma.project.create({
      data: { ownerId: camille.id, title: 'Lame de fond', kind: 'Manga', genre: 'Seinen', status: 'en cours', slug: SLUG, workId: work.id, rhythm: 'Un chapitre par mois', warnings: ['Violence', 'Addictions'] },
      select: { id: true },
    });
  }
  const team = [
    { accountId: camille.id, role: 'scenariste', order: 0, groupRole: 'leader', sharePct: 40 },
    { accountId: yuki.id, role: 'dessinateur', order: 1, groupRole: 'member', sharePct: 40 },
    { accountId: theo.id, role: 'dessinateur', order: 2, groupRole: 'member', sharePct: 20 },
  ];
  for (const m of team) {
    await prisma.workCreator.upsert({
      where: { workId_accountId: { workId: work.id, accountId: m.accountId } },
      create: { workId: work.id, ...m, permissions: ['ecriture', 'corrections'] },
      update: { role: m.role, order: m.order, groupRole: m.groupRole, sharePct: m.sharePct, retiredAt: null },
    });
  }

  // ── CS-10: the split's history and a change waiting for Yuki's consent (5D « Modification en attente ») ──
  // Rebuilt each run like the board: the versions are upserted (append-only in the app), the proposals start over.
  await prisma.groupProposal.deleteMany({ where: { workId: work.id } });
  await prisma.groupEvent.deleteMany({ where: { workId: work.id, kind: { in: ['proposal_made', 'proposal_answered'] } } });
  const byAccount = (xs) => [...xs].sort((a, b) => a.accountId.localeCompare(b.accountId));
  const split1 = byAccount([{ accountId: camille.id, pct: 60 }, { accountId: yuki.id, pct: 40 }]);
  const split2 = byAccount([{ accountId: camille.id, pct: 40 }, { accountId: yuki.id, pct: 40 }, { accountId: theo.id, pct: 20 }]);
  for (const [version, shares, createdAt] of [[1, split1, at(-120)], [2, split2, at(-60)]]) {
    await prisma.revenueSplit.upsert({
      where: { scope_scopeId_version: { scope: 'project', scopeId: work.id, version } },
      create: { scope: 'project', scopeId: work.id, version, shares, createdAt },
      update: {},
    });
  }
  // Théo joined at 0 %; Camille gave him 20 % from her own share: applied at once, no consent needed.
  await prisma.groupProposal.create({
    data: {
      projectId: project.id, workId: work.id, kind: 'split', proposerId: camille.id,
      before: [...split1, { accountId: theo.id, pct: 0 }], shares: split2, baseVersion: 1, appliedVersion: 2,
      status: 'applied', createdAt: at(-60), decidedAt: at(-60),
    },
  });
  // Now she proposes to take 5 % from Yuki for Théo: it waits for Yuki.
  const proposed = byAccount([{ accountId: camille.id, pct: 40 }, { accountId: yuki.id, pct: 35 }, { accountId: theo.id, pct: 25 }]);
  const pending = await prisma.groupProposal.create({
    data: {
      projectId: project.id, workId: work.id, kind: 'split', proposerId: camille.id, before: split2, shares: proposed,
      baseVersion: 2, status: 'pending', createdAt: at(-2), expiresAt: at(8),
    },
  });
  await prisma.groupEvent.create({
    data: { projectId: project.id, workId: work.id, actorId: camille.id, kind: 'proposal_made', after: { proposalId: pending.id, kind: 'split', before: split2, shares: proposed }, createdAt: at(-2) },
  });

  // ── Wipe the previous demo board (dependency order) ─────────────────────────
  const oldKeys = (await prisma.media.findMany({ where: { bucketKey: { startsWith: KEY_PREFIX } }, select: { bucketKey: true, variants: true } })).flatMap((m) => [
    m.bucketKey,
    ...Object.values(m.variants ?? {}).filter((k) => typeof k === 'string' && k !== m.bucketKey),
  ]);
  await prisma.correction.deleteMany({ where: { page: { projectId: project.id } } });
  await prisma.relayEvent.deleteMany({ where: { projectId: project.id } });
  await prisma.assetPageLink.deleteMany({ where: { asset: { projectId: project.id } } });
  await prisma.assetVersion.deleteMany({ where: { asset: { projectId: project.id } } });
  await prisma.asset.deleteMany({ where: { projectId: project.id } });
  await prisma.media.deleteMany({ where: { bucketKey: { startsWith: KEY_PREFIX } } });
  await prisma.pageAssignee.deleteMany({ where: { page: { projectId: project.id } } });
  await prisma.page.deleteMany({ where: { projectId: project.id } });
  await prisma.planche.deleteMany({ where: { workId: work.id } });
  await prisma.chapter.deleteMany({ where: { workId: work.id } });
  const store = s3();
  if (store && oldKeys.length) {
    await store.client.send(new DeleteObjectsCommand({ Bucket: store.bucket, Delete: { Objects: oldKeys.map((Key) => ({ Key })) } })).catch(() => {});
  }

  // ── Chapters ────────────────────────────────────────────────────────────────
  const ch1 = await prisma.chapter.create({
    data: { workId: work.id, number: 1, title: 'Le port', status: 'draft', targetPages: 8, resume: "Aya revient au port nord pour la première fois depuis dix ans. Le quai n'a pas changé ; elle, si. Elle attend un homme qui lui doit une explication et une somme qu'elle n'a jamais réclamée." },
  });
  const ch2 = await prisma.chapter.create({
    data: { workId: work.id, number: 2, title: 'La rencontre', status: 'draft', publishAt: at(17), targetPages: 18, resume: 'Kenji arrive avec trois heures de retard.' },
  });
  await prisma.chapter.create({ data: { workId: work.id, number: 3, title: 'Marée noire', status: 'draft', targetPages: 20 } });

  // ── Planches: images (best-effort), assets, pages, holders, corrections ─────
  let uploads = 0;
  async function art(label, style, double, layout) {
    if (!store) return null;
    try {
      const width = double ? 2800 : 1400;
      const body = await renderPng(width, label, style, layout);
      const media = await prisma.media.create({
        data: { ownerId: camille.id, kind: 'asset', bucketKey: 'pending', contentType: 'image/png', size: body.length, width, height: 1900, status: 'ready', visibility: 'private' },
      });
      const key = `${KEY_PREFIX}${media.id}.png`;
      await store.client.send(new PutObjectCommand({ Bucket: store.bucket, Key: key, Body: body, ContentType: 'image/png' }));
      // The F-10 derivatives the image-processing worker would write (320w thumb, 1280w web): the chemin
      // de fer draws the planche from them. Private media → the variants hold bucket keys, signed on read.
      const sharp = require('sharp');
      const variants = { orig: key };
      for (const [name, width] of [['thumb', 320], ['web', 1280]]) {
        const vKey = `${KEY_PREFIX}${media.id}-${name}.webp`;
        const vBody = await sharp(body).resize(width, undefined, { withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
        await store.client.send(new PutObjectCommand({ Bucket: store.bucket, Key: vKey, Body: vBody, ContentType: 'image/webp' }));
        variants[name] = vKey;
      }
      await prisma.media.update({ where: { id: media.id }, data: { bucketKey: key, variants } });
      uploads++;
      return media;
    } catch (err) {
      if (uploads === 0) console.warn('[seed] studio demo: no planche images (storage unreachable):', err.message);
      return null;
    }
  }

  async function addPage(chapter, position, spec, numberLabel) {
    const page = await prisma.page.create({
      data: {
        projectId: project.id,
        chapterId: chapter.id,
        title: spec.title,
        stage: spec.stage,
        position,
        fileTags: spec.double ? ['double'] : [],
        dueDate: spec.due != null ? new Date(at(spec.due).toISOString().slice(0, 10)) : null,
        createdById: camille.id,
      },
    });
    if (spec.holder) await prisma.pageAssignee.create({ data: { pageId: page.id, userId: who[spec.holder] } });
    if (!spec.art) return page;
    const media = await art(numberLabel, spec.art, spec.double, position);
    if (!media) return page;
    const versions = spec.version ?? 1;
    const proposal = spec.proposed ? await art(numberLabel, spec.art, spec.double, position + 1) : null;
    const asset = await prisma.asset.create({
      data: {
        projectId: project.id,
        type: 'dessin',
        kind: spec.art,
        filename: `${chapter.number}-${numberLabel}-${spec.art}.png`,
        currentVersion: versions,
        lastVersion: versions + (proposal ? 1 : 0),
        size: media.size,
        mediaId: media.id,
        createdAt: at(-20 + position),
      },
    });
    for (let v = 1; v <= versions; v++) {
      await prisma.assetVersion.create({ data: { assetId: asset.id, version: v, mediaId: media.id, size: media.size, authorId: who[spec.holder ?? 'yuki'], createdAt: at(-20 + position + v) } });
    }
    if (proposal) {
      // The head stays on the integrated version: what the œuvre shows is what a « Fusion » holder approved.
      await prisma.assetVersion.create({
        data: { assetId: asset.id, version: versions + 1, mediaId: proposal.id, size: proposal.size, note: spec.proposed.note, authorId: who[spec.proposed.by], status: 'proposee', createdAt: at(-0.5) },
      });
    }
    await prisma.assetPageLink.create({ data: { assetId: asset.id, pageId: page.id } });
    await prisma.page.update({ where: { id: page.id }, data: { linkedFileIds: [asset.id] } });
    const extra = spec.proposedFile ? await art(numberLabel, spec.proposedFile.kind, spec.double, position + 2) : null;
    if (extra) {
      // A proposed link is not an AssetPageLink: the planche keeps showing its nemu until a Fusion holder integrates it.
      const file = await prisma.asset.create({
        data: {
          projectId: project.id,
          type: 'dessin',
          kind: spec.proposedFile.kind,
          filename: `${chapter.number}-${numberLabel}-${spec.proposedFile.kind}-${spec.proposedFile.by}.png`,
          size: extra.size,
          mediaId: extra.id,
          createdAt: at(-0.4),
        },
      });
      await prisma.assetVersion.create({ data: { assetId: file.id, version: 1, mediaId: extra.id, size: extra.size, authorId: who[spec.proposedFile.by], createdAt: at(-0.4) } });
      await prisma.assetLinkProposal.create({ data: { assetId: file.id, pageId: page.id, proposedById: who[spec.proposedFile.by], createdAt: at(-0.4) } });
    }
    for (let i = 0; i < (spec.corrections ?? 0); i++) {
      const correction = await prisma.correction.create({
        data: {
          pageId: page.id,
          assetId: asset.id,
          type: 'dessin',
          anchor: { region: { x: 0.15 + 0.25 * i, y: 0.2 + 0.2 * i, w: 0.2, h: 0.12 } },
          caseRef: `Case ${i + 1}`,
          description: ['La bulle déborde sur le décor : on peut couper après « désolé » ?', 'Kenji est trop à droite, on perd le regard d’Aya.', 'Trame du ciel un cran plus claire ?'][i % 3],
          authorId: theo.id,
          assigneeId: i === 1 ? null : yuki.id,
          filedAgainstVersion: versions,
          createdAt: at(-1 - i),
        },
      });
      // Studio 1D « Répondre »: the first one already has its thread (the redesign's example).
      if (i === 0) {
        await prisma.correctionReply.create({ data: { correctionId: correction.id, authorId: yuki.id, text: 'Je redécoupe la bulle en deux, ça tient.', createdAt: at(0, -2) } });
      }
    }
    return page;
  }

  // Chapter 1 — eight validated planches.
  for (let i = 0; i < 8; i++) {
    await addPage(ch1, i, { title: `Planche ${i + 1}`, stage: 'valide', art: 'encrage' }, String(i + 1).padStart(2, '0'));
  }
  // Chapter 2 — the chapter in production (a double takes two numbers).
  const ch2Pages = [];
  let next = 1;
  for (const [i, spec] of CH2.entries()) {
    const to = spec.double ? next + 1 : next;
    const label = next === to ? String(next).padStart(2, '0') : `${String(next).padStart(2, '0')}–${String(to).padStart(2, '0')}`;
    ch2Pages.push({ page: await addPage(ch2, i, spec, label), spec });
    next = to + 1;
  }

  // ── Relay journal (newest last) ─────────────────────────────────────────────
  const byTitle = (t) => ch2Pages.find((p) => p.spec.title === t)?.page;
  const events = [
    { t: 'Il ne viendra pas', actor: 'yuki', to: 'camille', kind: 'handoff', ago: -2 },
    { t: 'Champ / contrechamp', actor: 'theo', kind: 'stage', stage: 'corrections', ago: -1.5 },
    { t: 'Champ / contrechamp', actor: 'theo', to: 'yuki', kind: 'handoff', ago: -1.4, note: '3 corrections' },
    { t: 'Le silence de Kenji', actor: 'camille', to: 'theo', kind: 'handoff', ago: -1 },
    { t: 'La marée monte', actor: 'theo', kind: 'take', to: 'theo', ago: -6 },
    { t: 'Un pas dans la flaque', actor: 'yuki', kind: 'stage', stage: 'encrage', ago: -0.3 },
    { t: 'Un pas dans la flaque', actor: 'yuki', to: 'camille', kind: 'handoff', ago: -0.2 },
  ];
  for (const e of events) {
    const page = byTitle(e.t);
    if (!page) continue;
    await prisma.relayEvent.create({
      data: { projectId: project.id, pageId: page.id, chapterId: ch2.id, actorId: who[e.actor], toId: e.to ? who[e.to] : null, kind: e.kind, stage: e.stage ?? null, note: e.note ?? null, createdAt: at(e.ago) },
    });
  }
  console.log(`[seed] studio demo « Lame de fond »: 3 chapters, ${8 + CH2.length} planches, ${uploads} planche images`);
}

module.exports = { seedStudioDemo };
