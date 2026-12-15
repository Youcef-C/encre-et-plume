import { countSignes, manuscriptParagraphs, manuscriptProse, manuscriptSignes, readingMinutes } from '@encre-et-plume/shared';
import { loadManuscripts } from './manuscript';
import { ProjectsService } from './projects.service';

// The chapter document is the chapter-scoped scenario asset: TipTap JSON (planche schema, read as prose).
const DOC = (paras: (string | null)[]) => ({
  type: 'doc',
  content: [
    {
      type: 'caseBlock',
      content: [
        { type: 'caseDescription', content: paras.map((t) => (t === null ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text: t }] })) },
        { type: 'caseDialogue', content: [{ type: 'paragraph' }] },
      ],
    },
  ],
});

describe('the one signes rule (shared)', () => {
  it('counts every character, spaces included, never line or paragraph breaks', () => {
    expect(countSignes('Le quai.')).toBe(8);
    expect(countSignes('a b\nc')).toBe(4);
    expect(countSignes('é — « »')).toBe(7); // code points, not UTF-16 units
  });

  it('reads the stored document paragraph by paragraph (hard breaks kept as "\\n", empties dropped)', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '— Tu' }, { type: 'hardBreak' }, { type: 'text', text: 'Elle.' }] }, { type: 'paragraph' }, { type: 'heading', content: [{ type: 'text', text: 'II' }] }],
    };
    expect(manuscriptParagraphs(doc)).toEqual(['— Tu\nElle.', 'II']);
    expect(manuscriptSignes(doc)).toBe(11);
  });

  it('gives the reader non-blank paragraphs separated by a blank line', () => {
    expect(manuscriptProse(DOC(['Aya descendit.', null, '   ', 'Il y avait des marches.']))).toBe('Aya descendit.\n\nIl y avait des marches.');
  });

  it('reading time is ~1 500 signes a minute, at least one once written', () => {
    expect(readingMinutes(0)).toBe(0);
    expect(readingMinutes(200)).toBe(1);
    expect(readingMinutes(4210)).toBe(3);
  });
});

describe('loadManuscripts', () => {
  const ROWS = [
    { id: 'ch-1', stage: 'valide', holderId: 'acc-theo', targetChars: 5000 },
    { id: 'ch-2', stage: 'plan', holderId: null, targetChars: 5000 },
  ];

  it('signes, open comments (against the current version), depuis and stage date in two queries', async () => {
    const prisma = {
      asset: {
        findMany: jest.fn().mockResolvedValue([
          { chapterId: 'ch-1', currentVersion: 3, scenarioDoc: { contentJson: DOC(['Le quai.']), comments: [{ version: 2 }, { version: 3 }] } },
          // a later chapter-scoped scenario file (an import) is NOT the manuscript — the oldest is
          { chapterId: 'ch-1', currentVersion: 1, scenarioDoc: { contentJson: DOC(['ignored']), comments: [] } },
        ]),
      },
      relayEvent: {
        groupBy: jest.fn().mockResolvedValue([
          { chapterId: 'ch-1', kind: 'handoff', _max: { createdAt: new Date('2026-08-01T10:00:00Z') } },
          { chapterId: 'ch-1', kind: 'take', _max: { createdAt: new Date('2026-08-03T10:00:00Z') } },
          { chapterId: 'ch-1', kind: 'stage', _max: { createdAt: new Date('2026-08-12T10:00:00Z') } },
        ]),
      },
    };
    const out = await loadManuscripts(prisma as never, 'proj-1', ROWS);
    expect(out.get('ch-1')).toEqual({
      stage: 'valide',
      holderId: 'acc-theo',
      targetChars: 5000,
      signes: 8,
      openComments: 1,
      heldSince: '2026-08-03T10:00:00.000Z',
      stageSince: '2026-08-12T10:00:00.000Z',
    });
    expect(out.get('ch-2')).toEqual({ stage: 'plan', holderId: null, targetChars: 5000, signes: 0, openComments: 0, heldSince: null, stageSince: null });
    // chapter-level events only (a planche's events carry a pageId)
    expect(prisma.relayEvent.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ projectId: 'proj-1', pageId: null }) }));
  });

  it('runs no query for a project without chapters', async () => {
    const prisma = { asset: { findMany: jest.fn() }, relayEvent: { groupBy: jest.fn() } };
    expect((await loadManuscripts(prisma as never, 'proj-1', [])).size).toBe(0);
    expect(prisma.asset.findMany).not.toHaveBeenCalled();
  });
});

describe('getWorkspace · novel', () => {
  const ROW = (kind: string, format: string) => ({
    id: 'proj-1',
    ownerId: 'acc-me',
    slug: 'onze-heures',
    kind,
    targetChars: 200000,
    visibility: 'prive',
    collabOpen: false,
    work: {
      slug: 'onze-heures',
      title: 'Onze heures du soir',
      format,
      hashtags: [],
      creators: [{ accountId: 'acc-me', role: 'scenariste', groupRole: 'leader', permissions: [], account: { id: 'acc-me', displayName: 'Moi', avatar: null, profile: null } }],
      chapters: [{ id: 'ch-1', number: 1, title: 'Le quai', status: 'draft', targetPages: 20, stage: 'brouillon', holderId: 'acc-me', targetChars: 6000 }],
      reviews: [],
    },
    pages: [],
    labels: [],
  });

  const serviceFor = (row: unknown) => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue(row) },
      asset: { findMany: jest.fn().mockResolvedValue([]) },
      relayEvent: { groupBy: jest.fn().mockResolvedValue([]) },
      workCreator: { findMany: jest.fn().mockResolvedValue([]) }, // CS-11 rights (solo)
      rightsAgreement: { findMany: jest.fn().mockResolvedValue([]) }, rightsConsent: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const stub = {} as never;
    return { prisma, service: new ProjectsService(prisma as never, stub, stub, stub, stub, stub) };
  };

  it('flags a novel, carries the manuscript target and each chapter’s manuscript state', async () => {
    const { service } = serviceFor(ROW('Histoire (illustrée)', 'Roman'));
    const res = await service.getWorkspace('acc-me', 'onze-heures');
    expect(res.novel).toBe(true);
    expect(res.targetChars).toBe(200000);
    expect(res.chapters[0]!.manuscript).toEqual({ stage: 'brouillon', holderId: 'acc-me', targetChars: 6000, signes: 0, openComments: 0, heldSince: null, stageSince: null });
  });

  it('a manga project runs no manuscript query and carries no manuscript', async () => {
    const { service, prisma } = serviceFor(ROW('Manga', 'Manga'));
    const res = await service.getWorkspace('acc-me', 'onze-heures');
    expect(res.novel).toBe(false);
    expect(res.chapters[0]!.manuscript).toBeNull();
    expect(prisma.asset.findMany).not.toHaveBeenCalled();
  });
});
