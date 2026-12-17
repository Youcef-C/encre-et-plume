import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProjectsService, isMemberOf, toProjectSummary } from './projects.service';
import { PrismaService } from '../prisma/prisma.service';
import { CollectionsService } from '../collections/collections.service';
import { SlugService } from '../slug/slug.service';
import { MediaService } from '../media/media.service';
import { InvitationsService } from '../invitations/invitations.service';
import { CallsService } from '../calls/calls.service';
import { AssetsService } from './assets.service';
import type { CreateProjectRequest } from '@encre-et-plume/shared';
import type { ParsedMyProjectsQuery } from './parse-my-projects-query';

const PROJECT = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'proj-1',
  ownerId: 'acc-me',
  owner: { id: 'acc-me', displayName: 'Moi', profile: { creatorRoles: ['scenariste'] } },
  title: 'Lames de Brume',
  kind: 'Manga',
  genre: 'Seinen',
  status: 'en cours',
  cover: null,
  slug: 'lames-de-brume',
  step: 'encrage Ch.1',
  nextReleaseAt: null,
  createdAt: new Date('2024-03-01'),
  invitations: [],
  ...overrides,
});

const OWNER = {
  id: 'acc-me',
  displayName: 'Moi',
  profile: { creatorRoles: ['scenariste'] },
};

const q = (o: Partial<ParsedMyProjectsQuery> = {}): ParsedMyProjectsQuery => ({
  scope: 'all',
  status: 'tous',
  type: 'tous',
  page: 1,
  sort: 'creation',
  archived: false,
  ...o,
});

describe('toProjectSummary', () => {
  it('composes meta as "kind, genre, status"', () => {
    expect(toProjectSummary(PROJECT())).toEqual({
      id: 'proj-1',
      title: 'Lames de Brume',
      meta: 'Manga, Seinen, en cours',
      cover: null,
      slug: 'lames-de-brume',
    });
  });

  it('omits a null genre from the meta line', () => {
    expect(toProjectSummary(PROJECT({ genre: null })).meta).toBe('Manga, en cours');
  });
});

