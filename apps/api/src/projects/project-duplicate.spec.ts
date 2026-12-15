import { duplicateProject } from './project-duplicate';

jest.mock('../payments/ledger', () => ({ snapshotSplit: jest.fn().mockResolvedValue({ version: 1 }) }));
jest.mock('./scenario-compaction', () => ({ compactDocument: jest.fn().mockResolvedValue({ compacted: 0 }) }));
import { snapshotSplit } from '../payments/ledger';
import { compactDocument } from './scenario-compaction';

// Théo (a member, not a leader) duplicates Maya's group project.
const SOURCE = {
  id: 'proj-1',
  ownerId: 'acc-maya',
  slug: 'lame-de-fond',
  title: 'Lame de fond',
  kind: 'Manga',
  genre: 'Drame',
  workId: 'work-1',
  work: {
    genre: 'Drame',
    themes: ['Mer'],
    format: 'Manga',
    language: 'Français',
    audienceRating: '16+',
    synopsis: 'Écrit par Maya.',
    creators: [
      { accountId: 'acc-maya', role: 'scenariste' },
      { accountId: 'acc-theo', role: 'dessinateur' },
    ],
  },
  pages: [
    { id: 'pg-1', chapterId: 'ch-1', title: 'Le quai', stage: 'valide', kind: 'simple', fileTags: ['double', 'scenario'], position: 0, linkedFileIds: ['as-theo', 'as-maya'] },
    { id: 'pg-2', chapterId: 'ch-1', title: 'La nuit', stage: 'encrage', kind: 'pleine', fileTags: [], position: 1, linkedFileIds: [] },
  ],
  assets: [
    { id: 'as-theo', type: 'dessin', kind: 'encrage', filename: 'P01.png', chapterId: 'ch-1', currentVersion: 4, size: 10, mediaId: 'md-theo', pageLinks: [{ pageId: 'pg-1' }], scenarioDoc: null },
    { id: 'as-maya', type: 'scenario', kind: 'scenario', filename: 'CH1.html', chapterId: 'ch-1', currentVersion: 2, size: 5, mediaId: 'md-maya', pageLinks: [{ pageId: 'pg-1' }], scenarioDoc: { id: 'doc-maya', ydocState: Buffer.from([1]), contentJson: {}, template: 'manga' } },
    { id: 'as-theo-scn', type: 'scenario', kind: 'scenario', filename: 'notes.html', chapterId: null, currentVersion: 1, size: 3, mediaId: 'md-theo-scn', pageLinks: [], scenarioDoc: { id: 'doc-theo', ydocState: Buffer.from([2, 3]), contentJson: { type: 'doc' }, template: 'prose', contributorIds: ['acc-theo'] } },
    // Théo cut the current version of a script Maya also wrote in: a SHARED scenario.
    { id: 'as-shared', type: 'scenario', kind: 'scenario', filename: 'CH1-bis.html', chapterId: 'ch-1', currentVersion: 3, size: 4, mediaId: 'md-shared', pageLinks: [], scenarioDoc: { id: 'doc-shared', ydocState: Buffer.from([9]), contentJson: {}, template: 'manga', contributorIds: ['acc-theo', 'acc-maya'] } },
    // An older draft whose contributors were never recorded: not provably his, not copied.
    { id: 'as-legacy', type: 'scenario', kind: 'scenario', filename: 'old.html', chapterId: null, currentVersion: 1, size: 2, mediaId: 'md-legacy', pageLinks: [], scenarioDoc: { id: 'doc-legacy', ydocState: Buffer.from([7]), contentJson: {}, template: 'manga', contributorIds: [] } },
  ],
};
const CHAPTERS = [{ id: 'ch-1', number: 1, title: 'Le port', targetPages: 20, hasCover: true, targetChars: 5000 }];
const HEADS = [
  { assetId: 'as-theo', authorId: 'acc-theo' },
  { assetId: 'as-maya', authorId: 'acc-maya' },
  { assetId: 'as-theo-scn', authorId: 'acc-theo' },
  { assetId: 'as-shared', authorId: 'acc-theo' },
  { assetId: 'as-legacy', authorId: 'acc-theo' },
];
// Every version of the scenario files (the stored snapshots of their documents).
const ALL_VERSIONS = [...HEADS, { assetId: 'as-theo-scn', authorId: 'acc-theo' }, { assetId: 'as-shared', authorId: 'acc-maya' }];
const MEDIA = [
  { id: 'md-theo', ownerId: 'acc-theo', kind: 'asset', bucketKey: 'asset/acc-theo/md-theo.png', contentType: 'image/png', size: 10, width: 14, height: 19, variants: { orig: 'asset/acc-theo/md-theo.png', web: 'asset/acc-theo/md-theo/web.webp', odd: 'elsewhere/x.webp' } },
  { id: 'md-theo-scn', ownerId: 'acc-theo', kind: 'asset', bucketKey: 'asset/acc-theo/md-theo-scn.html', contentType: 'text/html', size: 3, width: null, height: null, variants: {} },
  { id: 'md-shared', ownerId: 'acc-theo', kind: 'asset', bucketKey: 'asset/acc-theo/md-shared.html', contentType: 'text/html', size: 4, width: null, height: null, variants: {} },
  { id: 'md-legacy', ownerId: 'acc-theo', kind: 'asset', bucketKey: 'asset/acc-theo/md-legacy.html', contentType: 'text/html', size: 2, width: null, height: null, variants: {} },
];

