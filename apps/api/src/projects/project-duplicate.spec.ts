import { duplicateProject } from './project-duplicate';

jest.mock('../payments/ledger', () => ({ snapshotSplit: jest.fn().mockResolvedValue({ version: 1 }) }));
jest.mock('./scenario-compaction', () => ({ compactDocument: jest.fn().mockResolvedValue({ compacted: 0 }) }));
import { snapshotSplit } from '../payments/ledger';
import { compactDocument } from './scenario-compaction';

const SOURCE = {
  id: 'proj-1',
  ownerId: 'acc-maya',
  slug: 'lame-de-fond',
  title: 'Lame de fond',
  kind: 'Manga',
  genre: 'Drame',
  cover: 'https://cdn/c.webp',
  altTitle: null,
  rhythm: 'Un chapitre par mois',
  warnings: ['Violence'],
  targetChars: null,
  workId: 'work-1',
  work: {
    coverImage: 'https://cdn/c.webp',
    genre: 'Drame',
    themes: ['Mer'],
    format: 'Manga',
    language: 'Français',
    audienceRating: '16+',
    synopsis: 'Deux sœurs, une tempête.',
    hashtags: ['#port'],
    proseExcerpt: null,
    creators: [
      { accountId: 'acc-maya', role: 'scenariste', order: 0, groupRole: 'leader', permissions: [], sharePct: 60, retiredAt: null },
      { accountId: 'acc-theo', role: 'dessinateur', order: 1, groupRole: 'member', permissions: ['ecriture'], sharePct: 40, retiredAt: null },
      { accountId: 'acc-lina', role: 'lettreur', order: 2, groupRole: 'member', permissions: [], sharePct: 0, retiredAt: new Date('2026-10-01') },
    ],
  },
  pages: [{ id: 'pg-1', chapterId: 'ch-1', title: 'Le quai', stage: 'encrage', kind: 'simple', fileTags: ['double'], position: 0, description: null, dueDate: null, createdById: 'acc-theo', linkedFileIds: ['as-1'] }],
  assets: [
    {
      id: 'as-1', type: 'dessin', kind: 'encrage', filename: 'P01.png', chapterId: 'ch-1', currentVersion: 4, size: 10, mediaId: 'md-1',
      pageLinks: [{ pageId: 'pg-1' }],
      scenarioDoc: null,
    },
    {
      id: 'as-2', type: 'scenario', kind: 'scenario', filename: 'CH1.html', chapterId: 'ch-1', currentVersion: 2, size: 5, mediaId: 'md-2',
      pageLinks: [],
      scenarioDoc: { id: 'doc-1', ydocState: Buffer.from([1, 2]), contentJson: { type: 'doc' }, template: 'manga' },
    },
  ],
};
const CHAPTERS = [{ id: 'ch-1', number: 1, title: 'Le port', resume: 'Arrivée', targetPages: 20, hasCover: true, coverImage: null, warnings: [], tags: [], endNote: null, stage: 'plan', targetChars: 5000, prose: null }];
const MEDIA = [
  { id: 'md-1', ownerId: 'acc-theo', kind: 'asset', bucketKey: 'asset/acc-theo/md-1.png', contentType: 'image/png', size: 10, width: 14, height: 19, variants: { orig: 'asset/acc-theo/md-1.png', web: 'asset/acc-theo/md-1/web.webp', odd: 'elsewhere/x.webp' } },
  { id: 'md-2', ownerId: 'acc-maya', kind: 'asset', bucketKey: 'asset/acc-maya/md-2.html', contentType: 'text/html', size: 5, width: null, height: null, variants: {} },
];

function setup() {
  const created: Record<string, unknown[]> = {};
  const createMany = (model: string) => jest.fn(({ data }: { data: unknown[] }) => {
    (created[model] ??= []).push(...data);
    return Promise.resolve({ count: data.length });
  });
  const prisma: Record<string, unknown> = {
    project: { findUnique: jest.fn().mockResolvedValue(SOURCE), findMany: jest.fn().mockResolvedValue([]), create: jest.fn(({ data }) => Promise.resolve(data)) },
    work: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn(({ data }) => Promise.resolve(data)) },
    chapter: { findMany: jest.fn().mockResolvedValue(CHAPTERS), createMany: createMany('chapter') },
    assetVersion: { findMany: jest.fn().mockResolvedValue([{ assetId: 'as-1', authorId: 'acc-theo', note: 'encrage final' }, { assetId: 'as-2', authorId: 'acc-maya', note: null }]), createMany: createMany('assetVersion') },
    media: { findMany: jest.fn().mockResolvedValue(MEDIA), createMany: createMany('media') },
    workCreator: { createMany: createMany('workCreator') },
    asset: { createMany: createMany('asset') },
    page: { createMany: createMany('page') },
    assetPageLink: { createMany: createMany('assetPageLink') },
    scenarioDocument: { findMany: jest.fn().mockResolvedValue([{ id: 'doc-1' }]), createMany: createMany('scenarioDocument') },
    conversation: { create: jest.fn().mockResolvedValue({}), findUnique: jest.fn().mockResolvedValue({ id: 'conv-new' }) },
    conversationParticipant: { createMany: createMany('participant'), deleteMany: jest.fn() },
    projectJob: { update: jest.fn().mockResolvedValue({}) },
  };
  prisma['$transaction'] = jest.fn((fn: (tx: unknown) => unknown) => fn(prisma));
  const s3 = { copyObject: jest.fn().mockResolvedValue(undefined), deleteObject: jest.fn().mockResolvedValue(undefined) };
  return { prisma, s3, created, run: () => duplicateProject({ prisma: prisma as never, s3 }, 'proj-1', 'acc-maya', 'job-1') };
}