describe('ProjectsService', () => {
  let service: ProjectsService;
  let prisma: {
    project: { findMany: jest.Mock };
    account: { findUnique: jest.Mock };
    illustration: { findMany: jest.Mock };
    page: { groupBy: jest.Mock };
    pageAssignee: { findMany: jest.Mock };
    chapter: { findMany: jest.Mock };
    review: { groupBy: jest.Mock };
  };
  let collections: { getMine: jest.Mock };

  const stubs = () => ({
    slug: { slugify: jest.fn((s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')) },
    media: { getForOwner: jest.fn() },
    invitations: { create: jest.fn().mockResolvedValue({ results: [] }) },
    calls: { seedFromProject: jest.fn().mockResolvedValue(undefined) },
  });

  const build = (projects: unknown[], mine: unknown[] = [], illus: unknown[] = []) => {
    prisma = {
      project: { findMany: jest.fn().mockResolvedValue(projects) },
      account: { findUnique: jest.fn().mockResolvedValue(OWNER) },
      illustration: { findMany: jest.fn().mockResolvedValue(illus) },
      // Studio 3A stats — empty by default; the 3A tests below override them.
      page: { groupBy: jest.fn().mockResolvedValue([]) },
      pageAssignee: { findMany: jest.fn().mockResolvedValue([]) },
      chapter: { findMany: jest.fn().mockResolvedValue([]) },
      review: { groupBy: jest.fn().mockResolvedValue([]) },
    };
    collections = { getMine: jest.fn().mockResolvedValue(mine) };
    const s = stubs();
    service = new ProjectsService(
      prisma as unknown as PrismaService,
      collections as unknown as CollectionsService,
      s.slug as unknown as SlugService,
      s.media as unknown as MediaService,
      s.invitations as unknown as InvitationsService,
      s.calls as unknown as CallsService,
    );
  };

  beforeEach(() => build([PROJECT()]));

  // ── legacy picker path (MC-3 / MC-4) ─────────────────────────────────────
  it('legacy: no-arg call returns the caller\'s projects as bare summaries, no collections/summary', async () => {
    const res = await service.getMine('acc-me');
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { ownerId: 'acc-me', archivedAt: null, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    expect(collections.getMine).not.toHaveBeenCalled();
    expect(res).toEqual({
      items: [
        {
          id: 'proj-1',
          title: 'Lames de Brume',
          meta: 'Manga, Seinen, en cours',
          cover: null,
          // Additive fields so the CS-2 workspace switcher lists all owner manga/roman projects.
          slug: 'lames-de-brume',
          kind: 'project',
          type: 'Manga',
          status: 'en cours',
        },
      ],
    });
  });

  it('legacy: scope=projects behaves like the no-arg call', async () => {
    const res = await service.getMine('acc-me', q({ scope: 'projects' }));
    expect(collections.getMine).not.toHaveBeenCalled();
    expect(res.summary).toBeUndefined();
    expect(res.items[0]).toEqual({
      id: 'proj-1',
      title: 'Lames de Brume',
      meta: 'Manga, Seinen, en cours',
      cover: null,
      slug: 'lames-de-brume',
      kind: 'project',
      type: 'Manga',
      status: 'en cours',
    });
  });

  // ── dashboard path (scope=all) ───────────────────────────────────────────
  it('folds in CollectionsService.getMine rows as kind:collection / type:Illustration(s)', async () => {
    build([PROJECT()], [{ id: 'col-1', slug: 'carnet-encre', title: 'Carnet d\'encre', cover: null, count: 12 }]);
    const res = await service.getMine('acc-me', q());
    const col = res.items.find((i) => i.kind === 'collection')!;
    expect(col).toMatchObject({
      id: 'col-1',
      slug: 'carnet-encre', // Voir → /oeuvre/{slug}
      type: 'Illustration(s)',
      status: null, // series-only: collections carry no lifecycle status
      illustrationCount: 12,
      kind: 'collection',
    });
    const proj = res.items.find((i) => i.kind === 'project')!;
    expect(proj).toMatchObject({ id: 'proj-1', type: 'Manga', status: 'en cours', slug: 'lames-de-brume', step: 'encrage Ch.1', illustrationCount: null });
  });

  it('folds in the caller\'s uncollected illustrations as kind:illustration rows', async () => {
    const illu = { id: 'illu-1', title: 'Étude d\'encre', image: 'img.jpg', createdAt: new Date('2024-05-01') };
    build([PROJECT()], [], [illu]);
    const res = await service.getMine('acc-me', q());
    const row = res.items.find((i) => i.kind === 'illustration')!;
    expect(row).toMatchObject({
      id: 'illu-1',
      title: 'Étude d\'encre',
      cover: 'img.jpg',
      type: 'illustration',
      status: null,
      slug: null,
      kind: 'illustration',
      illustrationCount: null,
    });
    expect(row.members).toEqual([{ id: 'acc-me', name: 'Moi', role: 'scenariste', self: true }]);
  });

  it('queries only the caller\'s UNCOLLECTED illustrations (no double-count with collections)', async () => {
    build([PROJECT()], [], []);
    await service.getMine('acc-me', q());
    expect(prisma.illustration.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { artistId: 'acc-me', collections: { none: {} } } }),
    );
  });

  it('type=illustrations returns ALL illustrations flat (incl. collected), no collection rows', async () => {
    const col = [{ id: 'c1', slug: 's', title: 'C', cover: null, count: 1 }];
    // In this view the illustration query drops the `none` filter, so the mock returns collected + uncollected.
    const illu = [
      { id: 'i-uncollected', title: 'Solo', image: null, createdAt: new Date('2024-05-01') },
      { id: 'i-collected', title: 'Membre', image: null, createdAt: new Date('2024-04-01') },
    ];
    build([PROJECT({ kind: 'Manga' })], col, illu);
    const res = await service.getMine('acc-me', q({ type: 'illustrations' }));
    expect(res.items.every((i) => i.kind === 'illustration')).toBe(true);
    expect(res.items.map((i) => i.id).sort()).toEqual(['i-collected', 'i-uncollected']);
    // the illustration query must NOT restrict to uncollected in this view
    expect(prisma.illustration.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { artistId: 'acc-me' } }),
    );
  });

  it('type=collections returns only collection rows (no flat illustrations)', async () => {
    const col = [{ id: 'c1', slug: 's', title: 'C', cover: null, count: 1 }];
    const illu = [{ id: 'i1', title: 'Solo', image: null, createdAt: new Date('2024-05-01') }];
    build([PROJECT({ kind: 'Manga' })], col, illu);
    const res = await service.getMine('acc-me', q({ type: 'collections' }));
    expect(res.items.map((i) => i.id)).toEqual(['c1']);
    expect(res.items[0].kind).toBe('collection');
  });

  // CS-12: the title search is the database's job (see « search and filters run in the queries »): the
  // rows the queries return are listed as they come.
  it('q matches an uncollected illustration\'s title (case-insensitive, in the query)', async () => {
    const illu = [{ id: 'i1', title: 'Carnet secret', image: null, createdAt: new Date('2024-05-01') }];
    build([], [], illu);
    const res = await service.getMine('acc-me', q({ q: 'carnet' }));
    expect(prisma.illustration.findMany.mock.calls[0][0].where).toEqual({ artistId: 'acc-me', collections: { none: {} }, title: { contains: 'carnet', mode: 'insensitive' } });
    expect(res.items.map((i) => i.id)).toEqual(['i1']);
  });

  it('q filters both kinds by title, case-insensitive, in their queries', async () => {
    build([PROJECT({ id: 'p1', title: 'Lames de Brume' })], []);
    const res = await service.getMine('acc-me', q({ q: 'brume' }));
    expect(prisma.project.findMany.mock.calls[0][0].where.title).toEqual({ contains: 'brume', mode: 'insensitive' });
    expect(collections.getMine).toHaveBeenCalledWith('acc-me', 'brume');
    expect(res.items.map((i) => i.id)).toEqual(['p1']);
    expect(res.total).toBe(1);
  });

  it('status=en-cours includes en révision projects AND collections; en-pause/publies are exact', async () => {
    const projects = [
      PROJECT({ id: 'p-cours', status: 'en cours' }),
      PROJECT({ id: 'p-rev', status: 'en révision' }),
      PROJECT({ id: 'p-pause', status: 'en pause' }),
      PROJECT({ id: 'p-pub', status: 'publié' }),
    ];
    const col = [{ id: 'c1', slug: 's', title: 'C', cover: null, count: 1 }];

    // en-cours includes en révision series but EXCLUDES the null-status collection.
    build(projects, col);
    let res = await service.getMine('acc-me', q({ status: 'en-cours' }));
    expect(res.items.map((i) => i.id).sort()).toEqual(['p-cours', 'p-rev']);

    build(projects, col);
    res = await service.getMine('acc-me', q({ status: 'en-pause' }));
    expect(res.items.map((i) => i.id)).toEqual(['p-pause']);

    build(projects, col);
    res = await service.getMine('acc-me', q({ status: 'publies' }));
    expect(res.items.map((i) => i.id)).toEqual(['p-pub']);

    // tous includes the null-status collection.
    build(projects, col);
    res = await service.getMine('acc-me', q({ status: 'tous' }));
    expect(res.items.map((i) => i.id)).toContain('c1');
  });

  it('type filter maps param → project kind; collections filter isolates collection rows', async () => {
    const projects = [
      PROJECT({ id: 'p-manga', kind: 'Manga' }),
      PROJECT({ id: 'p-histoire', kind: 'Histoire' }),
    ];
    const col = [{ id: 'c1', slug: 's', title: 'C', cover: null, count: 1 }];

    build(projects, col);
    let res = await service.getMine('acc-me', q({ type: 'manga' }));
    expect(res.items.map((i) => i.id)).toEqual(['p-manga']);

    build(projects, col);
    res = await service.getMine('acc-me', q({ type: 'histoire' }));
    expect(res.items.map((i) => i.id)).toEqual(['p-histoire']);

    build(projects, col);
    res = await service.getMine('acc-me', q({ type: 'collections' }));
    expect(res.items.map((i) => i.id)).toEqual(['c1']);
  });

  it('type composes (AND) with status', async () => {
    const projects = [
      PROJECT({ id: 'p-manga-pause', kind: 'Manga', status: 'en pause' }),
      PROJECT({ id: 'p-manga-cours', kind: 'Manga', status: 'en cours' }),
      PROJECT({ id: 'p-histoire-pause', kind: 'Histoire', status: 'en pause' }),
    ];
    build(projects, []);
    const res = await service.getMine('acc-me', q({ type: 'manga', status: 'en-pause' }));
    expect(res.items.map((i) => i.id)).toEqual(['p-manga-pause']);
  });

  it('paginates the merged set (page 2 slice + total across both kinds)', async () => {
    const projects = Array.from({ length: 21 }, (_, i) =>
      PROJECT({ id: `p${i}`, title: `P${i}`, createdAt: new Date(2024, 0, i + 1) }),
    );
    build(projects, [{ id: 'c1', slug: 's', title: 'C', cover: null, count: 1 }]);
    const res = await service.getMine('acc-me', q({ page: 2 }));
    expect(res.total).toBe(22);
    expect(res.page).toBe(2);
    expect(res.pageSize).toBe(20);
    expect(res.items).toHaveLength(2);
  });

  it('derives summary from the UNFILTERED merged set (active/enRevision/next release min-future)', async () => {
    const future1 = new Date(Date.now() + 11 * 864e5);
    const future2 = new Date(Date.now() + 14 * 864e5);
    const projects = [
      PROJECT({ id: 'a', status: 'en cours', nextReleaseAt: future2 }),
      PROJECT({ id: 'b', status: 'en révision', nextReleaseAt: future1 }),
      PROJECT({ id: 'c', status: 'en pause', nextReleaseAt: null }),
      PROJECT({ id: 'd', status: 'publié', nextReleaseAt: new Date(Date.now() - 864e5) }),
    ];
    build(projects, [{ id: 'col', slug: 's', title: 'C', cover: null, count: 1 }]);
    // filter to a single card, but summary must still reflect the whole set
    const res = await service.getMine('acc-me', q({ status: 'publies' }));
    expect(res.summary).toEqual({
      active: 2, // en cours + en révision (the null-status collection is not "active")
      enRevision: 1,
      nextReleaseAt: future1.toISOString(),
    });
  });

  it('members: owner first with self:true, then accepted invitees with their profile role; pending/declined excluded', async () => {
    const project = PROJECT({
      id: 'p',
      invitations: [
        { status: 'accepted', toUser: { id: 'acc-yuki', displayName: 'Yuki', profile: { creatorRoles: ['dessinateur'] } } },
        { status: 'pending', toUser: { id: 'acc-x', displayName: 'X', profile: { creatorRoles: ['scenariste'] } } },
      ],
    });
    build([project], []);
    const res = await service.getMine('acc-me', q());
    expect(res.items[0].members).toEqual([
      { id: 'acc-me', name: 'Moi', role: 'scenariste', self: true },
      { id: 'acc-yuki', name: 'Yuki', role: 'dessinateur', self: false },
    ]);
  });

  it('queries the caller\'s owned AND member (WorkCreator) projects', async () => {
    build([PROJECT()], []);
    await service.getMine('acc-me', q());
    expect(prisma.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, archivedAt: null, OR: [{ ownerId: 'acc-me' }, { work: { creators: { some: { accountId: 'acc-me', retiredAt: null } } } }] },
      }),
    );
  });

  it('CS-16: isMemberOf grants nothing on a soft-deleted project, not even to its owner', () => {
    const project = { ownerId: 'acc-me', work: { creators: [{ accountId: 'acc-yuki' }] } };
    expect(isMemberOf(project, 'acc-me')).toBe(true);
    expect(isMemberOf({ ...project, deletedAt: new Date() }, 'acc-me')).toBe(false);
    expect(isMemberOf({ ...project, deletedAt: new Date() }, 'acc-yuki')).toBe(false);
  });

  it('CS-16: the « supprimés » list is the projects the caller can restore (owner, leader, co-leader), with their purge date', async () => {
    const at = new Date('2026-12-01T00:00:00Z');
    build([PROJECT({ deletedAt: at })], []);
    const res = await service.getMine('acc-me', q({ deleted: true }));
    const where = prisma.project.findMany.mock.calls[0][0].where;
    expect(where.deletedAt).toEqual({ not: null });
    expect(where.OR[1].work.creators.some.groupRole).toEqual({ in: ['leader', 'coleader'] });
    expect(res.items[0]).toMatchObject({ deletedAt: at.toISOString(), purgeAt: '2026-12-31T00:00:00.000Z' });
  });

  // ── Studio 3A « Ce que tu produis » ─────────────────────────────────────────
  describe('CS-12 search and filters run in the queries', () => {
    it('the title search is part of the project, collection and illustration queries', async () => {
      await service.getMine('acc-me', q({ q: 'brume' }));
      const projectWhere = prisma.project.findMany.mock.calls[0][0].where;
      expect(projectWhere.title).toEqual({ contains: 'brume', mode: 'insensitive' });
      expect(collections.getMine).toHaveBeenCalledWith('acc-me', 'brume');
      expect(prisma.illustration.findMany.mock.calls[0][0].where.title).toEqual({ contains: 'brume', mode: 'insensitive' });
    });

    it('a type filter only loads what it can show', async () => {
      await service.getMine('acc-me', q({ type: 'manga' }));
      expect(collections.getMine).not.toHaveBeenCalled();
      expect(prisma.illustration.findMany).not.toHaveBeenCalled();
      prisma.project.findMany.mockClear();
      await service.getMine('acc-me', q({ type: 'collections' }));
      expect(prisma.project.findMany).not.toHaveBeenCalled();
      expect(collections.getMine).toHaveBeenCalled();
    });
  });

  describe('Studio 3A', () => {
    const WORK = (o: Record<string, unknown> = {}) => ({
      format: 'Manga',
      publishedAt: new Date('2024-01-01'),
      creators: [
        { accountId: 'acc-me', groupRole: 'leader', permissions: [] },
        { accountId: 'acc-yuki', groupRole: 'member', permissions: ['corrections'] },
      ],
      ...o,
    });

    it('archived:true lists ONLY archived projects, and no collections / illustrations (they cannot be archived)', async () => {
      build([PROJECT({ archivedAt: new Date('2024-06-01'), work: WORK() })], [{ id: 'c1', slug: 's', title: 'C', cover: null, count: 1 }]);
      const res = await service.getMine('acc-me', q({ archived: true }));
      expect(prisma.project.findMany.mock.calls[0][0].where.archivedAt).toEqual({ not: null });
      expect(collections.getMine).not.toHaveBeenCalled();
      expect(prisma.illustration.findMany).not.toHaveBeenCalled();
      expect(res.items.map((i) => i.id)).toEqual(['proj-1']);
      expect(res.items[0].archivedAt).toBe('2024-06-01T00:00:00.000Z');
    });

    it('a project row carries counts, « chez toi », members, chapter, publication and the viewer gates', async () => {
      build([PROJECT({ workId: 'work-1', work: WORK() })]);
      prisma.page.groupBy.mockResolvedValue([
        { projectId: 'proj-1', chapterId: 'ch-1', stage: 'valide', _count: { _all: 20 } },
        { projectId: 'proj-1', chapterId: 'ch-2', stage: 'valide', _count: { _all: 10 } },
        { projectId: 'proj-1', chapterId: 'ch-2', stage: 'encrage', _count: { _all: 32 } },
      ]);
      // Holder = FIRST assignee: pg1 + pg2 held by me; pg3 held by Yuki (I am only second).
      prisma.pageAssignee.findMany.mockResolvedValue([
        { pageId: 'pg1', userId: 'acc-me', page: { projectId: 'proj-1' } },
        { pageId: 'pg3', userId: 'acc-yuki', page: { projectId: 'proj-1' } },
        { pageId: 'pg2', userId: 'acc-me', page: { projectId: 'proj-1' } },
        { pageId: 'pg3', userId: 'acc-me', page: { projectId: 'proj-1' } },
        { pageId: 'pg1', userId: 'acc-yuki', page: { projectId: 'proj-1' } },
      ]);
      // Ch. 3 has no card yet, but Ch. 2 is the FIRST chapter still in production (Studio defaultChapter).
      prisma.chapter.findMany.mockResolvedValue([
        { id: 'ch-1', workId: 'work-1', number: 1, title: 'Le départ', status: 'published', publishAt: new Date('2024-02-01') },
        { id: 'ch-2', workId: 'work-1', number: 2, title: 'La rencontre', status: 'draft', publishAt: new Date('2024-02-01') },
        { id: 'ch-3', workId: 'work-1', number: 3, title: null, status: 'draft', publishAt: new Date('2024-02-01') },
      ]);
      const res = await service.getMine('acc-me', q());
      expect(res.items[0]).toMatchObject({
        pageCount: 62,
        validatedCount: 30,
        heldByMe: 2,
        memberCount: 2,
        currentChapter: { number: 2, title: 'La rencontre' },
        publishedChapter: 1,
        readyToPublish: false,
        online: true,
        archivedAt: null,
        canManage: true,
        canWrite: true,
      });
      // « chez toi » only counts cards still in flight, and only for the page of rows shown.
      const where = prisma.pageAssignee.findMany.mock.calls[0][0].where;
      expect(where.page).toMatchObject({ projectId: { in: ['proj-1'] }, stage: { not: 'valide' } });
    });

    it('readyToPublish when every card is validated and the latest chapter is not online; an unpublished Work is never online', async () => {
      build([PROJECT({ workId: 'work-1', work: WORK({ publishedAt: null }) })]);
      prisma.page.groupBy.mockResolvedValue([{ projectId: 'proj-1', chapterId: 'ch-5', stage: 'valide', _count: { _all: 88 } }]);
      prisma.chapter.findMany.mockResolvedValue([
        { id: 'ch-5', workId: 'work-1', number: 5, title: 'Fin', status: 'published', publishAt: new Date('2024-02-01') },
      ]);
      const res = await service.getMine('acc-me', q());
      expect(res.items[0]).toMatchObject({ readyToPublish: true, publishedChapter: null, online: false });
    });

    it('a plain member without « Écriture » can neither rename nor archive', async () => {
      build([PROJECT({ ownerId: 'acc-owner', work: WORK({ creators: [{ accountId: 'acc-me', groupRole: 'member', permissions: ['corrections'] }] }) })]);
      const res = await service.getMine('acc-me', q());
      expect(res.items[0]).toMatchObject({ canManage: false, canWrite: false, memberCount: 2 });
    });

    it("type=studio lists projects and collections but no standalone illustration (and skips that query)", async () => {
      const illu = [{ id: 'i1', title: 'Solo', image: null, createdAt: new Date('2024-05-01') }];
      build([PROJECT({ work: WORK() })], [{ id: 'c1', slug: 's', title: 'C', cover: null, count: 1 }], illu);
      const res = await service.getMine('acc-me', q({ type: 'studio' }));
      expect(res.items.map((i) => i.kind).sort()).toEqual(['collection', 'project']);
      expect(prisma.illustration.findMany).not.toHaveBeenCalled();
    });

    it('collection rows read as complete and online, renamable, never archivable', async () => {
      build([], [{ id: 'c1', slug: 's', title: 'Carnet', cover: null, count: 24 }]);
      const res = await service.getMine('acc-me', q());
      expect(res.items[0]).toMatchObject({
        kind: 'collection',
        pageCount: 24,
        validatedCount: 24,
        heldByMe: 0,
        online: true,
        canManage: false,
        canWrite: true,
      });
    });

    it('sort=activite puts the project with the latest card change first; sort=titre is alphabetical', async () => {
      const projects = [
        PROJECT({ id: 'p-old', title: 'Zéro', createdAt: new Date('2024-01-01'), work: WORK() }),
        PROJECT({ id: 'p-new', title: 'Alpha', createdAt: new Date('2024-05-01'), work: WORK() }),
      ];
      build(projects);
      prisma.page.groupBy.mockImplementation((args: { _max?: unknown }) =>
        Promise.resolve(args._max ? [{ projectId: 'p-old', _max: { updatedAt: new Date('2024-09-01') } }] : []),
      );
      let res = await service.getMine('acc-me', q({ sort: 'activite' }));
      expect(res.items.map((i) => i.id)).toEqual(['p-old', 'p-new']);

      build(projects);
      res = await service.getMine('acc-me', q({ sort: 'titre' }));
      expect(res.items.map((i) => i.id)).toEqual(['p-new', 'p-old']);
    });
  });

  // ── CS-12 bugfix: member projects appear, ownership indicator ─────────────
  it('an owned project reports isOwner:true', async () => {
    build([PROJECT()], []);
    const res = await service.getMine('acc-me', q());
    expect(res.items[0].isOwner).toBe(true);
  });

  it('a member-but-not-owner project appears with isOwner:false, the real owner + caller(self) as members', async () => {
    const member = PROJECT({
      id: 'p-member',
      ownerId: 'acc-owner',
      owner: { id: 'acc-owner', displayName: 'Aki', profile: { creatorRoles: ['dessinateur'] } },
      invitations: [
        { status: 'accepted', toUser: { id: 'acc-me', displayName: 'Moi', profile: { creatorRoles: ['scenariste'] } } },
      ],
    });
    build([member], []);
    const res = await service.getMine('acc-me', q());
    const row = res.items.find((i) => i.id === 'p-member')!;
    expect(row.isOwner).toBe(false);
    expect(row.members).toEqual([
      { id: 'acc-owner', name: 'Aki', role: 'dessinateur', self: false },
      { id: 'acc-me', name: 'Moi', role: 'scenariste', self: true },
    ]);
  });

  it('type=collaborations returns only member (isOwner:false) projects, not owned ones', async () => {
    const owned = PROJECT({ id: 'p-owned' }); // ownerId acc-me
    const member = PROJECT({
      id: 'p-member',
      ownerId: 'acc-owner',
      owner: { id: 'acc-owner', displayName: 'Aki', profile: { creatorRoles: ['dessinateur'] } },
      invitations: [
        { status: 'accepted', toUser: { id: 'acc-me', displayName: 'Moi', profile: { creatorRoles: ['scenariste'] } } },
      ],
    });
    build([owned, member], []);
    const res = await service.getMine('acc-me', q({ type: 'collaborations' }));
    expect(res.items.map((i) => i.id)).toEqual(['p-member']);
  });

  it('dedupes to one row when the caller is both owner and WorkCreator (no double row)', async () => {
    const p = PROJECT({ id: 'p-dup' });
    build([p, p], []); // OR would never duplicate in SQL, but guard against it anyway
    const res = await service.getMine('acc-me', q());
    expect(res.items.filter((i) => i.id === 'p-dup')).toHaveLength(1);
  });

  it('summary counts the merged owned+member set once', async () => {
    const owned = PROJECT({ id: 'p-own', status: 'en cours' });
    const member = PROJECT({
      id: 'p-mem',
      ownerId: 'acc-owner',
      owner: { id: 'acc-owner', displayName: 'Aki', profile: { creatorRoles: ['dessinateur'] } },
      status: 'en révision',
    });
    build([owned, member], []);
    const res = await service.getMine('acc-me', q());
    expect(res.summary).toEqual({ active: 2, enRevision: 1, nextReleaseAt: null });
  });

  // ── CS-1 §11: published one-shot → "terminé" ─────────────────────────────
  it('a published one-shot (linked Work) reads status "terminé"; unpublished stays stored', async () => {
    const published = PROJECT({ id: 'p-oneshot', status: 'en cours', work: { format: 'One-shot', publishedAt: new Date() } });
    const draft = PROJECT({ id: 'p-draft', status: 'en cours', work: { format: 'One-shot', publishedAt: null } });
    const serie = PROJECT({ id: 'p-serie', status: 'en cours', work: { format: 'Manga', publishedAt: new Date() } });
    build([published, draft, serie], []);
    const res = await service.getMine('acc-me', q());
    expect(res.items.find((i) => i.id === 'p-oneshot')!.status).toBe('terminé');
    expect(res.items.find((i) => i.id === 'p-draft')!.status).toBe('en cours');
    expect(res.items.find((i) => i.id === 'p-serie')!.status).toBe('en cours');
  });

  it('workSlug: the published œuvre slug for a published project, null while unpublished', async () => {
    const published = PROJECT({ id: 'p-pub', work: { format: 'Manga', slug: 'mon-oeuvre', publishedAt: new Date() } });
    const draft = PROJECT({ id: 'p-draft', work: { format: 'Manga', slug: 'brouillon', publishedAt: null } });
    build([published, draft], []);
    const res = await service.getMine('acc-me', q());
    expect(res.items.find((i) => i.id === 'p-pub')!.workSlug).toBe('mon-oeuvre');
    expect(res.items.find((i) => i.id === 'p-draft')!.workSlug).toBeNull();
  });

  it('status=publies matches both "publié" and a one-shot "terminé"', async () => {
    const pub = PROJECT({ id: 'p-pub', status: 'publié' });
    const done = PROJECT({ id: 'p-done', status: 'en cours', work: { format: 'One-shot', publishedAt: new Date() } });
    const cours = PROJECT({ id: 'p-cours', status: 'en cours' });
    build([pub, done, cours], []);
    const res = await service.getMine('acc-me', q({ status: 'publies' }));
    expect(res.items.map((i) => i.id).sort()).toEqual(['p-done', 'p-pub']);
  });
});

