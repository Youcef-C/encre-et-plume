import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { ContestBrief } from '@encre-et-plume/shared';
import { ContestOrganizerService } from './contest-organizer.service';

const DAY = 86_400_000;
const future = (d: number) => new Date(Date.now() + d * DAY).toISOString();
const brief = (over: Partial<ContestBrief> = {}): ContestBrief => ({
  title: 'Prix du jeune mangaka', theme: 'Premiers pas', description: null, rules: null,
  contentTypes: ['manga'], lengthTypes: ['oneshot'], genres: [], level: 'ouvert', participation: 'solo', maxTeamSize: null,
  startAt: null, deadline: future(30), resultsAt: null, winnerCount: 1,
  prizes: ['1re place : une rencontre éditoriale'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false, ...over,
});
const actor = { accountId: 'ed1', organizerId: 'ed1' as string | null };

function setup() {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    contest: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    contestEntry: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]) },
    contestEntryScore: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
    contestVote: { groupBy: jest.fn().mockResolvedValue([]) },
    contestEntryComment: { create: jest.fn().mockResolvedValue({ id: 'cm1' }) },
    contestEntryAudit: { create: jest.fn() },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  const queue = { enqueue: jest.fn() };
  const blocks = { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set()) };
  const ageGate = { assertMayView18Plus: jest.fn() };
  return { prisma, queue, svc: new ContestOrganizerService(prisma as never, queue as never, blocks as never, ageGate as never) };
}
const row = (over: Record<string, unknown> = {}) => ({
  id: 'c1', organizerId: 'ed1', title: 'T', theme: 'th', description: null, rules: null, contentTypes: ['manga'], lengthTypes: ['oneshot'], genres: [], level: 'ouvert',
  participation: 'solo', maxTeamSize: null, startAt: null, endsAt: new Date(Date.now() + 30 * DAY), resultsAt: null, winnerCount: 1,
  prizes: ['1re place : x'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false, publicWeight: 0, active: true, publishedAt: null,
  resultsPublishedAt: null, ...over,
});

describe('ContestOrganizerService', () => {
  it('creates a draft owned by the caller', async () => {
    const { svc, prisma } = setup();
    prisma.contest.create.mockResolvedValue(row());
    prisma.contest.update.mockResolvedValue(row());
    await svc.create(actor, brief());
    expect(prisma.contest.create.mock.calls[0][0].data).toMatchObject({ organizerId: 'ed1', publishedAt: null, endsAt: expect.any(Date), lengthTypes: ['oneshot'] });
    expect(prisma.$transaction).toHaveBeenCalled(); // create + href in one transaction
    expect(prisma.contest.update.mock.calls[0][0].data).toEqual({ href: '/concours/c1' });
  });

  it.each([
    ['a past deadline', { deadline: new Date(Date.now() - DAY).toISOString() }],
    ['no prize', { prizes: [] }],
    ['no content type', { contentTypes: [] }],
    ['a team size on a solo contest', { maxTeamSize: 3 }],
    ['an unknown genre', { genres: ['pas-un-genre'] }],
    ['results before the deadline', { resultsAt: future(5) }],
  ])('rejects %s', async (_n, over) => {
    const { svc } = setup();
    await expect(svc.create(actor, brief(over as Partial<ContestBrief>))).rejects.toBeInstanceOf(BadRequestException);
  });

  it("answers 404 for another editor's contest, on every action", async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(null); // the where carries organizerId
    await expect(svc.update(actor, 'c1', brief())).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.publish(actor, 'c1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'c1', organizerId: 'ed1' } }));
  });

  it('publishes a draft by setting publishedAt', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row());
    prisma.contest.update.mockResolvedValue(row({ publishedAt: new Date() }));
    await svc.publish(actor, 'c1');
    expect(prisma.contest.update.mock.calls[0][0].data.publishedAt).toBeInstanceOf(Date);
  });

  it('after publication only the description, rules and a later deadline change', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contest.update.mockResolvedValue(row());
    await expect(svc.update(actor, 'c1', brief({ prizes: ['1re place : autre'] }))).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.update(actor, 'c1', brief({ title: 'T', theme: 'th', prizes: ['1re place : x'], deadline: future(10) }))).rejects.toBeInstanceOf(ConflictException);
    await svc.update(actor, 'c1', brief({ title: 'T', theme: 'th', prizes: ['1re place : x'], deadline: future(40), description: 'Nouveau' }));
    expect(prisma.contest.update).toHaveBeenCalled();
  });

  it('a decision is audited with who and notifies the entrant', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'p1' });
    await svc.decide(actor, 'c1', 'e1', { accepted: false });
    expect(prisma.contestEntry.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accepted: false }) }));
    expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'ed1', entryId: 'e1', action: 'reject' });
    expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'p1' }), expect.anything());
  });

  it('rejects a score outside the scale or the rubric', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'p1' });
    await expect(svc.decide(actor, 'c1', 'e1', { scores: { Narration: 11 } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.decide(actor, 'c1', 'e1', { scores: { Autre: 5 } })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('notifies only for comments the applicant may read', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'p1' });
    await svc.comment(actor, 'c1', 'e1', { body: 'Note interne', visibleToApplicant: false });
    expect(queue.enqueue).not.toHaveBeenCalled();
    await svc.comment(actor, 'c1', 'e1', { body: 'Bravo', visibleToApplicant: true });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('results need a closed contest and a visible ranked entry, commit first, then queue ONE fan-out job, and are final', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() })); // still open
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(BadRequestException);
    const closed = row({ publishedAt: new Date(), endsAt: new Date(Date.now() - DAY) });
    prisma.contest.findFirst.mockResolvedValue(closed);
    prisma.contestEntry.count.mockResolvedValue(0); // nobody ranked
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(BadRequestException);
    prisma.contestEntry.count.mockResolvedValue(2);
    const order: string[] = [];
    prisma.contest.update.mockImplementation(async () => void order.push('commit'));
    queue.enqueue.mockImplementation(async () => void order.push('enqueue'));
    await svc.publishResults(actor, 'c1');
    expect(order).toEqual(['commit', 'enqueue']); // never before the commit: a slow commit cannot make the worker see unpublished results
    expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest-results', { contestId: 'c1' }, expect.objectContaining({ idempotencyKey: 'contest-results-c1' }));
    expect(prisma.contestEntry.count.mock.calls.at(-1)[0].where).toMatchObject({ accepted: true, participant: { deletedAt: null }, OR: expect.any(Array) });
    prisma.contest.findFirst.mockResolvedValue({ ...closed, resultsPublishedAt: new Date() });
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }] })).rejects.toBeInstanceOf(ConflictException);
  });

  it('crash path: results are committed even when the enqueue is lost (the sweep recovers it, resultsAnnouncedAt stays null)', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date(), endsAt: new Date(Date.now() - DAY) }));
    prisma.contestEntry.count.mockResolvedValue(1);
    queue.enqueue.mockRejectedValue(new Error('redis down'));
    const warn = jest.spyOn((svc as never)['logger'] as { warn: () => void }, 'warn').mockImplementation(() => undefined);
    await expect(svc.publishResults(actor, 'c1')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('c1'));
    expect(prisma.contest.update.mock.calls.at(-1)[0].data.resultsPublishedAt).toBeInstanceOf(Date);
    expect(prisma.contest.update.mock.calls.at(-1)[0].data).not.toHaveProperty('resultsAnnouncedAt');
  });

  describe('setRanking', () => {
    const open = () => {
      const t = setup();
      t.prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
      return t;
    };

    it('only touches the entries it is given (a filtered or paged client cannot wipe the rest)', async () => {
      const { svc, prisma } = open();
      prisma.contestEntry.count.mockResolvedValue(1);
      prisma.contestEntry.findMany.mockResolvedValue([{ rank: 2 }]); // an illustration ranked 2nd, not in this request
      await svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }] });
      expect(prisma.contestEntry.updateMany).not.toHaveBeenCalled();
      expect(prisma.contestEntry.update.mock.calls.map((c: any) => c[0].where.id)).toEqual(['e1', 'e1']);
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ action: 'ranking', actorId: 'ed1' });
    });

    it('clears a rank with null', async () => {
      const { svc, prisma } = open();
      prisma.contestEntry.count.mockResolvedValue(1);
      await svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: null }] });
      expect(prisma.contestEntry.update).toHaveBeenCalledTimes(1);
      expect(prisma.contestEntry.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { rank: null } });
    });

    it('refuses a rank already held by an entry outside the request, or duplicated inside it', async () => {
      const { svc, prisma } = open();
      prisma.contestEntry.count.mockResolvedValue(1);
      prisma.contestEntry.findMany.mockResolvedValue([{ rank: 1 }]);
      await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }] })).rejects.toBeInstanceOf(BadRequestException);
      prisma.contestEntry.count.mockResolvedValue(2);
      prisma.contestEntry.findMany.mockResolvedValue([]);
      await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }, { entryId: 'e2', rank: 1 }] })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('maps a concurrent save losing on the unique index to a French 409', async () => {
      const { svc, prisma } = open();
      prisma.contestEntry.count.mockResolvedValue(1);
      prisma.contestEntry.findMany.mockResolvedValue([]); // the pre-check passed: another save won in between
      prisma.$transaction.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
      await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }] })).rejects.toBeInstanceOf(ConflictException);
    });

    it('counts only visible, accepted entries of this contest', async () => {
      const { svc, prisma } = open();
      prisma.contestEntry.count.mockResolvedValue(0); // hidden / unknown entry
      await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e9', rank: 1 }] })).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.contestEntry.count.mock.calls[0][0].where).toMatchObject({ contestId: 'c1', accepted: true, participant: { deletedAt: null }, OR: expect.any(Array) });
    });
  });

  it('decide and comment 404 on a hidden entry (same gate as the list)', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue(null);
    await expect(svc.decide(actor, 'c1', 'e1', { accepted: true })).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.comment(actor, 'c1', 'e1', { body: 'x', visibleToApplicant: false })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contestEntry.findFirst.mock.calls[0][0].where).toMatchObject({ participant: { deletedAt: null }, OR: expect.any(Array) });
  });

  it('a decision notification key does not change when toggled (no spam)', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'p1' });
    await svc.decide(actor, 'c1', 'e1', { accepted: false });
    await svc.decide(actor, 'c1', 'e1', { accepted: false });
    const keys = queue.enqueue.mock.calls.map((c: any) => c[3].idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it('filters entries by the declared content type and pages with a cursor', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    const mk = (n: number) => ({ id: `e${n}`, accepted: true, rank: null, scores: null, juryScores: [], createdAt: new Date(), participant: { id: 'p', displayName: 'P', profileSlug: 'p', deletedAt: null }, work: { id: 'w', slug: 'w', title: 'W', audienceRating: 'Tout public' }, illustration: null, comments: [] });
    prisma.contestEntry.findMany.mockResolvedValue(Array.from({ length: 21 }, (_, i) => mk(i)));
    const r = await svc.entries(actor, 'c1', { type: 'roman' });
    expect(prisma.contestEntry.findMany.mock.calls[0][0].where.AND[0]).toEqual({ work: { format: 'Roman' } });
    expect(r.items).toHaveLength(20);
    expect(r.nextCursor).toBe('e19');
  });

  describe('AD-9 judging', () => {
    const reviewer = { accountId: 'rv1', organizerId: 'ed1' as string | null };
    const live = (over = {}) => row({ publishedAt: new Date(), ...over });

    it("scores are THIS reviewer's rows and the entry keeps the jury mean", async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'p1' });
      prisma.contestEntryScore.findMany.mockResolvedValue([{ criterion: 'Narration', value: 8 }, { criterion: 'Narration', value: 5 }]);
      await svc.score(reviewer, 'c1', 'e1', { Narration: 8 });
      expect(prisma.contestEntryScore.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { entryId_reviewerId_criterion: { entryId: 'e1', reviewerId: 'rv1', criterion: 'Narration' } } }));
      expect(prisma.contestEntry.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { scores: { Narration: 6.5 } } });
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'rv1', action: 'score' });
    });

    it('rejects a non-integer score', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'p1' });
      await expect(svc.score(reviewer, 'c1', 'e1', { Narration: 7.5 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('disqualifying someone else\'s contest entry needs a reason, recorded in the audit', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'p1' });
      await expect(svc.decide(reviewer, 'c1', 'e1', { accepted: false })).rejects.toBeInstanceOf(BadRequestException);
      await svc.decide(reviewer, 'c1', 'e1', { accepted: false, reason: 'Hors sujet' });
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ action: 'reject', detail: { reason: 'Hors sujet' } });
    });

    it('close freezes entries now, audits, and tells the owning editor when staff closed it', async () => {
      const { svc, prisma, queue } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      await svc.close({ accountId: 'staff1', organizerId: 'ed1' }, 'c1');
      expect(prisma.contest.update.mock.calls[0][0].data.endsAt).toBeInstanceOf(Date);
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'staff1', action: 'close' });
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'ed1' }), expect.anything());
    });

    it('close refuses an already closed contest', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ endsAt: new Date(Date.now() - DAY) }));
      await expect(svc.close(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('leaderboard blends the jury mean and the public vote by the contest weighting, stable on ties', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ publicVoting: true, publicWeight: 50 }));
      const mk = (id: string) => ({ id, rank: null, participant: { id: `p${id}`, displayName: `P${id}` }, work: { title: `W${id}` }, illustration: null });
      prisma.contestEntry.findMany.mockResolvedValue([mk('a'), mk('b'), mk('c')]);
      prisma.contestEntryScore.groupBy.mockResolvedValue([{ entryId: 'a', criterion: 'Narration', _avg: { value: 10 } }, { entryId: 'b', criterion: 'Narration', _avg: { value: 4 } }]);
      prisma.contestVote.groupBy.mockResolvedValue([{ entryId: 'b', _count: { _all: 10 } }, { entryId: 'a', _count: { _all: 5 } }]);
      const r = await svc.leaderboard(actor, 'c1');
      // a: jury 100, public 50 -> 75; b: jury 40, public 100 -> 70; c: 0
      expect(r.items.map((i) => [i.entryId, i.score])).toEqual([['a', 75], ['b', 70], ['c', 0]]);
      expect(r.items[0]).toMatchObject({ juryScore: 100, publicVotes: 5 });
    });

    it('leaderboard ignores the public vote when it is off', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ publicVoting: false, publicWeight: 80 }));
      prisma.contestEntry.findMany.mockResolvedValue([{ id: 'a', rank: null, participant: { id: 'p', displayName: 'P' }, work: { title: 'W' }, illustration: null }]);
      prisma.contestEntryScore.groupBy.mockResolvedValue([{ entryId: 'a', criterion: 'Narration', _avg: { value: 5 } }]);
      prisma.contestVote.groupBy.mockResolvedValue([{ entryId: 'a', _count: { _all: 9 } }]);
      expect((await svc.leaderboard(actor, 'c1')).items[0].score).toBe(50);
    });

    it('a staff brief with a weight outside 0-100 is refused', async () => {
      const { svc } = setup();
      await expect(svc.create(actor, brief({ publicVoting: true, publicWeight: 120 }))).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
