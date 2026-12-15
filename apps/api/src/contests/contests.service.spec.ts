import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ContestsService } from './contests.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { BlocksService } from '../blocks/blocks.service';
import type { AgeGateService } from '../age-gate/age-gate.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { QueueService } from '../queue/queue.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const FUTURE = new Date(Date.now() + 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
const contest = (over: Record<string, unknown> = {}) => ({
  id: 'c1', title: 'Prix', description: null, theme: null, rules: null, prizes: [], endsAt: FUTURE, active: true,
  publicVoting: false, resultsPublishedAt: null, ...over,
});
const entryRow = (over: Record<string, unknown> = {}) => ({
  id: 'e1', rank: null, participantId: 'p1',
  participant: { id: 'p1', displayName: 'Mei', profileSlug: 'mei', avatar: null },
  work: { id: 'w1', slug: 'w', title: 'Œuvre', coverImage: null, likeCount: 3, audienceRating: 'Tous publics' },
  illustration: null, ...over,
});

function build(opts: { contest?: unknown; blocked?: string[]; ageForbidden?: boolean } = {}) {
  const tx = {
    contestEntry: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    contestEntryAudit: { create: jest.fn().mockResolvedValue({}) },
    // The contest row, locked first (serialised with the results publication).
    $queryRaw: jest.fn().mockResolvedValue([{ resultsPublishedAt: null }]),
  };
  const prisma = {
    contest: {
      findFirst: jest.fn().mockResolvedValue('contest' in opts ? opts.contest : contest()),
      findMany: jest.fn().mockResolvedValue([]),
    },
    contestEntry: {
      create: jest.fn().mockResolvedValue({ id: 'e1', contestId: 'c1', createdAt: new Date('2026-12-01T00:00:00Z') }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      groupBy: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    contestEntryAudit: { findFirst: jest.fn().mockResolvedValue(null) },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Mira' }) },
    contestVote: {
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    work: { findFirst: jest.fn().mockResolvedValue({ id: 'w1' }), findMany: jest.fn().mockResolvedValue([]) },
    illustration: { findFirst: jest.fn().mockResolvedValue({ id: 'i1' }), findMany: jest.fn().mockResolvedValue([]) },
    // CS-11: a solo work by default (decides alone)
    workCreator: { findMany: jest.fn().mockResolvedValue([{ workId: 'w1', accountId: 'a', retiredAt: null }]) },
    rightsAgreement: { findMany: jest.fn().mockResolvedValue([]) }, rightsConsent: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
  };
  const blocks = {
    hiddenAuthorIds: jest.fn().mockResolvedValue(new Set(opts.blocked ?? [])),
    isBlockedPair: jest.fn().mockResolvedValue(false),
  };
  const ageGate = {
    assertMayView18Plus: jest.fn().mockImplementation(async () => {
      if (opts.ageForbidden) throw new ForbiddenException('18+');
    }),
  };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const service = new ContestsService(
    prisma as unknown as PrismaService,
    blocks as unknown as BlocksService,
    ageGate as unknown as AgeGateService,
    notifications as unknown as NotificationsService,
    queue as unknown as QueueService,
  );
  return { service, prisma, tx, blocks, ageGate, notifications, queue };
}

describe('ContestsService.enter', () => {
  it('PE-6: « Présenté par » the branded house, Encre & Plume for a platform contest, nobody otherwise', async () => {
    const presented = async (over: Record<string, unknown>) => {
      const b = build({ contest: contest(over) });
      Object.assign(b.prisma, { contestReviewer: { findUnique: jest.fn().mockResolvedValue(null) } });
      return (await b.service.get('c1', undefined)).presentedBy;
    };
    expect(await presented({ organizerId: 'ed1', branding: 'Maison Tsubaki' })).toBe('Maison Tsubaki');
    expect(await presented({ organizerId: null, branding: null })).toBe('Encre & Plume');
    expect(await presented({ organizerId: 'ed1', branding: null })).toBeNull();
  });

  it('rejects a closed contest, server-side', async () => {
    const { service, prisma } = build({ contest: contest({ endsAt: PAST }) });
    await expect(service.enter('a', 'c1', { workId: 'w1' })).rejects.toThrow(BadRequestException);
    expect(prisma.contestEntry.create).not.toHaveBeenCalled();
  });

  it('rejects zero or two submissions', async () => {
    const { service } = build();
    await expect(service.enter('a', 'c1', {})).rejects.toThrow(BadRequestException);
    await expect(service.enter('a', 'c1', { workId: 'w1', illustrationId: 'i1' })).rejects.toThrow(BadRequestException);
  });

  it('404s a work the caller is not an active creator of, or that is not published', async () => {
    const { service, prisma } = build();
    prisma.work.findFirst.mockResolvedValue(null);
    await expect(service.enter('a', 'c1', { workId: 'w1' })).rejects.toThrow(NotFoundException);
    expect(prisma.work.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'w1', ...PUBLIC_CONTENT, creators: { some: { accountId: 'a', retiredAt: null } } }) }),
    );
  });

  it('404s an illustration that is not the caller\'s own published piece', async () => {
    const { service, prisma } = build();
    prisma.illustration.findFirst.mockResolvedValue(null);
    await expect(service.enter('a', 'c1', { illustrationId: 'i1' })).rejects.toThrow(NotFoundException);
    expect(prisma.illustration.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'i1', artistId: 'a', ...PUBLIC_CONTENT } }),
    );
  });

  it('creates the entry for the session account and notifies them', async () => {
    const { service, prisma, notifications } = build();
    const out = await service.enter('a', 'c1', { workId: 'w1' });
    expect(prisma.contestEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: { contestId: 'c1', participantId: 'a', workId: 'w1', illustrationId: null } }));
    expect(out).toEqual({ id: 'e1', contestId: 'c1', createdAt: '2026-12-01T00:00:00.000Z' });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'a', type: 'contest', refId: 'c1' }));
  });

  it('CS-11: one co-author cannot enter a shared work alone: the group must have granted « Participation aux concours »', async () => {
    const { service, prisma } = build();
    prisma.workCreator.findMany.mockResolvedValue([{ workId: 'w1', accountId: 'a', retiredAt: null }, { workId: 'w1', accountId: 'b', retiredAt: null }]);
    await expect(service.enter('a', 'c1', { workId: 'w1' })).rejects.toThrow(ConflictException);
    prisma.rightsAgreement.findMany.mockResolvedValue([{ id: 'ag', workId: 'w1', version: 1, clauses: { publication: true, promotion: true, concours: false, espace_editeurs: true }, consents: [{ accountId: 'a' }, { accountId: 'b' }] }]);
    await expect(service.enter('a', 'c1', { workId: 'w1' })).rejects.toThrow(ConflictException);
    expect(prisma.contestEntry.create).not.toHaveBeenCalled();
    prisma.rightsAgreement.findMany.mockResolvedValue([{ id: 'ag', workId: 'w1', version: 1, clauses: { publication: true, promotion: true, concours: true, espace_editeurs: true }, consents: [{ accountId: 'a' }, { accountId: 'b' }] }]);
    await expect(service.enter('a', 'c1', { workId: 'w1' })).resolves.toBeDefined();
  });

  it('a submission withdrawn from this contest cannot be entered in it again (ruling: no « reroll »)', async () => {
    const { service, prisma } = build();
    prisma.contestEntryAudit.findFirst.mockResolvedValue({ id: 'au1' });
    await expect(service.enter('a', 'c1', { workId: 'w1' })).rejects.toThrow('Cette participation a été retirée de ce concours : elle ne peut pas y être présentée de nouveau.');
    expect(prisma.contestEntryAudit.findFirst.mock.calls[0][0].where).toEqual({ contestId: 'c1', action: 'withdraw', detail: { path: ['workId'], equals: 'w1' } });
    expect(prisma.contestEntry.create).not.toHaveBeenCalled();
  });

  it('answers 409 to a second entry (P2002)', async () => {
    const { service, prisma } = build();
    prisma.contestEntry.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(service.enter('a', 'c1', { workId: 'w1' })).rejects.toThrow(ConflictException);
  });
});