// ── CS-1: POST /projects create (transaction + seeding) ──────────────────────
describe('ProjectsService.create', () => {
  let service: ProjectsService;
  let prisma: Record<string, jest.Mock | Record<string, jest.Mock>>;
  let collections: { resolveContestId: jest.Mock };
  let media: { getForOwner: jest.Mock };
  let invitations: { create: jest.Mock };
  let calls: { seedFromProject: jest.Mock };

  const OWNER_ACC = { displayName: 'Moi', profile: { creatorRoles: ['dessinateur'] } };

  beforeEach(() => {
    prisma = {
      account: { findUnique: jest.fn().mockResolvedValue(OWNER_ACC) },
      work: {
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'work-1', slug: data.slug })),
        findMany: jest.fn().mockResolvedValue([]),
      },
      project: {
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'proj-1', slug: data.slug })),
        findMany: jest.fn().mockResolvedValue([]),
      },
      workCreator: {
        create: jest.fn().mockResolvedValue({}),
        // MR-1: the first RevenueSplit version reads the owner's 100 % back inside the transaction.
        findMany: jest.fn().mockResolvedValue([{ accountId: 'acc-me', sharePct: 100 }]),
      },
      revenueSplit: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'split-1' }),
      },
      fundingGoal: { create: jest.fn().mockResolvedValue({}) },
      conversation: { create: jest.fn().mockResolvedValue({ id: 'conv-1' }) },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
    } as any;
    collections = { resolveContestId: jest.fn(async (id?: string) => id ?? null) };
    media = { getForOwner: jest.fn() };
    invitations = { create: jest.fn().mockResolvedValue({ results: [] }) };
    calls = { seedFromProject: jest.fn().mockResolvedValue(undefined) };
    const slug = { slugify: (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') };
    service = new ProjectsService(
      prisma as unknown as PrismaService,
      collections as unknown as CollectionsService,
      slug as unknown as SlugService,
      media as unknown as MediaService,
      invitations as unknown as InvitationsService,
      calls as unknown as CallsService,
    );
  });

  const dto = (o: Partial<CreateProjectRequest> = {}): CreateProjectRequest => ({ type: 'manga', title: 'Lames de Brume', ...o });

  const workData = () => (prisma.work as Record<string, jest.Mock>).create.mock.calls[0][0].data;
  const projectData = () => (prisma.project as Record<string, jest.Mock>).create.mock.calls[0][0].data;

  it('rejects an empty title', async () => {
    await expect(service.create('acc-me', dto({ title: '   ' }))).rejects.toThrow(BadRequestException);
  });

  it('creates Work + Project in one transaction, shares one slug, returns {id,slug,workId,title}', async () => {
    const res = await service.create('acc-me', dto({ title: 'Lames de Brume' }));
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(workData().slug).toBe('lames-de-brume');
    expect(projectData().slug).toBe('lames-de-brume');
    expect(projectData().workId).toBe('work-1');
    expect(res).toEqual({ id: 'proj-1', slug: 'lames-de-brume', workId: 'work-1', title: 'Lames de Brume' });
  });

  it('suffixes the slug when it collides in Work OR Project', async () => {
    (prisma.work as Record<string, jest.Mock>).findMany.mockResolvedValue([{ slug: 'lames-de-brume' }]);
    (prisma.project as Record<string, jest.Mock>).findMany.mockResolvedValue([{ slug: 'lames-de-brume-2' }]);
    await service.create('acc-me', dto());
    expect(workData().slug).toBe('lames-de-brume-3');
  });

  it.each([
    ['manga', 'serie', 'Manga', 'Manga'],
    ['story', 'serie', 'Roman', 'Histoire (illustrée)'],
    ['manga', 'oneshot', 'One-shot', 'Manga'],
    ['story', 'oneshot', 'One-shot', 'Histoire (illustrée)'],
  ])('maps type=%s format=%s → Work.format %s, Project.kind %s', async (type, format, wf, kind) => {
    await service.create('acc-me', dto({ type: type as any, format: format as any }));
    expect(workData().format).toBe(wf);
    expect(projectData().kind).toBe(kind);
  });

  it('maps genre/themes F-20 ids → fr labels; Work.genre defaults, Project.genre null when none', async () => {
    await service.create('acc-me', dto({ genre: 'seinen', themes: ['action', 'adventure'] }));
    expect(workData().genre).toBe('Seinen');
    expect(workData().themes).toEqual(['Action', 'Aventure']);
    expect(projectData().genre).toBe('Seinen');
  });

  it('defaults Work.genre and nulls Project.genre when no genre given', async () => {
    await service.create('acc-me', dto());
    expect(workData().genre).toBe('Art');
    expect(projectData().genre).toBeNull();
  });

  it('rejects an unknown genre id (400)', async () => {
    await expect(service.create('acc-me', dto({ genre: 'not-a-genre' }))).rejects.toThrow(BadRequestException);
  });

  it('normalizes hashtags, persists audienceRating, leaves the Work unpublished', async () => {
    await service.create('acc-me', dto({ hashtags: ['Thriller', 'thriller', 'noir'], audienceRating: '16+' }));
    expect(workData().hashtags).toEqual(['thriller', 'noir']);
    expect(workData().audienceRating).toBe('16+');
    expect(workData().publishedAt).toBeNull();
  });

  it('adds the owner as the order-0 WorkCreator with the mapped role (first creator role)', async () => {
    await service.create('acc-me', dto());
    expect((prisma.workCreator as Record<string, jest.Mock>).create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ workId: 'work-1', accountId: 'acc-me', role: 'dessinateur', order: 0 }) }),
    );
  });

  // R2-1a (review BLK-3): the project's Discussion thread is provisioned WITH the project, inside the
  // same transaction — not lazily on the first Discussion-tab visit. Until this, a brand new project
  // showed no « Projet · … » row in anyone's Messages widget.
  it('R2-1a: provisions the project conversation with the owner as its participant, in the same transaction', async () => {
    await service.create('acc-me', dto({ title: 'Lames de Brume' }));
    const conv = (prisma.conversation as Record<string, jest.Mock>).create;
    expect(conv).toHaveBeenCalledTimes(1);
    expect(conv.mock.calls[0][0].data).toMatchObject({
      type: 'group',
      projectId: 'proj-1',
      name: 'Lames de Brume',
      createdBy: 'acc-me',
      participants: { create: [{ accountId: 'acc-me' }] },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('CS-10: the owner row is the group leader holding the whole revenue split', async () => {
    await service.create('acc-me', dto());
    expect((prisma.workCreator as Record<string, jest.Mock>).create.mock.calls[0][0].data).toMatchObject({
      groupRole: 'leader',
      sharePct: 100,
    });
  });

  it('MR-1: versions the first revenue split (owner 100 %) in the same transaction', async () => {
    await service.create('acc-me', dto());
    expect((prisma.revenueSplit as Record<string, jest.Mock>).create).toHaveBeenCalledWith({
      data: { scope: 'project', scopeId: 'work-1', version: 1, shares: [{ accountId: 'acc-me', pct: 100 }] },
    });
  });

  it('defaults the owner WorkCreator role to scenariste when the profile has no creator roles', async () => {
    (prisma.account as Record<string, jest.Mock>).findUnique.mockResolvedValue({ displayName: 'Moi', profile: { creatorRoles: [] } });
    await service.create('acc-me', dto());
    expect((prisma.workCreator as Record<string, jest.Mock>).create.mock.calls[0][0].data.role).toBe('scenariste');
  });

  it('creates FundingGoal rows for goals[] and stores tiers/dons/split in Work.soutien', async () => {
    await service.create('acc-me', dto({
      tiers: [{ name: 'Bronze', priceCents: 300 }],
      allowDonations: true,
      goals: [{ title: 'Impression', targetCents: 50000 }],
      revenueSplit: [{ accountId: 'acc-me', pct: 100 }],
    }));
    expect(workData().soutien).toEqual({
      tiers: [{ name: 'Bronze', priceCents: 300 }],
      allowDonations: true,
      revenueSplit: [{ accountId: 'acc-me', pct: 100 }],
    });
    expect((prisma.fundingGoal as Record<string, jest.Mock>).create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ workId: 'work-1', title: 'Impression', targetCents: 50000, order: 0 }) }),
    );
  });

  it('rejects a revenueSplit that does not total 100 %', async () => {
    await expect(
      service.create('acc-me', dto({ revenueSplit: [{ accountId: 'acc-me', pct: 60 }] })),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a revenueSplit accountId outside owner + invites', async () => {
    await expect(
      service.create('acc-me', dto({ invites: ['acc-a'], revenueSplit: [{ accountId: 'stranger', pct: 100 }] })),
    ).rejects.toThrow(BadRequestException);
  });

  it('accepts an empty revenueSplit (solo)', async () => {
    await expect(service.create('acc-me', dto())).resolves.toBeDefined();
  });

  it('validates contestId via the shared resolver and persists it on the Work', async () => {
    await service.create('acc-me', dto({ contestId: 'c1' }));
    expect(collections.resolveContestId).toHaveBeenCalledWith('c1');
    expect(workData().contestId).toBe('c1');
  });

  it('propagates a closed/unknown contest 400 from the resolver', async () => {
    collections.resolveContestId.mockRejectedValue(new BadRequestException('Concours introuvable ou clos'));
    await expect(service.create('acc-me', dto({ contestId: 'closed' }))).rejects.toThrow(BadRequestException);
  });

  it('resolves an owned ready cover media → Work.coverImage and Project.cover', async () => {
    media.getForOwner.mockResolvedValue({ kind: 'cover', status: 'ready', variants: { web: 'https://cdn/x.webp' } });
    await service.create('acc-me', dto({ cover: { mediaId: 'm1' } }));
    expect(media.getForOwner).toHaveBeenCalledWith('acc-me', 'm1');
    expect(workData().coverImage).toBe('https://cdn/x.webp');
    expect(projectData().cover).toBe('https://cdn/x.webp');
  });

  it('rejects a cover media of the wrong kind', async () => {
    media.getForOwner.mockResolvedValue({ kind: 'illustration', status: 'ready', variants: { web: 'x' } });
    await expect(service.create('acc-me', dto({ cover: { mediaId: 'm1' } }))).rejects.toThrow(BadRequestException);
  });

  it('fans out MC-3 invitations once with {toUsers, projectId}', async () => {
    await service.create('acc-me', dto({ invites: ['acc-a', 'acc-b'] }));
    expect(invitations.create).toHaveBeenCalledTimes(1);
    expect(invitations.create).toHaveBeenCalledWith('acc-me', { toUsers: ['acc-a', 'acc-b'], projectId: 'proj-1' });
  });

  it('seeds ONE MC-4 call from seeking counts (seats + genre ids)', async () => {
    await service.create('acc-me', dto({ seeking: { scenariste: 1, dessinateur: 2 }, genre: 'seinen', themes: ['action'], synopsis: 'Un récit.' }));
    expect(calls.seedFromProject).toHaveBeenCalledTimes(1);
    expect(calls.seedFromProject).toHaveBeenCalledWith('acc-me', {
      projectId: 'proj-1',
      title: 'Lames de Brume',
      seats: { scenariste: 1, dessinateur: 2 },
      genres: ['seinen', 'action'],
      description: 'Un récit.',
    });
  });

  it('seeds no call when all seeking counts are zero/absent', async () => {
    await service.create('acc-me', dto({ seeking: { scenariste: 0, dessinateur: 0 } }));
    expect(calls.seedFromProject).not.toHaveBeenCalled();
  });

  it('a side-effect failure does not roll back / fail the create', async () => {
    invitations.create.mockRejectedValue(new Error('notif down'));
    const res = await service.create('acc-me', dto({ invites: ['acc-a'] }));
    expect(res.id).toBe('proj-1');
  });
});

