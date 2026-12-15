import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { NovelChaptersService } from './novel-chapters.service';

// Owner acc-me; acc-yuki holds « Écriture »; acc-noa does not. acc-gone is a retired member (the gate
// query filters retired rows, so the mocked creators list simply doesn't contain them).
const PROJECT = (o: Record<string, unknown> = {}) => ({
  id: 'proj-1',
  slug: 'onze-heures',
  title: 'Onze heures du soir',
  ownerId: 'acc-me',
  kind: 'Histoire (illustrée)',
  work: {
    format: 'Roman',
    creators: [
      { accountId: 'acc-me', groupRole: 'leader', permissions: ['ecriture'] },
      { accountId: 'acc-yuki', groupRole: 'member', permissions: ['ecriture'] },
      { accountId: 'acc-noa', groupRole: 'member', permissions: ['corrections'] },
    ],
  },
  ...o,
});

const CHAPTER = (o: Record<string, unknown> = {}) => ({
  id: 'ch-4',
  workId: 'work-1',
  number: 4,
  title: 'Le fond du bassin',
  status: 'draft',
  stage: 'brouillon',
  holderId: 'acc-me',
  targetChars: 6000,
  ...o,
});

const DOC = {
  type: 'doc',
  content: [
    {
      type: 'caseBlock',
      content: [
        { type: 'caseDescription', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Aya descendit.' }] }, { type: 'paragraph', content: [{ type: 'text', text: '— Tu n’aurais pas dû.' }] }] },
        { type: 'caseDialogue', content: [{ type: 'paragraph' }] },
      ],
    },
  ],
};

/** The chapter's manuscript asset at v12 with one comment per given version. */
const ASSET = (versions: (number | null)[], o: Record<string, unknown> = {}) => ({
  chapterId: 'ch-4',
  currentVersion: 12,
  scenarioDoc: { contentJson: DOC, ydocState: Buffer.from([1, 2, 3]), comments: versions.map((version) => ({ version })) },
  ...o,
});

describe('NovelChaptersService', () => {
  let service: NovelChaptersService;
  let prisma: any;
  let scenarios: any;

  beforeEach(() => {
    prisma = {
      chapter: {
        findUnique: jest.fn().mockResolvedValue(CHAPTER()),
        findMany: jest.fn().mockResolvedValue([CHAPTER()]),
        update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ ...CHAPTER(), ...data })),
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'ch-new', ...data })),
        aggregate: jest.fn().mockResolvedValue({ _max: { number: 5 } }),
      },
      project: { findFirst: jest.fn().mockResolvedValue(PROJECT()) },
      asset: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
      relayEvent: { create: jest.fn().mockResolvedValue({}), groupBy: jest.fn().mockResolvedValue([]) },
      work: { update: jest.fn() },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn((fn: any) => fn(prisma)),
    };
    scenarios = { createChapterScenario: jest.fn().mockResolvedValue({ id: 'asset-copy', filename: 'x.html', currentVersion: 1 }) };
    service = new NovelChaptersService(prisma, scenarios);
  });

  describe('gates', () => {
    it('404s for a non-member (no existence leak) and for an unknown chapter', async () => {
      await expect(service.update('acc-stranger', 'ch-4', { stage: 'relecture' })).rejects.toBeInstanceOf(NotFoundException);
      prisma.chapter.findUnique.mockResolvedValueOnce(null);
      await expect(service.update('acc-me', 'nope', { stage: 'relecture' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403s a member without « Écriture »', async () => {
      await expect(service.update('acc-noa', 'ch-4', { stage: 'relecture' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.chapter.update).not.toHaveBeenCalled();
    });

    it('400s on a manga project — its planches carry the stage, not the chapter', async () => {
      prisma.project.findFirst.mockResolvedValue(PROJECT({ kind: 'Manga', work: { ...PROJECT().work, format: 'Manga' } }));
      await expect(service.update('acc-me', 'ch-4', { stage: 'relecture' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('stage', () => {
    it('rejects an unknown stage', async () => {
      await expect(service.update('acc-me', 'ch-4', { stage: 'encrage' as never })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('writes the stage and journals a chapter-level `stage` relay event (no pageId)', async () => {
      await service.update('acc-yuki', 'ch-4', { stage: 'relecture' });
      expect(prisma.chapter.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'ch-4' }, data: expect.objectContaining({ stage: 'relecture' }) }));
      expect(prisma.relayEvent.create).toHaveBeenCalledWith({
        data: { projectId: 'proj-1', chapterId: 'ch-4', actorId: 'acc-yuki', kind: 'stage', stage: 'relecture' },
      });
    });

    it('does not journal anything when the stage is unchanged', async () => {
      await service.update('acc-me', 'ch-4', { stage: 'brouillon' });
      expect(prisma.relayEvent.create).not.toHaveBeenCalled();
    });

    it('blocks « Validé » (409) while a comment filed against the CURRENT version is open', async () => {
      prisma.asset.findFirst.mockResolvedValue(ASSET([11, 12]));
      await expect(service.update('acc-me', 'ch-4', { stage: 'valide' })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.chapter.update).not.toHaveBeenCalled();
    });

    it('counts a comment with no recorded version as open (conservative)', async () => {
      prisma.asset.findFirst.mockResolvedValue(ASSET([null]));
      await expect(service.update('acc-me', 'ch-4', { stage: 'valide' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('validates once every comment was answered by a newer version, and copies the text into the reader prose', async () => {
      prisma.asset.findFirst.mockResolvedValue(ASSET([10, 11]));
      await service.update('acc-me', 'ch-4', { stage: 'valide' });
      expect(prisma.chapter.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ stage: 'valide', prose: 'Aya descendit.\n\n— Tu n’aurais pas dû.' }) }),
      );
    });
  });

  describe('la main', () => {
    it('400s a holder who is not a current member of the group', async () => {
      await expect(service.update('acc-me', 'ch-4', { holderId: 'acc-gone' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('hands off to a member: holder written + `handoff` event to them', async () => {
      await service.update('acc-me', 'ch-4', { holderId: 'acc-yuki' });
      expect(prisma.chapter.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ holderId: 'acc-yuki' }) }));
      expect(prisma.relayEvent.create).toHaveBeenCalledWith({
        data: { projectId: 'proj-1', chapterId: 'ch-4', actorId: 'acc-me', toId: 'acc-yuki', kind: 'handoff' },
      });
    });

    it('taking it yourself is a `take`; « Sans main » is a `release`', async () => {
      await service.update('acc-yuki', 'ch-4', { holderId: 'acc-yuki' });
      expect(prisma.relayEvent.create).toHaveBeenLastCalledWith({
        data: { projectId: 'proj-1', chapterId: 'ch-4', actorId: 'acc-yuki', toId: 'acc-yuki', kind: 'take' },
      });
      await service.update('acc-me', 'ch-4', { holderId: null });
      expect(prisma.relayEvent.create).toHaveBeenLastCalledWith({
        data: { projectId: 'proj-1', chapterId: 'ch-4', actorId: 'acc-me', toId: null, kind: 'release' },
      });
    });
  });

  describe('objectif de signes', () => {
    it('rejects a non-positive or non-integer target', async () => {
      await expect(service.update('acc-me', 'ch-4', { targetChars: 0 })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.update('acc-me', 'ch-4', { targetChars: 12.5 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('writes a valid target', async () => {
      await service.update('acc-me', 'ch-4', { targetChars: 8000 });
      expect(prisma.chapter.update).toHaveBeenCalledWith(expect.objectContaining({ data: { targetChars: 8000 } }));
    });
  });

  describe('réordonner', () => {
    const ROW = (id: string, number: number, status = 'draft') => ({ id, number, status });

    it('moves a chapter and renumbers the ones in between, in one locked transaction (two-phase, no unique clash)', async () => {
      prisma.chapter.findMany.mockResolvedValue([ROW('ch-1', 1), ROW('ch-2', 2), ROW('ch-3', 3), ROW('ch-4', 4)]);
      await service.update('acc-me', 'ch-4', { position: 2 });
      expect(prisma.$executeRaw).toHaveBeenCalled(); // FOR UPDATE on the work row
      const finals = prisma.chapter.update.mock.calls.map((c: any) => [c[0].where.id, c[0].data.number]).filter(([, n]: any) => n > 0);
      expect(finals).toEqual([
        ['ch-4', 2],
        ['ch-2', 3],
        ['ch-3', 4],
      ]);
      // phase 1 parks every moved row on a negative number first
      const temps = prisma.chapter.update.mock.calls.map((c: any) => c[0].data.number).filter((n: number) => n < 0);
      expect(temps).toHaveLength(3);
    });

    it('keeps the numbering gaps (numbers are reused in order)', async () => {
      prisma.chapter.findMany.mockResolvedValue([ROW('ch-1', 1), ROW('ch-3', 3), ROW('ch-4', 7)]);
      await service.update('acc-me', 'ch-4', { position: 1 });
      const finals = prisma.chapter.update.mock.calls.map((c: any) => [c[0].where.id, c[0].data.number]).filter(([, n]: any) => n > 0);
      expect(finals).toEqual([
        ['ch-4', 1],
        ['ch-1', 3],
        ['ch-3', 7],
      ]);
    });

    it('409s when a published chapter would change number (its reader URL is its number)', async () => {
      prisma.chapter.findMany.mockResolvedValue([ROW('ch-1', 1, 'published'), ROW('ch-2', 2), ROW('ch-4', 3)]);
      await expect(service.update('acc-me', 'ch-4', { position: 1 })).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('duplicate', () => {
    it('creates « (copie) » right after the source with the manuscript draft copied', async () => {
      prisma.asset.findFirst.mockResolvedValue(ASSET([]));
      prisma.chapter.findMany.mockResolvedValue([
        { id: 'ch-4', number: 4, status: 'draft' },
        { id: 'ch-5', number: 5, status: 'draft' },
        { id: 'ch-new', number: 6, status: 'draft' },
      ]);
      const out = await service.duplicate('acc-yuki', 'ch-4');
      expect(prisma.chapter.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ workId: 'work-1', number: 6, title: 'Le fond du bassin (copie)', targetChars: 6000, stage: 'brouillon', status: 'draft' }) }),
      );
      expect(scenarios.createChapterScenario).toHaveBeenCalledWith(
        'acc-yuki',
        expect.objectContaining({ id: 'ch-new' }),
        expect.objectContaining({ id: 'proj-1' }),
        { ydocState: Buffer.from([1, 2, 3]), contentJson: DOC },
      );
      expect(out).toEqual({ id: 'ch-new' });
    });

    it('403s without « Écriture »', async () => {
      await expect(service.duplicate('acc-noa', 'ch-4')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