describe('ContestsService.entries visibility', () => {
  it('only reads accepted, published entries and drops blocked participants', async () => {
    const { service, prisma } = build({ blocked: ['bad'] });
    await service.entries('c1', 'viewer', false);
    const where = prisma.contestEntry.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ contestId: 'c1', accepted: true, participantId: { notIn: ['bad'] } });
    expect(where.participant).toBeUndefined(); // an erased participant's entry stays (owner 2026-12-15)
    expect(JSON.stringify(where)).toContain('publishedAt');
  });

  it("F-14 (owner 2026-12-15): an erased participant's entry stays listed, its person « Utilisateur supprimé », no profile link", async () => {
    const { service, prisma } = build();
    prisma.contestEntry.findMany.mockResolvedValue([entryRow({ participant: { id: 'p1', displayName: 'Mei', profileSlug: 'deleted-p1', avatar: '/a.png', deletedAt: new Date() } })]);
    const out = await service.entries('c1', undefined, false);
    expect(out.items[0]!.participant).toEqual({ id: 'p1', name: 'Utilisateur supprimé', slug: null, avatar: null });
  });

  it("the co-author of an erased participant's entry acts for it after the results too (its feedback), but no longer withdraws it", async () => {
    const { service, prisma } = build({ contest: contest({ resultsPublishedAt: PAST }) });
    prisma.contestEntry.findMany.mockResolvedValue([entryRow({ id: 'e1', participant: { id: 'p1', displayName: 'Utilisateur supprimé', profileSlug: 'deleted-p1', avatar: null, deletedAt: new Date() }, workId: 'w1' })]);
    prisma.workCreator.findMany.mockResolvedValue([{ workId: 'w1' }]);
    const [item] = (await service.entries('c1', 'co1', false)).items;
    expect(item).toMatchObject({ isOwn: true, canWithdraw: false });
  });

  it("a remaining co-author may withdraw the entry of an erased participant (owner 2026-12-15); a live one's stays theirs", async () => {
    const { service, prisma } = build();
    const gone = { id: 'p1', displayName: 'Utilisateur supprimé', profileSlug: 'deleted-p1', avatar: null, deletedAt: new Date() };
    prisma.contestEntry.findMany.mockResolvedValue([
      entryRow({ id: 'e1', participant: gone, workId: 'w1' }),
      entryRow({ id: 'e2', participantId: 'p2', participant: { id: 'p2', displayName: 'Léa', profileSlug: 'lea', avatar: null, deletedAt: null }, workId: 'w1' }),
    ]);
    prisma.workCreator.findMany.mockResolvedValue([{ workId: 'w1' }]);
    const out = await service.entries('c1', 'co1', false);
    expect(prisma.workCreator.findMany.mock.calls.at(-1)[0].where).toEqual({ accountId: 'co1', retiredAt: null, workId: { in: ['w1'] } });
    expect(out.items.map((i) => [i.id, i.isOwn, i.canWithdraw])).toEqual([['e1', true, true], ['e2', false, false]]);
  });

  it('hides 18+ entries from a minor but keeps the rest', async () => {
    const { service, prisma } = build({ ageForbidden: true });
    prisma.contestEntry.findMany.mockResolvedValue([
      entryRow({ id: 'e1' }),
      entryRow({ id: 'e2', work: { ...entryRow().work, audienceRating: '18+' } }),
    ]);
    const out = await service.entries('c1', 'kid', false);
    expect(out.items.map((i) => i.id)).toEqual(['e1']);
  });

  it('does not run the age check when nothing on the page is 18+', async () => {
    const { service, prisma, ageGate } = build();
    prisma.contestEntry.findMany.mockResolvedValue([entryRow()]);
    await service.entries('c1', undefined, false);
    expect(ageGate.assertMayView18Plus).not.toHaveBeenCalled();
  });

  it('ignores votes of soft-deleted accounts in the tally', async () => {
    const { service, prisma } = build({ contest: contest({ publicVoting: true }) });
    prisma.contestEntry.findMany.mockResolvedValue([entryRow()]);
    await service.entries('c1', undefined, false);
    expect(prisma.contestVote.groupBy.mock.calls[0][0].where).toMatchObject({ voter: { deletedAt: null } });
  });

  it('serves vote tallies only with public voting, and ranks only after results', async () => {
    const off = build();
    off.prisma.contestEntry.findMany.mockResolvedValue([entryRow({ rank: 1 })]);
    const a = await off.service.entries('c1', undefined, false);
    expect(a.items[0]).toMatchObject({ votes: null, rank: null });

    const on = build({ contest: contest({ publicVoting: true, resultsPublishedAt: PAST }) });
    on.prisma.contestEntry.findMany.mockResolvedValue([entryRow({ rank: 1 })]);
    on.prisma.contestVote.groupBy.mockResolvedValue([{ entryId: 'e1', _count: { _all: 4 } }]);
    const b = await on.service.entries('c1', undefined, false);
    expect(b.items[0]).toMatchObject({ votes: 4, rank: 1 });
  });
});