// ── CS-2: GET /projects/:slug workspace + PATCH info ──────────────────────────
describe('ProjectsService workspace (CS-2)', () => {
  let service: ProjectsService;
  let prisma: any;
  let media: { getForOwner: jest.Mock };
  let assets: { stripArt: jest.Mock };

  // Owner acc-me + workCreator acc-yuki; a linked Work with chapters and creators.
  const WORKSPACE = (o: Record<string, unknown> = {}) => ({
    id: 'proj-1',
    ownerId: 'acc-me',
    slug: 'lames-de-brume',
    cover: null,
    visibility: 'prive',
    collabOpen: false,
    workId: 'work-1',
    work: {
      id: 'work-1',
      slug: 'lames-de-brume',
      title: 'Lames de Brume',
      synopsis: 'Un récit.',
      hashtags: ['thriller'],
      coverImage: null,
      creators: [
        // CS-10 group columns ride along on the workspace query — viewer.canWrite is derived from them.
        { accountId: 'acc-me', role: 'scenariste', order: 0, groupRole: 'leader', permissions: [], account: { id: 'acc-me', displayName: 'Moi', avatar: null, profile: { creatorRoles: ['scenariste', 'dessinateur'] } } },
        { accountId: 'acc-yuki', role: 'dessinateur', order: 1, groupRole: 'member', permissions: ['ecriture', 'corrections'], account: { id: 'acc-yuki', displayName: 'Yuki', avatar: 'y.jpg', profile: { creatorRoles: ['dessinateur'] } } },
      ],
      chapters: [
        { id: 'ch-0', number: 0, title: 'Prologue', status: 'published', targetPages: 2 },
        { id: 'ch-1', number: 1, title: null, status: 'draft', targetPages: 20 },
      ],
    },
    pages: [
      { id: 'page-1', chapterId: 'ch-0', title: 'Page 1', stage: 'scenario', version: 1, fileTags: ['scenario'], linkedFileIds: [] },
    ],
    labels: [{ id: 'lab-1', name: 'À revoir', color: '#e8261c', createdAt: new Date('2024-01-01') }],
    ...o,
  });

  const build = (row: unknown = WORKSPACE()) => {
    prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue(row),
        update: jest.fn().mockResolvedValue({}),
      },
      work: { update: jest.fn().mockResolvedValue({}) },
      // CS-11 rights: no agreement, current members as loaded
      workCreator: { findMany: jest.fn().mockResolvedValue([{ workId: 'work-1', accountId: 'acc-me', retiredAt: null }]) },
      rightsAgreement: { findMany: jest.fn().mockResolvedValue([]) }, rightsConsent: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((ops: unknown) =>
        Array.isArray(ops) ? Promise.all(ops as Promise<unknown>[]) : (ops as (tx: unknown) => Promise<unknown>)(prisma),
      ),
    };
    media = { getForOwner: jest.fn() };
    assets = { stripArt: jest.fn().mockImplementation((c: string[][]) => Promise.resolve(c.map(() => null))) };
    const stub = () => ({}) as never;
    service = new ProjectsService(
      prisma as unknown as PrismaService,
      stub() as unknown as CollectionsService,
      stub() as unknown as SlugService,
      media as unknown as MediaService,
      stub() as unknown as InvitationsService,
      stub() as unknown as CallsService,
      assets as unknown as AssetsService,
    );
  };

  beforeEach(() => build());

  // ── getWorkspace ───────────────────────────────────────────────────────────
  describe('getWorkspace', () => {
    it('CS-11: counts the current members still to accept the rights in force (the « Avant de publier » row)', async () => {
      prisma.workCreator.findMany.mockResolvedValue([{ workId: 'work-1', accountId: 'acc-me', retiredAt: null }, { workId: 'work-1', accountId: 'acc-yuki', retiredAt: null }]);
      prisma.rightsAgreement.findMany.mockResolvedValue([{ id: 'ag-1', workId: 'work-1', version: 1, clauses: {}, consents: [{ accountId: 'acc-me' }] }]);
      expect((await service.getWorkspace('acc-me', 'lames-de-brume')).rightsPending).toBe(1);
      expect(prisma.workCreator.findMany.mock.calls[0][0].where).toEqual({ workId: { in: ['work-1'] }, account: { deletedAt: null } });
    });

    // R2-8b — the Tableau's chip row draws a progress bar, so the workspace payload carries the same
    // derived value as the Chapitres tab. Derived in-memory from the pages already loaded (no N+1).
    it('carries a targetPages / progressPct for EVERY chapter (R3-2 — never null)', async () => {
      const res = await service.getWorkspace('acc-me', 'lames-de-brume');
      // ch-0: 1 linked card, not at the terminal stage → 0 done of 2 planned.
      expect(res.chapters[0]).toMatchObject({ targetPages: 2, progressPct: 0 });
      // ch-1: nobody planned it by hand, so it carries the default 20 — still a real percentage.
      expect(res.chapters[1]).toMatchObject({ targetPages: 20, progressPct: 0 });
    });

    // DB pass 2026-08-02 — the stored `Chapter.plancheCount` column is gone: nothing in apps/api ever
    // wrote it, so it stayed at its seeded value forever. In the WORKSPACE the number means "board
    // cards attached to this chapter" (the same thing CS-7's Chapitres tab counts), NOT the reader's
    // `Planche` rows — so it is derived from `project.pages`, already loaded by the same query.
    it('derives plancheCount from the board cards already loaded (no extra query)', async () => {
      const res = await service.getWorkspace('acc-me', 'lames-de-brume');
      // ch-0 owns page-1; ch-1 owns nothing.
      expect(res.chapters.map((c) => c.plancheCount)).toEqual([1, 0]);
      expect(prisma.project.findUnique).toHaveBeenCalledTimes(1);
    });

    it('returns the full payload for a member: ordered members, chapters and pages', async () => {
      const res = await service.getWorkspace('acc-me', 'lames-de-brume');
      expect(res.title).toBe('Lames de Brume');
      expect(res.workSlug).toBe('lames-de-brume');
      expect(res.workId).toBe('work-1'); // Infos « Avis du lectorat » reads /works/:workId/reviews
      expect(res.members.map((m) => m.accountId)).toEqual(['acc-me', 'acc-yuki']);
      // Both profile roles → both icons for acc-me; single role for acc-yuki.
      expect(res.members.map((m) => m.roles)).toEqual([['scenariste', 'dessinateur'], ['dessinateur']]);
      expect(res.chapters.map((c) => c.number)).toEqual([0, 1]);
      expect(res.pages).toHaveLength(1);
      expect(res.viewer).toEqual({ isMember: true, isOwner: true, canWrite: true, canManage: true, isLeader: true, canMerge: true });
      // CS-2 card-modal: the project label palette rides along for the filter row + modal picker.
      expect(res.labels).toEqual([{ id: 'lab-1', name: 'À revoir', color: '#e8261c' }]);
    });

    // The legacy CS-2 `reviews` block read EVERY review unpaginated and served the text of moderation-deleted
    // ones (it only knew the pre-PUB-3 `hidden` flag). Infos reads the PUB-3 endpoint now: the workspace
    // neither loads nor returns reviews.
    it('neither loads nor returns the work reviews (Infos reads GET /works/:workId/reviews)', async () => {
      const res = await service.getWorkspace('acc-me', 'lames-de-brume');
      expect(res).not.toHaveProperty('reviews');
      expect(prisma.project.findUnique.mock.calls[0][0].include.work.include).not.toHaveProperty('reviews');
    });

    it('a non-owner member sees isMember:true, isOwner:false', async () => {
      const res = await service.getWorkspace('acc-yuki', 'lames-de-brume');
      // acc-yuki is a plain `member` row: holds « Écriture » but no leadership → canManage false, and the
      // default permissions carry no « Fusion » → canMerge false (CS-19: their versions are proposals).
      expect(res.viewer).toEqual({ isMember: true, isOwner: false, canWrite: true, canManage: false, isLeader: false, canMerge: false });
    });

    it('a non-member on a PUBLIC project gets a read-only payload (isMember:false)', async () => {
      build(WORKSPACE({ visibility: 'public' }));
      const res = await service.getWorkspace('stranger', 'lames-de-brume');
      expect(res.viewer).toEqual({ isMember: false, isOwner: false, canWrite: false, canManage: false, isLeader: false, canMerge: false });
    });

    it('a non-member on a PRIVE project gets 404 (no existence leak)', async () => {
      await expect(service.getWorkspace('stranger', 'lames-de-brume')).rejects.toThrow(NotFoundException);
    });

    // « A membership change affects the FUTURE »: a removed member's row is RETIRED, not deleted. They
    // keep their credit (5C « Crédits affichés ») but are out of the team and out of the workspace.
    describe('a retired creator (removed / left)', () => {
      const withRetiredYuki = () => {
        const ws = WORKSPACE() as { work: { creators: Record<string, unknown>[] } };
        ws.work.creators[1].retiredAt = new Date('2026-12-10T10:00:00.000Z');
        return ws;
      };

      it('keeps their credit but leaves the team', async () => {
        build(withRetiredYuki());
        const res = await service.getWorkspace('acc-me', 'lames-de-brume');
        expect(res.members.map((m) => m.accountId)).toEqual(['acc-me']);
        expect(res.credits?.map((m) => [m.accountId, m.role])).toEqual([
          ['acc-me', 'scenariste'],
          ['acc-yuki', 'dessinateur'],
        ]);
      });

      it('is no longer a member: a private workspace 404s for them', async () => {
        build(withRetiredYuki());
        await expect(service.getWorkspace('acc-yuki', 'lames-de-brume')).rejects.toThrow(NotFoundException);
      });
    });

    it('a non-member on an INVITATION project gets 404', async () => {
      build(WORKSPACE({ visibility: 'invitation' }));
      await expect(service.getWorkspace('stranger', 'lames-de-brume')).rejects.toThrow(NotFoundException);
    });

    it('unknown slug → 404', async () => {
      build(null);
      await expect(service.getWorkspace('acc-me', 'nope')).rejects.toThrow(NotFoundException);
    });

    // CS-20 A7 — the handoff pin's `stale` is derived from the ONE workspace read. The prisma stub
    // exposes no `asset` / `assetVersion` model at all, so a per-card version lookup would throw
    // here rather than quietly ship an N+1 to production.
    it('derives every card\'s handoff pin from the single workspace read (no per-card version lookup)', async () => {
      build(
        WORKSPACE({
          pages: [
            { id: 'page-1', chapterId: 'ch-0', title: 'Page 1', stage: 'nemu', fileTags: [], linkedFileIds: [], drawnAgainstVersion: 2, drawnAgainstAsset: { id: 'as-1', currentVersion: 5 } },
            { id: 'page-2', chapterId: 'ch-0', title: 'Page 2', stage: 'nemu', fileTags: [], linkedFileIds: [], drawnAgainstVersion: 5, drawnAgainstAsset: { id: 'as-1', currentVersion: 5 } },
            { id: 'page-3', chapterId: 'ch-0', title: 'Page 3', stage: 'scenario', fileTags: [], linkedFileIds: [] },
          ],
        }),
      );
      const res = await service.getWorkspace('acc-me', 'lames-de-brume');
      expect(res.pages.map((p) => p.handoff)).toEqual([
        { assetId: 'as-1', version: 2, headVersion: 5, stale: true },
        { assetId: 'as-1', version: 5, headVersion: 5, stale: false },
        null,
      ]);
      expect(prisma.project.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.asset).toBeUndefined();
      expect(prisma.assetVersion).toBeUndefined();
      // …and the pinned head rides along as a nested select on the same read.
      expect(prisma.project.findUnique.mock.calls[0][0].include.pages.include.drawnAgainstAsset).toEqual({
        select: { id: true, currentVersion: true },
      });
    });

    // Chemin de fer artwork (owner 2026-12-15, CS7-E15 back): each tile draws its planche's most
    // advanced drawing. The candidates' media ids ride the SAME workspace read (assetLinks), then ONE
    // batched F-10 resolution for the whole project: never a lookup per planche.
    describe('planche artwork (art)', () => {
      const link = (id: string, type: string, kind: string | null, mediaId: string, updatedAt = '2026-12-01') => ({
        asset: { id, type, kind, filename: `${id}.png`, currentVersion: 1, mediaId, updatedAt: new Date(updatedAt) },
      });
      const ART = (m: string) => ({ thumb: `https://signed/${m}/thumb`, web: `https://signed/${m}/web` });
      const withLinks = (visibility = 'prive') =>
        build(
          WORKSPACE({
            visibility,
            pages: [
              // lettrage beats encrage beats nemu; the scenario and the reference are never artwork.
              { id: 'p1', chapterId: 'ch-0', title: 'P1', stage: 'encrage', fileTags: [], linkedFileIds: [], assetLinks: [link('a-nemu', 'dessin', 'nemu', 'm-nemu'), link('a-enc', 'dessin', 'encrage', 'm-enc'), link('a-scn', 'scenario', 'scenario', 'm-scn'), link('a-ref', 'ref', 'references', 'm-ref')] },
              // the encrage is a .clip (no thumb derivative): the nemu that has one stands in.
              { id: 'p2', chapterId: 'ch-0', title: 'P2', stage: 'encrage', fileTags: [], linkedFileIds: [], assetLinks: [link('a-clip', 'dessin', 'encrage', 'm-clip'), link('a-nemu2', 'dessin', 'nemu', 'm-nemu2')] },
              // a pre-rework (kind-less) page file, and within one rank the latest file wins.
              { id: 'p3', chapterId: 'ch-0', title: 'P3', stage: 'nemu', fileTags: [], linkedFileIds: [], assetLinks: [link('a-old', 'page', null, 'm-old', '2026-11-01'), link('a-new', 'page', null, 'm-new', '2026-12-10')] },
              { id: 'p4', chapterId: 'ch-0', title: 'P4', stage: 'scenario', fileTags: [], linkedFileIds: [], assetLinks: [] },
            ],
          }),
        );

      it('hands each planche its drawings best first to ONE batched resolution, and draws what it picks', async () => {
        withLinks();
        assets.stripArt.mockResolvedValue([ART('m-enc'), ART('m-nemu2'), ART('m-new'), null]);
        const res = await service.getWorkspace('acc-me', 'lames-de-brume');
        expect(res.pages.map((p) => p.art)).toEqual([ART('m-enc'), ART('m-nemu2'), ART('m-new'), null]);
        expect(assets.stripArt).toHaveBeenCalledTimes(1);
        // lettrage › encrage › nemu › kind-less page › dessin; the latest file first within a rank.
        expect(assets.stripArt.mock.calls[0][0]).toEqual([['m-enc', 'm-nemu'], ['m-clip', 'm-nemu2'], ['m-new', 'm-old'], []]);
        // The media ids come from the workspace read itself.
        expect(prisma.project.findUnique.mock.calls[0][0].include.pages.include.assetLinks.include.asset.select).toMatchObject({ mediaId: true, updatedAt: true });
      });

      it('is never resolved for a non-member: project files are member-only (CS-3)', async () => {
        withLinks('public');
        const res = await service.getWorkspace('stranger', 'lames-de-brume');
        expect(res.pages.every((p) => p.art === null)).toBe(true);
        expect(assets.stripArt).not.toHaveBeenCalled();
      });
    });
  });

  // ── updateInfo ─────────────────────────────────────────────────────────────
  describe('updateInfo', () => {
    it('writes title to BOTH Project and Work', async () => {
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { title: '  Nouveau titre  ' });
      expect(prisma.work.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title: 'Nouveau titre' }) }));
      expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title: 'Nouveau titre' }) }));
      expect(res.title).toBe('Nouveau titre');
    });

    it('rejects an empty title (400 "Un titre est requis")', async () => {
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { title: '   ' })).rejects.toThrow('Un titre est requis');
    });

    it('writes synopsis to Work', async () => {
      await service.updateInfo('acc-me', 'lames-de-brume', { synopsis: 'Nouvelle intrigue.' });
      expect(prisma.work.update).toHaveBeenCalledWith(expect.objectContaining({ data: { synopsis: 'Nouvelle intrigue.' } }));
    });

    // CS-14 — En cours / Terminé
    const withWork = (o: Record<string, unknown>) => build(WORKSPACE({ work: { ...WORKSPACE().work, ...o } }));

    it('CS-14: writes complete on a Manga work', async () => {
      withWork({ format: 'Manga', complete: false });
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { complete: true });
      expect(prisma.work.update).toHaveBeenCalledWith(expect.objectContaining({ data: { complete: true } }));
      expect(res.complete).toBe(true);
    });

    it('CS-14: a non-member gets 403 when sending complete', async () => {
      build(WORKSPACE({ visibility: 'public' }));
      await expect(service.updateInfo('stranger', 'lames-de-brume', { complete: true })).rejects.toThrow(ForbiddenException);
      expect(prisma.work.update).not.toHaveBeenCalled();
    });

    it('CS-14: rejects complete on an Illustration(s) work (400)', async () => {
      withWork({ format: 'Illustration(s)' });
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { complete: true })).rejects.toThrow(BadRequestException);
      expect(prisma.work.update).not.toHaveBeenCalled();
    });

    it('CS-14: a published one-shot is always normalized to complete=true, whatever the client sends', async () => {
      withWork({ format: 'One-shot', publishedAt: new Date(), complete: true });
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { complete: false });
      expect(prisma.work.update).toHaveBeenCalledWith(expect.objectContaining({ data: { complete: true } }));
      expect(res.complete).toBe(true);
    });

    it('CS-14: an unpublished one-shot keeps the client value', async () => {
      withWork({ format: 'One-shot', publishedAt: null, complete: false });
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { complete: false });
      expect(res.complete).toBe(false);
    });

    it('normalizes hashtags → Work.hashtags', async () => {
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { hashtags: ['#Noir', 'noir', 'Thriller'] });
      expect(prisma.work.update).toHaveBeenCalledWith(expect.objectContaining({ data: { hashtags: ['noir', 'thriller'] } }));
      expect(res.hashtags).toEqual(['noir', 'thriller']);
    });

    it('writes collabOpen → Project.collabOpen', async () => {
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { collabOpen: true });
      expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: { collabOpen: true } }));
      expect(res.collabOpen).toBe(true);
    });

    it('validates a cover media (kind/ready/owner) and writes the URL to Work.coverImage AND Project.cover', async () => {
      media.getForOwner.mockResolvedValue({ kind: 'cover', status: 'ready', variants: { web: 'https://cdn/c.webp' } });
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { cover: { mediaId: 'm1' } });
      expect(media.getForOwner).toHaveBeenCalledWith('acc-me', 'm1');
      expect(prisma.work.update).toHaveBeenCalledWith(expect.objectContaining({ data: { coverImage: 'https://cdn/c.webp' } }));
      expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: { cover: 'https://cdn/c.webp' } }));
      expect(res.cover).toBe('https://cdn/c.webp');
    });

    it('rejects a cover media of the wrong kind (400)', async () => {
      media.getForOwner.mockResolvedValue({ kind: 'illustration', status: 'ready', variants: { web: 'x' } });
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { cover: { mediaId: 'm1' } })).rejects.toThrow(BadRequestException);
    });

    it('cover:null clears both Work.coverImage and Project.cover', async () => {
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { cover: null });
      expect(prisma.work.update).toHaveBeenCalledWith(expect.objectContaining({ data: { coverImage: null } }));
      expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: { cover: null } }));
      expect(res.cover).toBeNull();
    });

    it('403 for a non-member on a public project', async () => {
      build(WORKSPACE({ visibility: 'public' }));
      await expect(service.updateInfo('stranger', 'lames-de-brume', { title: 'x' })).rejects.toThrow(ForbiddenException);
    });

    it('404 for a non-member on a non-public project (no leak)', async () => {
      await expect(service.updateInfo('stranger', 'lames-de-brume', { title: 'x' })).rejects.toThrow(NotFoundException);
    });

    // CS-10 D-2 (inferred extension): PATCH /projects/:slug edits project content, so it resolves
    // through the WRITE resolver. Every case above runs as `acc-me`, the OWNER, who short-circuits the
    // permission check — the exact blind spot that hid B-4's ungated routes behind 81 green tests.
    describe('CS-10 — « Écriture » gate', () => {
      const member = (accountId: string, groupRole: string, permissions: string[]) => ({
        accountId,
        groupRole,
        permissions,
        role: 'scenariste',
        order: 0,
        account: { id: accountId, displayName: accountId, avatar: null, profile: null },
      });
      const ROSTER = [
        member('acc-me', 'leader', []),
        member('acc-writer', 'member', ['ecriture']),
        member('acc-reader', 'member', ['corrections']), // « Écriture » explicitly OFF
        member('acc-co', 'coleader', []),
      ];
      const withRoster = () => build(WORKSPACE({ work: { ...WORKSPACE().work, creators: ROSTER } }));

      it.each([
        ['the owner', 'acc-me'],
        ['a co-leader', 'acc-co'],
        ['a member holding « Écriture »', 'acc-writer'],
      ])('allows %s', async (_who, accountId) => {
        withRoster();
        await expect(service.updateInfo(accountId, 'lames-de-brume', { title: 'Nouveau' })).resolves.toBeDefined();
      });

      it('refuses a member WITHOUT « Écriture » (403) and persists nothing', async () => {
        withRoster();
        await expect(service.updateInfo('acc-reader', 'lames-de-brume', { title: 'Nouveau' })).rejects.toThrow(ForbiddenException);
        expect(prisma.work.update).not.toHaveBeenCalled();
        expect(prisma.project.update).not.toHaveBeenCalled();
      });

      it('resolveMemberProject loads groupRole + permissions (a resolver that cannot see them cannot gate)', async () => {
        withRoster();
        await service.updateInfo('acc-me', 'lames-de-brume', { title: 'Nouveau' });
        expect(prisma.project.findUnique.mock.calls[0][0].include.work.include.creators.select).toMatchObject({
          accountId: true,
          groupRole: true,
          permissions: true,
        });
      });

      it('viewer.canManage is true for a co-leader (canManageProject, not isGroupLeader)', async () => {
        withRoster();
        const res = await service.getWorkspace('acc-co', 'lames-de-brume');
        expect(res.viewer.canManage).toBe(true);
      });

      // Studio 3A — Archiver / Restaurer is a lifecycle change: leadership only (owner ∪ leader ∪ co-leader).
      describe('setArchived', () => {
        it.each([
          ['the owner', 'acc-me'],
          ['a co-leader', 'acc-co'],
        ])('lets %s archive, then restore', async (_who, accountId) => {
          withRoster();
          const res = await service.setArchived(accountId, 'lames-de-brume', true);
          expect(res.archivedAt).toEqual(expect.any(String));
          expect(prisma.project.update).toHaveBeenCalledWith({
            where: { id: 'proj-1' },
            data: expect.objectContaining({ archivedAt: expect.any(Date) }),
          });
          await expect(service.setArchived(accountId, 'lames-de-brume', false)).resolves.toEqual({ archivedAt: null });
          expect(prisma.project.update).toHaveBeenLastCalledWith({
            where: { id: 'proj-1' },
            data: expect.objectContaining({ archivedAt: null }),
          });
        });

        // « Archivés · hors ligne » — archiving unpublishes the work (every public listing filters on
        // Work.publishedAt) and parks the date; restoring republishes it with the SAME date.
        it('archiving takes a published work offline and restoring puts back the same date', async () => {
          const published = new Date('2024-05-01T10:00:00.000Z');
          build(WORKSPACE({ work: { ...WORKSPACE().work, publishedAt: published } }));
          await service.setArchived('acc-me', 'lames-de-brume', true);
          expect(prisma.project.update).toHaveBeenCalledWith({
            where: { id: 'proj-1' },
            data: { archivedAt: expect.any(Date), archivedPublishedAt: published },
          });
          expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { publishedAt: null } });

          build(WORKSPACE({ archivedAt: new Date('2024-06-01'), archivedPublishedAt: published, work: { ...WORKSPACE().work, publishedAt: null } }));
          await service.setArchived('acc-me', 'lames-de-brume', false);
          expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'proj-1' }, data: { archivedAt: null, archivedPublishedAt: null } });
          expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { publishedAt: published } });
        });

        it('archiving a never-published work writes no publication date', async () => {
          build(WORKSPACE({ work: { ...WORKSPACE().work, publishedAt: null } }));
          await service.setArchived('acc-me', 'lames-de-brume', true);
          expect(prisma.work.update).not.toHaveBeenCalled();
        });

        it('keeps the original date when archiving an already archived project', async () => {
          build(WORKSPACE({ archivedAt: new Date('2024-04-01') }));
          const res = await service.setArchived('acc-me', 'lames-de-brume', true);
          expect(res.archivedAt).toBe('2024-04-01T00:00:00.000Z');
        });

        it('refuses a member, even one holding « Écriture » (403), and writes nothing', async () => {
          withRoster();
          await expect(service.setArchived('acc-writer', 'lames-de-brume', true)).rejects.toThrow(ForbiddenException);
          expect(prisma.project.update).not.toHaveBeenCalled();
        });

        it('404 for a non-member of a private project (no leak)', async () => {
          await expect(service.setArchived('stranger', 'lames-de-brume', true)).rejects.toThrow(NotFoundException);
        });
      });
    });
  });

  // ── Studio 5C « La fiche publique » ─────────────────────────────────────────
  describe('Studio 5C fiche publique', () => {
    it('getWorkspace carries the 5C fields, the credit role, and the 5E chapter fields from the same read', async () => {
      build(
        WORKSPACE({
          altTitle: 'Tide',
          rhythm: 'Un chapitre par mois',
          warnings: ['Violence'],
          work: {
            ...WORKSPACE().work,
            genre: 'Seinen',
            audienceRating: '16+',
            language: 'Français',
            readCount: 9800,
            favoriteCount: 1240,
            chapters: [
              { id: 'ch-0', number: 0, title: 'Prologue', status: 'published', targetPages: 2, resume: 'Un quai.', coverImage: 'https://cdn/ch0.webp', warnings: ['Noyade'], tags: ['port'], endNote: 'Merci.', publishAt: new Date('2026-09-30T00:00:00Z'), hasCover: false },
            ],
          },
        }),
      );
      const res = await service.getWorkspace('acc-me', 'lames-de-brume');
      expect(res).toMatchObject({
        altTitle: 'Tide',
        rhythm: 'Un chapitre par mois',
        warnings: ['Violence'],
        genre: 'Seinen',
        audienceRating: '16+',
        language: 'Français',
        readCount: 9800,
        favoriteCount: 1240,
      });
      expect(res.members.map((m) => m.role)).toEqual(['scenariste', 'dessinateur']);
      expect(res.chapters[0]).toMatchObject({
        resume: 'Un quai.',
        coverImage: 'https://cdn/ch0.webp',
        warnings: ['Noyade'],
        tags: ['port'],
        endNote: 'Merci.',
        publishAt: '2026-09-30T00:00:00.000Z',
        hasCover: false, // Studio 1E — the « Couverture » toggle in the table de montage
      });
      expect(prisma.project.findUnique).toHaveBeenCalledTimes(1);
    });

    it('writes altTitle / rhythm / warnings to the Project (blank altTitle → null)', async () => {
      const res = await service.updateInfo('acc-me', 'lames-de-brume', {
        altTitle: '  ',
        rhythm: 'Un chapitre par mois',
        warnings: ['Violence', 'Addictions', 'Violence'],
      });
      expect(prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { altTitle: null, rhythm: 'Un chapitre par mois', warnings: ['Violence', 'Addictions'] } }),
      );
      expect(res).toMatchObject({ altTitle: null, rhythm: 'Un chapitre par mois', warnings: ['Violence', 'Addictions'] });
    });

    it('rejects a warning or a rhythm outside the closed vocabularies (400) and writes nothing', async () => {
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { warnings: ['Gore'] })).rejects.toThrow(BadRequestException);
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { rhythm: 'Quand on peut' })).rejects.toThrow(BadRequestException);
      expect(prisma.project.update).not.toHaveBeenCalled();
    });

    it('writes genre (F-20 id → fr label) through to Work AND Project, audience + language to the Work', async () => {
      const res = await service.updateInfo('acc-me', 'lames-de-brume', { genre: 'seinen', audienceRating: '16+', language: 'English' });
      expect(prisma.work.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { genre: 'Seinen', audienceRating: '16+', language: 'English' } }),
      );
      expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: { genre: 'Seinen' } }));
      expect(res).toMatchObject({ genre: 'Seinen', audienceRating: '16+', language: 'English' });
    });

    it('rejects an unknown genre id, audience rating or language (400)', async () => {
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { genre: 'nope' })).rejects.toThrow(BadRequestException);
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { audienceRating: '21+' })).rejects.toThrow(BadRequestException);
      await expect(service.updateInfo('acc-me', 'lames-de-brume', { language: 'Klingon' })).rejects.toThrow(BadRequestException);
    });

    describe('visibility — leadership only', () => {
      const ROSTER = [
        { accountId: 'acc-me', groupRole: 'leader', permissions: [], role: 'scenariste', order: 0, account: { id: 'acc-me', displayName: 'Moi', avatar: null, profile: null } },
        { accountId: 'acc-writer', groupRole: 'member', permissions: ['ecriture'], role: 'dessinateur', order: 1, account: { id: 'acc-writer', displayName: 'W', avatar: null, profile: null } },
        { accountId: 'acc-co', groupRole: 'coleader', permissions: [], role: 'dessinateur', order: 2, account: { id: 'acc-co', displayName: 'C', avatar: null, profile: null } },
      ];
      const withRoster = () => build(WORKSPACE({ work: { ...WORKSPACE().work, creators: ROSTER } }));

      it('lets a co-leader change it', async () => {
        withRoster();
        const res = await service.updateInfo('acc-co', 'lames-de-brume', { visibility: 'public' });
        expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: { visibility: 'public' } }));
        expect(res.visibility).toBe('public');
      });

      it('refuses a member holding « Écriture » (403) and writes nothing', async () => {
        withRoster();
        await expect(service.updateInfo('acc-writer', 'lames-de-brume', { visibility: 'public' })).rejects.toThrow(ForbiddenException);
        expect(prisma.project.update).not.toHaveBeenCalled();
      });

      it('rejects an unknown value (400)', async () => {
        await expect(service.updateInfo('acc-me', 'lames-de-brume', { visibility: 'secret' as never })).rejects.toThrow(BadRequestException);
      });

      // CS-2 « Demandes de collaboration » (MC-3 Mode B): who may ask to join is a leadership call, like visibility.
      it('opens the project to join requests for a co-leader, never for a member holding « Écriture »', async () => {
        withRoster();
        await expect(service.updateInfo('acc-writer', 'lames-de-brume', { collabOpen: true })).rejects.toThrow(ForbiddenException);
        expect(prisma.project.update).not.toHaveBeenCalled();
        const res = await service.updateInfo('acc-co', 'lames-de-brume', { collabOpen: true });
        expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: { collabOpen: true } }));
        expect(res.collabOpen).toBe(true);
      });
    });
  });
});