/** `history`: what the project's past holds besides the asker (other credits, group events, accepted invitations,
 *  file versions by someone else). Maya's group project has all of it. */
function setup(source: Record<string, unknown> = SOURCE, history = { creators: 1, events: 2, invitations: 1, versions: 2 }) {
  const created: Record<string, unknown[]> = {};
  const createMany = (model: string) =>
    jest.fn(({ data }: { data: unknown[] }) => {
      (created[model] ??= []).push(...data);
      return Promise.resolve({ count: data.length });
    });
  const prisma: Record<string, unknown> = {
    project: { findUnique: jest.fn().mockResolvedValue(source), findMany: jest.fn().mockResolvedValue([]), create: jest.fn(({ data }) => Promise.resolve(data)) },
    work: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn(({ data }) => Promise.resolve(data)) },
    chapter: { findMany: jest.fn().mockResolvedValue(CHAPTERS), createMany: createMany('chapter') },
    assetVersion: {
      findMany: jest.fn(({ where }) => Promise.resolve(where.OR ? HEADS : ALL_VERSIONS.filter((v) => where.assetId.in.includes(v.assetId)))),
      count: jest.fn().mockResolvedValue(history.versions),
      createMany: createMany('assetVersion'),
    },
    groupEvent: { count: jest.fn().mockResolvedValue(history.events) },
    invitation: { count: jest.fn().mockResolvedValue(history.invitations) },
    media: { findMany: jest.fn(({ where }) => Promise.resolve(MEDIA.filter((m) => where.id.in.includes(m.id)))), createMany: createMany('media') },
    workCreator: { create: jest.fn(({ data }) => ((created['workCreator'] ??= []).push(data), Promise.resolve(data))), count: jest.fn().mockResolvedValue(history.creators) },
    asset: { createMany: createMany('asset') },
    page: { createMany: createMany('page') },
    assetPageLink: { createMany: createMany('assetPageLink') },
    scenarioDocument: { findMany: jest.fn().mockResolvedValue([{ id: 'doc-maya' }, { id: 'doc-theo' }]), createMany: createMany('scenarioDocument') },
    conversation: { create: jest.fn().mockResolvedValue({}) },
    projectJob: { update: jest.fn().mockResolvedValue({}) },
  };
  prisma['$transaction'] = jest.fn((fn: (tx: unknown) => unknown) => fn(prisma));
  const s3 = { copyObject: jest.fn().mockResolvedValue(undefined), deleteObject: jest.fn().mockResolvedValue(undefined) };
  return { prisma, s3, created, run: () => duplicateProject({ prisma: prisma as never, s3 }, 'proj-1', 'acc-theo', 'job-1') };
}