describe('ContestsService.vote', () => {
  const entry = (over = {}) => ({ id: 'e1', participantId: 'p1', work: { audienceRating: 'Tous publics' }, illustration: null, ...over });

  it('refuses when public voting is off, the contest is closed or results are out', async () => {
    for (const c of [contest(), contest({ publicVoting: true, endsAt: PAST }), contest({ publicVoting: true, resultsPublishedAt: PAST })]) {
      const { service, prisma } = build({ contest: c });
      prisma.contestEntry.findFirst.mockResolvedValue(entry());
      await expect(service.vote('v', 'c1', 'e1')).rejects.toThrow(BadRequestException);
    }
  });

  it('refuses a vote on an entry the voter acts for: their own, or a kept entry of their work (actsFor)', async () => {
    const { service, prisma } = build({ contest: contest({ publicVoting: true }) });
    prisma.contestEntry.findFirst.mockResolvedValue(entry({ participantId: 'x1' }));
    prisma.contestEntry.count.mockResolvedValue(1);
    await expect(service.vote('v', 'c1', 'e1')).rejects.toThrow(ForbiddenException);
    expect(prisma.contestEntry.count.mock.calls[0][0].where).toEqual({ id: 'e1', OR: [
      { participantId: 'v' },
      { participant: { deletedAt: { not: null } }, work: { creators: { some: { accountId: 'v', retiredAt: null } } } },
    ] });
    expect(prisma.contestVote.create).not.toHaveBeenCalled();
  });

  it('a vote on an entry withdrawn meanwhile (P2003) is the same 404', async () => {
    const { service, prisma } = build({ contest: contest({ publicVoting: true }) });
    prisma.contestEntry.findFirst.mockResolvedValue(entry());
    prisma.contestVote.create.mockRejectedValue(Object.assign(new Error('fk'), { code: 'P2003' }));
    await expect(service.vote('v', 'c1', 'e1')).rejects.toThrow(NotFoundException);
  });

  it('404s an unknown entry and a blocked pair', async () => {
    const a = build({ contest: contest({ publicVoting: true }) });
    await expect(a.service.vote('v', 'c1', 'e1')).rejects.toThrow(NotFoundException);
    const b = build({ contest: contest({ publicVoting: true }) });
    b.prisma.contestEntry.findFirst.mockResolvedValue(entry());
    b.blocks.isBlockedPair.mockResolvedValue(true);
    await expect(b.service.vote('v', 'c1', 'e1')).rejects.toThrow(NotFoundException);
  });

  it('refuses a vote on an 18+ entry for a minor', async () => {
    const { service, prisma } = build({ contest: contest({ publicVoting: true }), ageForbidden: true });
    prisma.contestEntry.findFirst.mockResolvedValue(entry({ work: { audienceRating: '18+' } }));
    await expect(service.vote('v', 'c1', 'e1')).rejects.toThrow(ForbiddenException);
    expect(prisma.contestVote.create).not.toHaveBeenCalled();
  });

  it('unvote follows the same gate: closed, voting off or results out all refuse', async () => {
    for (const c of [contest(), contest({ publicVoting: true, endsAt: PAST }), contest({ publicVoting: true, resultsPublishedAt: PAST })]) {
      const { service, prisma } = build({ contest: c });
      await expect(service.unvote('v', 'c1', 'e1')).rejects.toThrow(BadRequestException);
      expect(prisma.contestVote.deleteMany).not.toHaveBeenCalled();
    }
  });

  it('is idempotent on a repeated vote (P2002) and on unvote', async () => {
    const { service, prisma } = build({ contest: contest({ publicVoting: true }) });
    prisma.contestEntry.findFirst.mockResolvedValue(entry());
    prisma.contestVote.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(service.vote('v', 'c1', 'e1')).resolves.toBeUndefined();
    await expect(service.unvote('v', 'c1', 'e1')).resolves.toBeUndefined();
    expect(prisma.contestVote.deleteMany).toHaveBeenCalledWith({ where: { entryId: 'e1', voterId: 'v', entry: { contestId: 'c1' } } });
  });
});