describe('duplicateProject (CS-12 « Dupliquer »)', () => {
  it('a private, unpublished copy owned by the leader who asked, with the SAME group and split', async () => {
    const { prisma, created, run } = setup();
    const res = await run();
    const work = (prisma['work'] as { create: jest.Mock }).create.mock.calls[0][0].data;
    expect(work).toMatchObject({ slug: 'lame-de-fond-copie', title: 'Lame de fond (copie)', synopsis: 'Deux sœurs, une tempête.', publishedAt: null });
    const project = (prisma['project'] as { create: jest.Mock }).create.mock.calls[0][0].data;
    expect(project).toMatchObject({ ownerId: 'acc-maya', title: 'Lame de fond (copie)', slug: 'lame-de-fond-copie', visibility: 'prive', workId: work.id, rhythm: 'Un chapitre par mois' });
    // Credits are permanent and the group is the same: a retired member stays retired, shares unchanged.
    expect(created['workCreator']).toEqual(SOURCE.work.creators.map((c) => ({ ...c, workId: work.id })));
    expect(snapshotSplit).toHaveBeenCalledWith(expect.anything(), 'project', work.id);
    // The thread: the owner at creation, then every other CURRENT member.
    expect(created['participant']).toEqual([{ conversationId: 'conv-new', accountId: 'acc-theo' }]);
    expect(res).toEqual({ projectId: project.id, slug: 'lame-de-fond-copie', title: 'Lame de fond (copie)', notify: ['acc-theo'] });
    // The job turns ready in the same transaction: a retry never copies twice.
    expect((prisma['projectJob'] as { update: jest.Mock }).update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'ready', resultProjectId: project.id, readyAt: expect.any(Date), error: null },
    });
  });

  it('copies chapters as drafts, cards, current files (bytes copied, author kept) and scenario drafts', async () => {
    const { created, s3, run } = setup();
    await run();
    const [chapter] = created['chapter'] as Record<string, unknown>[];
    expect(chapter).toMatchObject({ number: 1, title: 'Le port', resume: 'Arrivée', status: 'draft' });
    const [page] = created['page'] as Record<string, unknown>[];
    expect(page).toMatchObject({ chapterId: chapter!['id'], title: 'Le quai', stage: 'encrage', fileTags: ['double'], createdById: 'acc-theo' });
    const assets = created['asset'] as Record<string, unknown>[];
    expect(assets[0]).toMatchObject({ filename: 'P01.png', kind: 'encrage', chapterId: chapter!['id'], currentVersion: 1, lastVersion: 1 });
    expect(page!['linkedFileIds']).toEqual([assets[0]!['id']]);
    expect(created['assetVersion']![0]).toMatchObject({ assetId: assets[0]!['id'], version: 1, authorId: 'acc-theo', note: 'encrage final' });
    const media = created['media'] as Record<string, unknown>[];
    const newKey = media[0]!['bucketKey'] as string;
    expect(newKey).toMatch(/^asset\/acc-maya\/[0-9a-f-]+\.png$/);
    expect(s3.copyObject).toHaveBeenCalledWith('asset/acc-theo/md-1.png', newKey);
    expect(s3.copyObject).toHaveBeenCalledWith('asset/acc-theo/md-1/web.webp', newKey.replace('.png', '/web.webp'));
    expect(media[0]!['variants']).toEqual({ orig: newKey, web: newKey.replace('.png', '/web.webp') }); // a foreign key is not shared
    expect(created['assetPageLink']).toEqual([{ assetId: assets[0]!['id'], pageId: page!['id'] }]);
    expect(compactDocument).toHaveBeenCalledWith(expect.anything(), 'doc-1');
    expect(created['scenarioDocument']).toEqual([expect.objectContaining({ assetId: assets[1]!['id'], ydocState: Buffer.from([1, 2]), template: 'manga' })]);
  });

  it('a failed commit removes the copied bytes', async () => {
    const { prisma, s3, run } = setup();
    (prisma['$transaction'] as jest.Mock).mockRejectedValue(new Error('deadlock'));
    await expect(run()).rejects.toThrow('deadlock');
    const copied = s3.copyObject.mock.calls.map((c) => c[1]);
    expect(s3.deleteObject.mock.calls.map((c) => c[0]).sort()).toEqual(copied.sort());
  });
});