describe('duplicateProject (CS-12 « Dupliquer »: a private solo draft for the person who asks)', () => {
  it('one credit, theirs, at 100 %: nobody else is named, enrolled in a thread or notified', async () => {
    const { prisma, created, run } = setup();
    const res = await run();
    const work = (prisma['work'] as { create: jest.Mock }).create.mock.calls[0][0].data;
    expect(work).toEqual(expect.objectContaining({ slug: 'lame-de-fond-copie', title: 'Lame de fond (copie)', format: 'Manga', genre: 'Drame', publishedAt: null }));
    expect(work.synopsis).toBeUndefined(); // Maya's text is not copied
    expect(created['workCreator']).toEqual([{ workId: work.id, accountId: 'acc-theo', role: 'dessinateur', order: 0, groupRole: 'leader', sharePct: 100 }]);
    expect(snapshotSplit).toHaveBeenCalledWith(expect.anything(), 'project', work.id);
    const project = (prisma['project'] as { create: jest.Mock }).create.mock.calls[0][0].data;
    expect(project).toEqual(expect.objectContaining({ ownerId: 'acc-theo', visibility: 'prive', workId: work.id, title: 'Lame de fond (copie)' }));
    // The thread is created with the owner alone.
    expect((prisma['conversation'] as { create: jest.Mock }).create.mock.calls[0][0].data.participants).toEqual({ create: [{ accountId: 'acc-theo' }] });
    expect(res).toEqual({ projectId: project.id, slug: 'lame-de-fond-copie', title: 'Lame de fond (copie)' });
    expect((prisma['projectJob'] as { update: jest.Mock }).update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'ready', resultProjectId: project.id, readyAt: expect.any(Date), error: null, note: 'Le scénario partagé n’est pas copié.' },
    });
  });

  it('the structure, stages reset: chapters, planche titles and slots, the double-page tag', async () => {
    const { created, run } = setup();
    await run();
    const [chapter] = created['chapter'] as Record<string, unknown>[];
    expect(chapter).toEqual(expect.objectContaining({ number: 1, title: 'Le port', targetPages: 20, hasCover: true, status: 'draft', stage: 'plan' }));
    const pages = created['page'] as Record<string, unknown>[];
    expect(pages.map((p) => [p['title'], p['position'], p['stage'], p['kind'], p['fileTags'], p['createdById']])).toEqual([
      ['Le quai', 0, 'scenario', 'simple', ['double'], 'acc-theo'],
      ['La nuit', 1, 'scenario', 'pleine', [], 'acc-theo'],
    ]);
  });

  it('only the files whose current version they authored, copied as theirs; on a group project, no scenario at all', async () => {
    const { created, s3, run, prisma } = setup();
    await run();
    const assets = created['asset'] as Record<string, unknown>[];
    // Not Maya's CH1.html, and not even Théo's own notes.html: the project has had a collaborator.
    expect(assets.map((a) => a['filename'])).toEqual(['P01.png']);
    expect((prisma['media'] as { findMany: jest.Mock }).findMany.mock.calls[0][0].where.id.in).toEqual(['md-theo']);
    expect(created['assetVersion']!.every((v) => (v as { authorId: string }).authorId === 'acc-theo')).toBe(true);
    const media = created['media'] as Record<string, unknown>[];
    const key = media[0]!['bucketKey'] as string;
    expect(key).toMatch(/^asset\/acc-theo\/[0-9a-f-]+\.png$/);
    expect(s3.copyObject).toHaveBeenCalledWith('asset/acc-theo/md-theo.png', key);
    expect(media[0]!['variants']).toEqual({ orig: key, web: key.replace('.png', '/web.webp') }); // a foreign key is not shared
    const page = (created['page'] as Record<string, unknown>[])[0]!;
    expect(page['linkedFileIds']).toEqual([assets[0]!['id']]);
    expect(created['assetPageLink']).toEqual([{ assetId: assets[0]!['id'], pageId: page['id'] }]);
    expect(compactDocument).not.toHaveBeenCalled();
    expect(created['scenarioDocument']).toBeUndefined();
  });

  describe('the scenario rule: only a project nobody else has EVER been on', () => {
    // Théo's own project: he is the owner and the only credit there has ever been.
    const SOLO = {
      ...SOURCE,
      ownerId: 'acc-theo',
      work: { ...SOURCE.work, creators: [{ accountId: 'acc-theo', role: 'dessinateur' }] },
      assets: SOURCE.assets.filter((a) => a.id !== 'as-maya'),
    };
    const NOBODY = { creators: 0, events: 0, invitations: 0, versions: 0 };

    it('a solo project: its scenarios (drafts recorded as his, or never recorded) are copied, the job has no caveat', async () => {
      const shared = SOLO.assets.find((a) => a.id === 'as-shared')!;
      const solo = { ...SOLO, assets: SOLO.assets.map((a) => (a === shared ? { ...a, scenarioDoc: { ...a.scenarioDoc!, contributorIds: ['acc-theo'] } } : a)) };
      const { created, prisma, run } = setup(solo, NOBODY);
      (prisma['assetVersion'] as { findMany: jest.Mock }).findMany.mockImplementation(({ where }) =>
        Promise.resolve(where.OR ? HEADS : where.assetId.in.map((assetId: string) => ({ assetId, authorId: 'acc-theo' }))),
      );
      await run();
      expect((created['asset'] as Record<string, unknown>[]).map((a) => a['filename']).sort()).toEqual(['CH1-bis.html', 'P01.png', 'notes.html', 'old.html']);
      expect(created['scenarioDocument']).toHaveLength(3);
      expect((prisma['projectJob'] as { update: jest.Mock }).update.mock.calls[0][0].data.note).toBeNull();
    });

    it.each([
      ['a retired credit', { creators: 1, events: 0, invitations: 0, versions: 0 }],
      ['a group event about someone else', { creators: 0, events: 1, invitations: 0, versions: 0 }],
      ['an accepted invitation', { creators: 0, events: 0, invitations: 1, versions: 0 }],
      ['a file version by someone else', { creators: 0, events: 0, invitations: 0, versions: 1 }],
    ])('%s in the project’s past: no scenario copied, the job says so', async (_label, history) => {
      const { created, prisma, run } = setup(SOLO, history);
      await run();
      expect((created['asset'] as Record<string, unknown>[]).map((a) => a['filename'])).toEqual(['P01.png']);
      expect((prisma['projectJob'] as { update: jest.Mock }).update.mock.calls[0][0].data.note).toBe('Le scénario partagé n’est pas copié.');
    });

    it('even on a solo project, a draft recording anyone else is not copied (contributors ⊆ {asker})', async () => {
      const { created, run } = setup(SOLO, NOBODY);
      await run();
      expect((created['asset'] as Record<string, unknown>[]).map((a) => a['filename'])).not.toContain('CH1-bis.html'); // records Maya
    });

    it('asks about the whole history: any other credit (retired included), event, accepted invitation or version author', async () => {
      const { prisma, run } = setup(SOLO, NOBODY);
      await run();
      expect((prisma['workCreator'] as { count: jest.Mock }).count).toHaveBeenCalledWith({ where: { workId: 'work-1', accountId: { not: 'acc-theo' } } });
      expect((prisma['groupEvent'] as { count: jest.Mock }).count).toHaveBeenCalledWith({
        where: { AND: [{ OR: [{ projectId: 'proj-1' }, { workId: 'work-1' }] }, { OR: [{ actorId: { not: 'acc-theo' } }, { subjectId: { not: 'acc-theo' } }] }] },
      });
      expect((prisma['invitation'] as { count: jest.Mock }).count).toHaveBeenCalledWith({
        where: { projectId: 'proj-1', status: 'accepted', OR: [{ toUserId: { not: 'acc-theo' } }, { fromUserId: { not: 'acc-theo' } }] },
      });
      expect((prisma['assetVersion'] as { count: jest.Mock }).count).toHaveBeenCalledWith({ where: { asset: { projectId: 'proj-1' }, authorId: { not: 'acc-theo' } } });
    });
  });

  it('a failed commit removes the copied bytes', async () => {
    const { prisma, s3, run } = setup();
    (prisma['$transaction'] as jest.Mock).mockRejectedValue(new Error('deadlock'));
    await expect(run()).rejects.toThrow('deadlock');
    const copied = s3.copyObject.mock.calls.map((c) => c[1]);
    expect(copied.length).toBeGreaterThan(0);
    expect(s3.deleteObject.mock.calls.map((c) => c[0]).sort()).toEqual(copied.sort());
  });
});