describe('ContestsService.feedback', () => {
  it('is owner-scoped (or, once the participant is erased, its work live co-authors) and returns only applicant-visible comments', async () => {
    const { service, prisma } = build();
    prisma.contestEntry.findFirst.mockResolvedValue({
      rank: 2, scores: { Dessin: 8 },
      comments: [{ id: 'm1', body: 'Beau trait', createdAt: new Date('2026-12-02T00:00:00Z') }],
    });
    const out = await service.feedback('a', 'c1', 'e1');
    expect(prisma.contestEntry.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'e1', contestId: 'c1', OR: [
        { participantId: 'a' },
        { participant: { deletedAt: { not: null } }, work: { creators: { some: { accountId: 'a', retiredAt: null } } } },
      ] } }),
    );
    expect(JSON.stringify(prisma.contestEntry.findFirst.mock.calls[0][0].select.comments)).toContain('visibleToApplicant');
    expect(out.comments).toHaveLength(1);
    expect(out).toMatchObject({ resultsPublished: false, rank: null, scores: null });
  });

  it('shows rank and scores once results are published', async () => {
    const { service, prisma } = build({ contest: contest({ resultsPublishedAt: PAST }) });
    prisma.contestEntry.findFirst.mockResolvedValue({ rank: 2, scores: { Dessin: 8 }, comments: [] });
    expect(await service.feedback('a', 'c1', 'e1')).toMatchObject({ resultsPublished: true, rank: 2, scores: { Dessin: 8 } });
  });

  it('404s someone else\'s entry', async () => {
    const { service } = build();
    await expect(service.feedback('a', 'c1', 'e1')).rejects.toThrow(NotFoundException);
  });
});

describe('ContestsService.list / get', () => {
  it('filters active vs closed on the same open predicate and reports status', async () => {
    const { service, prisma } = build();
    prisma.contest.findMany.mockResolvedValue([{ ...contest(), id: 'c1' }, { ...contest({ endsAt: PAST }), id: 'c2' }]);
    prisma.contestEntry.groupBy.mockResolvedValue([{ contestId: 'c1', _count: { _all: 812 } }]);
    const out = await service.list({ status: 'active' });
    expect(prisma.contest.findMany.mock.calls[0][0].where).toMatchObject({ active: true });
    expect(out.items.map((i) => [i.id, i.status, i.entryCount])).toEqual([['c1', 'active', 812], ['c2', 'closed', 0]]);
  });

  it('rejects an unknown status', async () => {
    await expect(build().service.list({ status: 'nope' })).rejects.toThrow(BadRequestException);
  });

  it('404s an unknown contest, and only ever reads published ones (drafts are 404)', async () => {
    await expect(build({ contest: null }).service.get('c1', undefined)).rejects.toThrow(NotFoundException);
    const { service, prisma } = build();
    await service.get('c1', undefined);
    expect(prisma.contest.findFirst).toHaveBeenCalledWith({ where: { id: 'c1', publishedAt: { not: null } } });
    await service.list({});
    expect(prisma.contest.findMany.mock.calls[0][0].where).toMatchObject({ publishedAt: { not: null } });
  });

  it('lists closed contests newest-ended first', async () => {
    const { service, prisma } = build();
    await service.list({ status: 'closed' });
    expect(prisma.contest.findMany.mock.calls[0][0].orderBy[0]).toEqual({ endsAt: { sort: 'desc', nulls: 'last' } });
  });

  it('does not count 18+ entries for a minor, but counts everything for a visitor', async () => {
    const minor = build({ ageForbidden: true });
    minor.prisma.contest.findMany.mockResolvedValue([contest()]);
    await minor.service.list({ viewerId: 'kid' });
    expect(JSON.stringify(minor.prisma.contestEntry.groupBy.mock.calls[0][0].where)).toContain('18+');
    const visitor = build({ ageForbidden: true });
    visitor.prisma.contest.findMany.mockResolvedValue([contest()]);
    await visitor.service.list({});
    expect(JSON.stringify(visitor.prisma.contestEntry.groupBy.mock.calls[0][0].where)).not.toContain('18+');
  });
});

describe('ContestsService.submissionOptions (AD-9 staff view of a creator)', () => {
  const rows = (b: ReturnType<typeof build>) => {
    b.prisma.work.findMany.mockResolvedValue([
      { id: 'w1', title: 'Tout public', coverImage: null, audienceRating: 'Tout public' },
      { id: 'w2', title: 'Adulte', coverImage: null, audienceRating: '18+' },
    ]);
  };
  it('drops 18+ items when the viewer fails the DR-10 gate, keeps them otherwise', async () => {
    const forbidden = build({ ageForbidden: true });
    rows(forbidden);
    const r = await forbidden.service.submissionOptions('cr1', { accountId: 'staff1', identityDegraded: false });
    expect(r.works.map((w) => w.id)).toEqual(['w1']);
    expect(forbidden.ageGate.assertMayView18Plus).toHaveBeenCalledWith('staff1', false);
    const ok = build();
    rows(ok);
    expect((await ok.service.submissionOptions('cr1', { accountId: 'staff1', identityDegraded: false })).works).toHaveLength(2);
  });
  it('the creator picking their own items is not gated', async () => {
    const b = build({ ageForbidden: true });
    rows(b);
    expect((await b.service.submissionOptions('cr1')).works).toHaveLength(2);
    expect(b.ageGate.assertMayView18Plus).not.toHaveBeenCalled();
  });
  it('CS-11: a caller may narrow the works (the editor space leaves out the opted-out ones); the creator\'s own pick is not narrowed', async () => {
    const b = build();
    rows(b);
    await b.service.submissionOptions('cr1', { accountId: 'ed1', identityDegraded: false }, { NOT: { rightsOptOuts: { has: 'espace_editeurs' } } });
    expect(b.prisma.work.findMany.mock.calls[0][0].where).toMatchObject({ NOT: { rightsOptOuts: { has: 'espace_editeurs' } }, creators: { some: { accountId: 'cr1', retiredAt: null } } });
    await b.service.submissionOptions('cr1');
    expect(b.prisma.work.findMany.mock.calls[1][0].where).not.toHaveProperty('NOT');
  });
});

describe('ContestsService.withdraw (AD-9, owner 2026-12-15)', () => {
  const mine = { id: 'e1', workId: 'w1', illustrationId: null, participantId: 'p1', participant: { deletedAt: null }, work: { title: 'Les Marées', creators: [{ accountId: 'p1' }] }, illustration: null };

  it('a creator withdraws an entry staff added in their name like their own: gone with its votes, audited, the organizer told', async () => {
    const { service, prisma, tx, notifications } = build({ contest: contest({ organizerId: 'org1' }) });
    prisma.contestEntry.findFirst.mockResolvedValue(mine);
    await service.withdraw('p1', 'c1', 'e1');
    // A disqualified entry is never withdrawn (deleted, then entered again): accepted ones only.
    expect(prisma.contestEntry.findFirst.mock.calls[0][0].where).toEqual({ id: 'e1', contestId: 'c1', accepted: true, OR: [
      { participantId: 'p1' },
      // F-14 (owner 2026-12-15): the entry of an erased participant, for a remaining live co-author of its work.
      { participant: { deletedAt: { not: null } }, work: { creators: { some: { accountId: 'p1', retiredAt: null } } } },
    ] });
    // Under the contest row lock the results publication also takes: the two never interleave.
    expect(String(tx.$queryRaw.mock.calls[0][0].join(''))).toContain('FROM "Contest"');
    expect(tx.contestEntry.deleteMany).toHaveBeenCalledWith({ where: { id: 'e1', contestId: 'c1', accepted: true } });
    // The audit row names the submission: it marks it as withdrawn from this contest (no reroll).
    expect(tx.contestEntryAudit.create).toHaveBeenCalledWith({ data: { contestId: 'c1', entryId: 'e1', actorId: 'p1', action: 'withdraw', detail: { workId: 'w1', illustrationId: null } } });
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: 'org1', type: 'contest', refId: 'c1', message: 'Une participation a été retirée du concours « Prix » : « Les Marées ».',
    });
  });

  it("someone else's entry and an unknown one answer the same 404, nothing deleted", async () => {
    const { service, tx } = build();
    await expect(service.withdraw('p1', 'c1', 'e9')).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.contestEntry.deleteMany).not.toHaveBeenCalled();
  });

  it('refused once the results are published (409), a publication committed while it waited for the lock included', async () => {
    const out = build({ contest: contest({ resultsPublishedAt: PAST }) });
    out.prisma.contestEntry.findFirst.mockResolvedValue(mine);
    await expect(out.service.withdraw('p1', 'c1', 'e1')).rejects.toBeInstanceOf(ConflictException);
    expect(out.tx.contestEntry.deleteMany).not.toHaveBeenCalled();

    const race = build();
    race.prisma.contestEntry.findFirst.mockResolvedValue(mine);
    race.tx.$queryRaw.mockResolvedValue([{ resultsPublishedAt: new Date() }]);
    await expect(race.service.withdraw('p1', 'c1', 'e1')).rejects.toBeInstanceOf(ConflictException);
    expect(race.tx.contestEntry.deleteMany).not.toHaveBeenCalled();
    expect(race.notifications.create).not.toHaveBeenCalled();
  });

  it('two withdrawals at once: the second finds the entry gone, a 404 (not « résultats publiés »)', async () => {
    const { service, prisma, tx, notifications } = build({ contest: contest({ organizerId: 'org1' }) });
    prisma.contestEntry.findFirst.mockResolvedValue(mine);
    tx.contestEntry.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.withdraw('p1', 'c1', 'e1')).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.contestEntryAudit.create).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it("a kept entry withdrawn by one co-author: the others are told, one key each, never the actor (owner 2026-12-15)", async () => {
    const { service, prisma, queue } = build();
    prisma.contestEntry.findFirst.mockResolvedValue({ ...mine, participantId: 'x1', participant: { deletedAt: new Date() }, work: { title: 'Les Marées', creators: [{ accountId: 'co1' }, { accountId: 'co2' }] } });
    await service.withdraw('co1', 'c1', 'e1');
    expect(queue.enqueue.mock.calls).toEqual([[
      'notifications-fanout', 'contest',
      { recipientId: 'co2', type: 'contest', refId: 'c1', sourceUserId: 'co1', message: 'Mira a retiré « Les Marées » du concours « Prix ».' },
      { idempotencyKey: 'contest-withdraw-e1-co2' },
    ]]);
    // Their own entry: nobody else to tell.
    const own = build();
    own.prisma.contestEntry.findFirst.mockResolvedValue(mine);
    await own.service.withdraw('p1', 'c1', 'e1');
    expect(own.queue.enqueue).not.toHaveBeenCalled();
  });

  it('a closed contest still judging may be left; a platform contest has nobody to tell; a failed notice never undoes it', async () => {
    const { service, prisma, tx, notifications } = build({ contest: contest({ endsAt: PAST, organizerId: null }) });
    prisma.contestEntry.findFirst.mockResolvedValue(mine);
    await service.withdraw('p1', 'c1', 'e1');
    expect(tx.contestEntry.deleteMany).toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();

    const told = build({ contest: contest({ organizerId: 'org1' }) });
    told.prisma.contestEntry.findFirst.mockResolvedValue(mine);
    told.notifications.create.mockRejectedValue(new Error('down'));
    await expect(told.service.withdraw('p1', 'c1', 'e1')).resolves.toBeUndefined();
  });

  it('the entries list offers the withdrawal on the viewer own entry, until the results are out', async () => {
    const open = build();
    open.prisma.contestEntry.findMany.mockResolvedValue([entryRow({ id: 'e1' }), entryRow({ id: 'e2', participantId: 'p2', participant: { id: 'p2', displayName: 'Léa', profileSlug: 'lea', avatar: null } })]);
    const a = await open.service.entries('c1', 'p1', false);
    expect(a.items.map((i) => [i.id, i.canWithdraw])).toEqual([['e1', true], ['e2', false]]);
    const done = build({ contest: contest({ resultsPublishedAt: PAST }) });
    done.prisma.contestEntry.findMany.mockResolvedValue([entryRow({ id: 'e1' })]);
    expect((await done.service.entries('c1', 'p1', false)).items[0]!.canWithdraw).toBe(false);
  });
});
