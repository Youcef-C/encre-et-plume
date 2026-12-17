import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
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
const liveEntry = { id: 'e1', participantId: 'p1', participant: { deletedAt: null }, work: null };

function setup() {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    contest: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    contestEntry: { create: jest.fn().mockResolvedValue({ id: 'new1' }), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]) },
    contestEntryScore: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
    contestVote: { groupBy: jest.fn().mockResolvedValue([]) },
    contestEntryComment: { create: jest.fn().mockResolvedValue({ id: 'cm1' }) },
    contestEntryAudit: { create: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    contestReviewer: { findMany: jest.fn().mockResolvedValue([]) },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ resultsPublishedAt: null }]), // the contest row lock (results vs withdrawal)
    account: { findFirst: jest.fn(), findUnique: jest.fn().mockResolvedValue({ displayName: 'Kana' }) },
    publisherHouse: { findUnique: jest.fn().mockResolvedValue(null) }, // Task 35: no house row, the approved request's name
    editorVerificationRequest: { findFirst: jest.fn().mockResolvedValue({ houseName: 'Maison Kodama' }) },
    article: { findFirst: jest.fn(), update: jest.fn() },
    articleEvent: { create: jest.fn() },
    work: { findFirst: jest.fn() },
    illustration: { findFirst: jest.fn() },
    workCreator: { findMany: jest.fn().mockResolvedValue([{ workId: 'w1', accountId: 'cr1', retiredAt: null }]) }, // CS-11: solo by default
    rightsAgreement: { findMany: jest.fn().mockResolvedValue([]) }, rightsConsent: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  const queue = { enqueue: jest.fn() };
  const blocks = { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set()) };
  const ageGate = { assertMayView18Plus: jest.fn() };
  return { prisma, queue, svc: new ContestOrganizerService(prisma as never, queue as never, blocks as never, ageGate as never, { mediaBase: 'https://cdn.example.fr/' } as never) };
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

  describe('PE-6 brief: house branding and the announcement article', () => {
    it('an editor brands the contest with their verified house; a platform contest never carries one', async () => {
      const { svc, prisma } = setup();
      prisma.contest.create.mockResolvedValue(row());
      prisma.contest.update.mockResolvedValue(row({ branding: 'Maison Kodama' }));
      await svc.create(actor, brief({ branded: true }));
      expect(prisma.contest.create.mock.calls[0][0].data.branding).toBe('Maison Kodama');
      await svc.create({ accountId: 'a1', organizerId: null }, brief({ branded: true }));
      expect(prisma.contest.create.mock.calls[1][0].data.branding).toBeNull();
      await svc.create(actor, brief());
      expect(prisma.contest.create.mock.calls[2][0].data.branding).toBeNull();
    });

    it('links an article the caller wrote, in the same transaction, recorded in the article history', async () => {
      const { svc, prisma } = setup();
      prisma.contest.create.mockResolvedValue(row());
      prisma.contest.update.mockResolvedValue(row());
      prisma.article.findFirst.mockResolvedValue({ id: 'art1', title: 'Le prix est lancé', status: 'pending_review' });
      await svc.create(actor, brief({ articleId: 'art1' }));
      expect(prisma.article.findFirst).toHaveBeenCalledWith({ where: { id: 'art1', authorId: 'ed1' }, select: { id: true, title: true, status: true } });
      expect(prisma.article.update).toHaveBeenCalledWith({ where: { id: 'art1' }, data: { contestId: 'c1' } });
      expect(prisma.articleEvent.create.mock.calls[0][0].data).toMatchObject({ articleId: 'art1', actorId: 'ed1', action: 'update', detail: { fields: ['contestId'] } });
    });

    it('refuses someone else\'s article (404) and, for an editor, an already published one (409)', async () => {
      const { svc, prisma } = setup();
      prisma.contest.create.mockResolvedValue(row());
      prisma.contest.update.mockResolvedValue(row());
      prisma.article.findFirst.mockResolvedValue(null);
      await expect(svc.create(actor, brief({ articleId: 'art9' }))).rejects.toBeInstanceOf(NotFoundException);
      prisma.article.findFirst.mockResolvedValue({ id: 'art1', title: 'T', status: 'published' });
      await expect(svc.create(actor, brief({ articleId: 'art1' }))).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.article.update).not.toHaveBeenCalled();
    });
  });

  describe('AD-8 rich text: description and rules are stored as sanitized HTML', () => {
    it('sanitizes both; an empty editor stores null', async () => {
      const { svc, prisma } = setup();
      prisma.contest.create.mockResolvedValue(row());
      prisma.contest.update.mockResolvedValue(row());
      await svc.create(actor, brief({ description: '<p style="color:red" onclick="x">Un <strong>thème</strong></p><script>x</script>', rules: '<p></p>' }));
      expect(prisma.contest.create.mock.calls[0][0].data).toMatchObject({ description: '<p>Un <strong>thème</strong></p>', rules: null });
      await svc.create(actor, brief({ description: '<div data-video-provider="vimeo" data-video-id="123456789"></div>', rules: '  ' }));
      expect(prisma.contest.create.mock.calls[1][0].data).toMatchObject({ description: '<div data-video-provider="vimeo" data-video-id="123456789"></div>', rules: null });
    });

    it('caps the visible text: 4 000 for the description, 8 000 for the rules (markup does not count)', async () => {
      const { svc, prisma } = setup();
      prisma.contest.create.mockResolvedValue(row());
      prisma.contest.update.mockResolvedValue(row());
      await expect(svc.create(actor, brief({ description: `<p>${'a'.repeat(4001)}</p>` }))).rejects.toThrow(new BadRequestException('La description dépasse 4 000 caractères.'));
      await expect(svc.create(actor, brief({ rules: `<p>${'a'.repeat(8001)}</p>` }))).rejects.toThrow(new BadRequestException('Le règlement dépasse 8 000 caractères.'));
      await expect(svc.create(actor, brief({ description: `<p><strong>${'a'.repeat(4000)}</strong></p>`, rules: `<p><em>${'a'.repeat(8000)}</em></p>` }))).resolves.toBeDefined();
      prisma.contest.findFirst.mockResolvedValue(row());
      prisma.contest.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      await expect(svc.update(actor, 'c1', brief({ rules: `<p>${'a'.repeat(8001)}</p>` }))).rejects.toThrow('Le règlement dépasse 8 000 caractères.');
      expect(prisma.contest.updateMany).not.toHaveBeenCalled();
    });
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

  describe('AD-9 approval: an editor submits, the staff approve or refuse', () => {
    it('an editor\'s submission waits for the staff (pending, still 404 to the public), audited', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(row({ rejectionReason: 'Dates à revoir' }));
      prisma.contest.update.mockResolvedValue(row({ submittedAt: new Date() }));
      const dto = await svc.submit(actor, 'c1');
      expect(prisma.contest.update.mock.calls[0][0].data).toEqual({ submittedAt: expect.any(Date), rejectionReason: null });
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ contestId: 'c1', actorId: 'ed1', action: 'submit' });
      expect(dto.state).toBe('pending');
      expect(dto.publishedAt).toBeNull();
    });

    it('refuses to submit twice, a published contest, or an incomplete one', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(row({ submittedAt: new Date() }));
      await expect(svc.submit(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
      prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
      await expect(svc.submit(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
      prisma.contest.findFirst.mockResolvedValue(row({ endsAt: new Date(Date.now() - DAY) }));
      await expect(svc.submit(actor, 'c1')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('approving publishes the version the staff saw (guarded on that submission), audits and tells the editor', async () => {
      const { svc, prisma, queue } = setup();
      const at = new Date('2026-12-14T09:00:00Z');
      prisma.contest.findFirst.mockResolvedValue(row({ submittedAt: at }));
      prisma.contest.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.contestEntryAudit.create.mockResolvedValue({ id: 'au1' });
      await svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'approve', undefined, at.toISOString());
      expect(prisma.contest.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', publishedAt: null, submittedAt: at }, data: { publishedAt: expect.any(Date) } });
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'a1', action: 'approve' });
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'ed1', type: 'contest_review', refId: 'c1', message: 'Votre concours « T » est approuvé : il est en ligne.' }), { idempotencyKey: 'contest-review-au1' });
    });

    it('staff never approve a version they did not see: no or another submission date is a 409', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(row({ submittedAt: new Date('2026-12-14T09:00:00Z') }));
      prisma.contest.updateMany = jest.fn();
      await expect(svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'approve')).rejects.toBeInstanceOf(ConflictException);
      await expect(svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'approve', undefined, '2026-12-13T09:00:00Z')).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.contest.updateMany).not.toHaveBeenCalled();
    });

    it('a pending contest is frozen while the staff review it: an edit is a 409', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(row({ submittedAt: new Date() }));
      await expect(svc.update(actor, 'c1', brief())).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.contest.update).not.toHaveBeenCalled();
    });

    it('PE-6: the jury is told once the contest goes live (approval, or a platform publication), never on a draft', async () => {
      const { svc, prisma, queue } = setup();
      const at = new Date('2026-12-14T09:00:00Z');
      prisma.contest.findFirst.mockResolvedValue(row({ submittedAt: at }));
      prisma.contest.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.contestEntryAudit.create.mockResolvedValue({ id: 'au1' });
      prisma.contestReviewer.findMany.mockResolvedValue([{ id: 'rv1', accountId: 'u7' }]);
      await svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'approve', undefined, at.toISOString());
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'u7', type: 'contest_jury', refId: 'c1' }), { idempotencyKey: 'contest-jury-reviewer-rv1' });

      queue.enqueue.mockClear();
      prisma.contest.findFirst.mockResolvedValue(row({ organizerId: null }));
      prisma.contest.update.mockResolvedValue(row({ organizerId: null, publishedAt: new Date() }));
      await svc.publish({ accountId: 'a1', organizerId: null }, 'c1');
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'u7', type: 'contest_jury' }), { idempotencyKey: 'contest-jury-reviewer-rv1' });
    });

    it('refusing needs a reason; the contest goes back to draft with it, and the editor is told why', async () => {
      const { svc, prisma, queue } = setup();
      prisma.contest.findFirst.mockResolvedValue(row({ submittedAt: new Date() }));
      prisma.contest.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.contestEntryAudit.create.mockResolvedValue({ id: 'au2' });
      await expect(svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'refuse', '  ')).rejects.toBeInstanceOf(BadRequestException);
      await svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'refuse', ' Les dates se chevauchent. ');
      expect(prisma.contest.updateMany.mock.calls[0][0]).toEqual({ where: { id: 'c1', publishedAt: null, submittedAt: expect.any(Date) }, data: { submittedAt: null, rejectionReason: 'Les dates se chevauchent.' } });
      expect(prisma.contestEntryAudit.create.mock.calls.at(-1)[0].data).toMatchObject({ action: 'refuse', detail: { reason: 'Les dates se chevauchent.' } });
      expect(queue.enqueue.mock.calls[0][2].message).toBe("Votre concours « T » n'a pas été approuvé : Les dates se chevauchent.");
    });

    it('only a pending contest is reviewed; a concurrent decision is a 409', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(row());
      await expect(svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'approve')).rejects.toBeInstanceOf(ConflictException);
      const at = new Date();
      prisma.contest.findFirst.mockResolvedValue(row({ submittedAt: at }));
      prisma.contest.updateMany = jest.fn().mockResolvedValue({ count: 0 });
      await expect(svc.review({ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'approve', undefined, at.toISOString())).rejects.toBeInstanceOf(ConflictException);
    });
  });

  it('after publication only the description, rules and a later deadline change', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contest.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    prisma.contest.findUniqueOrThrow = jest.fn().mockResolvedValue(row());
    await expect(svc.update(actor, 'c1', brief({ prizes: ['1re place : autre'] }))).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.update(actor, 'c1', brief({ title: 'T', theme: 'th', prizes: ['1re place : x'], deadline: future(10) }))).rejects.toBeInstanceOf(ConflictException);
    await svc.update(actor, 'c1', brief({ title: 'T', theme: 'th', prizes: ['1re place : x'], deadline: future(40), description: 'Nouveau' }));
    // Guarded on the live state read (no results published meanwhile).
    expect(prisma.contest.updateMany.mock.calls[0][0].where).toEqual({ id: 'c1', resultsPublishedAt: null, publishedAt: { not: null } });
  });

  it('AD-9: a draft\'s edit is guarded on « still a draft, not submitted »: a submission committing meanwhile is a 409', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row());
    prisma.contest.updateMany = jest.fn().mockResolvedValue({ count: 0 });
    await expect(svc.update(actor, 'c1', brief())).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.contest.updateMany.mock.calls[0][0].where).toEqual({ id: 'c1', resultsPublishedAt: null, publishedAt: null, submittedAt: null });
    expect(prisma.contestEntryAudit.create).not.toHaveBeenCalled();
  });

  it('a decision is audited with who and notifies the entrant', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
    await svc.decide(actor, 'c1', 'e1', { accepted: false, reason: 'Hors sujet' });
    expect(prisma.contestEntry.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accepted: false }) }));
    expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'ed1', entryId: 'e1', action: 'reject' });
    expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'p1' }), expect.anything());
  });

  it('rejects a score outside the scale or the rubric', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
    await expect(svc.decide(actor, 'c1', 'e1', { scores: { Narration: 11 } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.decide(actor, 'c1', 'e1', { scores: { Autre: 5 } })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('notifies only for comments the applicant may read', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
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
    expect(prisma.contestEntry.count.mock.calls.at(-1)[0].where).toMatchObject({ accepted: true, OR: expect.any(Array) });
    prisma.contest.findFirst.mockResolvedValue({ ...closed, resultsPublishedAt: new Date() });
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }] })).rejects.toBeInstanceOf(ConflictException);
  });

  it('results take the contest row lock, then count the ranked entries inside the same transaction (a withdrawal cannot slip between)', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date(), endsAt: new Date(Date.now() - DAY) }));
    const order: string[] = [];
    prisma.$queryRaw.mockImplementation(async () => (order.push('lock'), [{ resultsPublishedAt: null }]));
    prisma.contestEntry.count.mockImplementation(async () => (order.push('count'), 1));
    prisma.contest.update.mockImplementation(async () => void order.push('publish'));
    await svc.publishResults(actor, 'c1');
    expect(order).toEqual(['lock', 'count', 'publish']);
    expect(String(prisma.$queryRaw.mock.calls[0][0].join(''))).toContain('FROM "Contest"');
    // Published by someone else while it waited for the lock: final, a 409.
    prisma.$queryRaw.mockResolvedValue([{ resultsPublishedAt: new Date() }]);
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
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
      expect(prisma.contestEntry.count.mock.calls[0][0].where).toMatchObject({ contestId: 'c1', accepted: true, OR: expect.any(Array) });
    });
  });

  it('decide and comment 404 on a hidden entry (same gate as the list)', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue(null);
    await expect(svc.decide(actor, 'c1', 'e1', { accepted: true })).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.comment(actor, 'c1', 'e1', { body: 'x', visibleToApplicant: false })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contestEntry.findFirst.mock.calls[0][0].where).toMatchObject({ OR: expect.any(Array) });
    // F-14 (owner 2026-12-15): an erased participant's entry stays in the jury's hands (staff may still disqualify it).
    expect(prisma.contestEntry.findFirst.mock.calls[0][0].where.participant).toBeUndefined();
  });

  it("an erased participant's entry is judged under « Utilisateur supprimé », without profile link or avatar (owner 2026-12-15)", async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    const gone = { id: 'p', displayName: 'Mei', profileSlug: 'deleted-p', avatar: '/a.png', deletedAt: new Date() };
    prisma.contestEntry.findMany.mockResolvedValue([{ id: 'e1', accepted: true, rank: null, scores: null, juryScores: [], createdAt: new Date(), participant: gone, work: { id: 'w', slug: 'w', title: 'W', audienceRating: 'Tout public' }, illustration: null, comments: [] }]);
    const r = await svc.entries(actor, 'c1', {});
    expect(prisma.contestEntry.findMany.mock.calls[0][0].where.AND[1].participant).toBeUndefined();
    expect(r.items[0]!.participant).toEqual({ id: 'p', name: 'Utilisateur supprimé', slug: null, avatar: null });
  });

  it("owner 2026-12-15: an erased participant's kept entry: decisions and released comments go to its work's live co-authors", async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue({ id: 'e1', participantId: 'x1', participant: { deletedAt: new Date() }, work: { creators: [{ accountId: 'co1' }, { accountId: 'co2' }] } });
    await svc.decide(actor, 'c1', 'e1', { accepted: false, reason: 'Hors sujet' });
    await svc.comment(actor, 'c1', 'e1', { body: 'Bravo', visibleToApplicant: true });
    expect(prisma.contestEntry.findFirst.mock.calls[0][0].select.work.select.creators.where).toEqual({ retiredAt: null, account: { deletedAt: null } });
    expect(queue.enqueue.mock.calls.map((c: any) => [c[2].recipientId, c[3].idempotencyKey])).toEqual([
      ['co1', 'contest-decision-e1-reject-co1'], ['co2', 'contest-decision-e1-reject-co2'],
      ['co1', 'contest-comment-cm1-co1'], ['co2', 'contest-comment-cm1-co2'],
    ]);
    expect(queue.enqueue.mock.calls.some((c: any) => c[2].recipientId === 'x1')).toBe(false);
  });

  it('a decision notification key does not change when toggled (no spam)', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
    await svc.decide(actor, 'c1', 'e1', { accepted: false, reason: 'Hors sujet' });
    await svc.decide(actor, 'c1', 'e1', { accepted: false, reason: 'Hors sujet' });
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
    const mk = (id: string, over: Record<string, unknown> = {}) => ({ id, rank: null, participant: { id: `p${id}`, displayName: `P${id}` }, work: { title: `W${id}`, audienceRating: 'Tout public' }, illustration: null, ...over });

    it("a reviewer's scores are their own rows; nothing is written to the shared entry (no lost update between jurors)", async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
      await svc.decide(reviewer, 'c1', 'e1', { scores: { Narration: 8 } });
      expect(prisma.contestEntryScore.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { entryId_reviewerId_criterion: { entryId: 'e1', reviewerId: 'rv1', criterion: 'Narration' } } }));
      expect(prisma.contestEntry.update).not.toHaveBeenCalled();
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'rv1', action: 'score' });
    });

    it('the entries list serves the jury mean computed from the rows while the contest is open', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      const e = { id: 'e1', accepted: true, rank: null, scores: { Narration: 1 }, juryScores: [{ criterion: 'Narration', value: 8 }], createdAt: new Date(), participant: { id: 'p', displayName: 'P', profileSlug: 'p', avatar: null, deletedAt: null }, work: { id: 'w', slug: 'w', title: 'W', audienceRating: 'Tout public', coverImage: '/c.png' }, illustration: null, comments: [] };
      prisma.contestEntry.findMany.mockResolvedValue([e]);
      prisma.contestEntryScore.groupBy.mockResolvedValue([{ entryId: 'e1', criterion: 'Narration', _avg: { value: 6.54 } }]);
      const r = await svc.entries(reviewer, 'c1', {});
      expect(r.items[0]).toMatchObject({ scores: { Narration: 6.5 }, myScores: { Narration: 8 }, submission: { image: '/c.png' }, publicVotes: 0 });
    });

    it('rejects a non-integer score', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
      await expect(svc.decide(reviewer, 'c1', 'e1', { scores: { Narration: 7.5 } })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('disqualifying always needs a reason, even for the organizer, recorded in the audit', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
      await expect(svc.decide(actor, 'c1', 'e1', { accepted: false })).rejects.toBeInstanceOf(BadRequestException);
      await svc.decide(reviewer, 'c1', 'e1', { accepted: false, reason: 'Hors sujet' });
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ action: 'reject', detail: { reason: 'Hors sujet' } });
    });

    it('close freezes entries now, audits, tells the owning editor and queues the participants fan-out', async () => {
      const { svc, prisma, queue } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      await svc.close({ accountId: 'staff1', organizerId: 'ed1' }, 'c1');
      expect(prisma.contest.update.mock.calls[0][0].data.endsAt).toBeInstanceOf(Date);
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'staff1', action: 'close' });
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'ed1' }), expect.anything());
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest-closed', { contestId: 'c1' }, { idempotencyKey: 'contest-closed-c1' });
    });

    it('close refuses an already closed contest', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ endsAt: new Date(Date.now() - DAY) }));
      await expect(svc.close(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('publishing results freezes the jury mean on the entries inside the same transaction', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ endsAt: new Date(Date.now() - DAY) }));
      prisma.contestEntry.count.mockResolvedValue(1);
      await svc.publishResults(actor, 'c1');
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(String(prisma.$executeRaw.mock.calls[0][0].join(''))).toContain('UPDATE "ContestEntry"');
    });

    it('a rank above winnerCount is a 409', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ winnerCount: 2 }));
      await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 3 }] })).rejects.toBeInstanceOf(ConflictException);
    });

    it('leaderboard scores EVERY entry before the cap: a late entry with the best score is returned', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ publicVoting: true, publicWeight: 50 }));
      prisma.contestEntryScore.groupBy.mockResolvedValue([{ entryId: 'a', criterion: 'Narration', _avg: { value: 10 } }, { entryId: 'b', criterion: 'Narration', _avg: { value: 4 } }]);
      prisma.contestVote.groupBy.mockResolvedValue([{ entryId: 'b', _count: { _all: 10 } }, { entryId: 'a', _count: { _all: 5 } }]);
      // The first query is restricted to the best-scoring ids, whatever their position by id.
      prisma.contestEntry.findMany.mockImplementation(async ({ where }: { where: { id?: { in?: string[]; notIn?: string[] } } }) => (where.id?.in ? [mk('a'), mk('b')] : [mk('c')]));
      prisma.contestEntry.count.mockResolvedValue(3);
      const r = await svc.leaderboard(actor, 'c1');
      // a: jury 100, public 50 -> 75; b: jury 40, public 100 -> 70; c: 0
      expect(r.items.map((i) => [i.entryId, i.score])).toEqual([['a', 75], ['b', 70], ['c', 0]]);
      expect(r.items[0]).toMatchObject({ juryScore: 100, publicVotes: 5 });
      expect(r.truncated).toBe(false);
      expect(prisma.contestEntry.findMany.mock.calls[0][0].where.id.in).toEqual(['a', 'b']);
    });

    it('leaderboard says when it truncated', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findMany.mockResolvedValue([mk('a')]);
      prisma.contestEntry.count.mockResolvedValue(900);
      expect((await svc.leaderboard(actor, 'c1')).truncated).toBe(true);
    });

    it('leaderboard ignores the public vote when it is off', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ publicVoting: false, publicWeight: 80 }));
      prisma.contestEntry.findMany.mockResolvedValue([mk('a')]);
      prisma.contestEntryScore.groupBy.mockResolvedValue([{ entryId: 'a', criterion: 'Narration', _avg: { value: 5 } }]);
      prisma.contestVote.groupBy.mockResolvedValue([{ entryId: 'a', _count: { _all: 9 } }]);
      prisma.contestEntry.count.mockResolvedValue(1);
      expect((await svc.leaderboard(actor, 'c1')).items[0].score).toBe(50);
    });

    it('leaderboard hides 18+ entries from a known minor (DR-10)', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findMany.mockResolvedValue([mk('a', { work: { title: 'Adulte', audienceRating: '18+' } }), mk('b')]);
      prisma.contestEntry.count.mockResolvedValue(2);
      const gate = jest.fn().mockRejectedValue(new ForbiddenException());
      (svc as any).ageGate.assertMayView18Plus = gate;
      const r = await svc.leaderboard(actor, 'c1');
      expect(gate).toHaveBeenCalled();
      expect(r.items.map((i) => i.entryId)).toEqual(['b']);
    });

    it('a staff brief with a weight outside 0-100 is refused', async () => {
      const { svc } = setup();
      await expect(svc.create(actor, brief({ publicVoting: true, publicWeight: 120 }))).rejects.toBeInstanceOf(BadRequestException);
    });

    it('addEntry: an existing public work of the named creator, audited, creator notified; a hidden or foreign one is a 404', async () => {
      const { svc, prisma, queue } = setup();
      const staff = { accountId: 'staff1', organizerId: null as string | null };
      prisma.contest.findFirst.mockResolvedValue(live({ organizerId: null }));
      prisma.account.findFirst.mockResolvedValue({ id: 'cr1' });
      prisma.work.findFirst.mockResolvedValue({ audienceRating: 'Tout public' });
      await svc.addEntry(staff, 'c1', { creatorId: 'cr1', workId: 'w1' });
      expect(prisma.work.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'w1', creators: { some: { accountId: 'cr1', retiredAt: null } } });
      expect(prisma.contestEntry.create.mock.calls[0][0].data).toMatchObject({ contestId: 'c1', participantId: 'cr1', workId: 'w1' });
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'staff1', action: 'add-entry' });
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 'cr1' }), expect.anything());
      prisma.work.findFirst.mockResolvedValue(null);
      await expect(svc.addEntry(staff, 'c1', { creatorId: 'cr1', workId: 'w2' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('addEntry: a submission withdrawn from this contest cannot be added back (ruling: no « reroll »)', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ organizerId: null }));
      prisma.account.findFirst.mockResolvedValue({ id: 'cr1' });
      prisma.illustration.findFirst.mockResolvedValue({ genres: [] });
      prisma.contestEntryAudit.findFirst.mockResolvedValue({ id: 'au1' });
      await expect(svc.addEntry({ accountId: 'staff1', organizerId: null }, 'c1', { creatorId: 'cr1', illustrationId: 'i1' })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.contestEntryAudit.findFirst.mock.calls[0][0].where).toEqual({ contestId: 'c1', action: 'withdraw', detail: { path: ['illustrationId'], equals: 'i1' } });
      expect(prisma.contestEntry.create).not.toHaveBeenCalled();
    });

    it('CS-11 addEntry: staff cannot enter a shared work its group did not open to contests', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ organizerId: null }));
      prisma.account.findFirst.mockResolvedValue({ id: 'cr1' });
      prisma.work.findFirst.mockResolvedValue({ audienceRating: 'Tout public' });
      prisma.workCreator.findMany.mockResolvedValue([{ workId: 'w1', accountId: 'cr1', retiredAt: null }, { workId: 'w1', accountId: 'cr2', retiredAt: null }]);
      await expect(svc.addEntry({ accountId: 'staff1', organizerId: null }, 'c1', { creatorId: 'cr1', workId: 'w1' })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.contestEntry.create).not.toHaveBeenCalled();
    });

    it('addEntry: blocks are checked against the contest organizer too, and a banned creator is refused', async () => {
      const { svc, prisma } = setup();
      const staff = { accountId: 'staff1', organizerId: 'ed1' as string | null };
      prisma.contest.findFirst.mockResolvedValue(live({ organizerId: 'ed1' }));
      prisma.account.findFirst.mockResolvedValue({ id: 'cr1' });
      prisma.work.findFirst.mockResolvedValue({ audienceRating: 'Tout public' });
      (svc as any).blocks.hiddenAuthorIds.mockImplementation(async (id: string) => (id === 'ed1' ? new Set(['cr1']) : new Set()));
      await expect(svc.addEntry(staff, 'c1', { creatorId: 'cr1', workId: 'w1' })).rejects.toBeInstanceOf(NotFoundException);
      expect((svc as any).blocks.hiddenAuthorIds).toHaveBeenCalledWith('ed1');
      expect(prisma.account.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'cr1', deletedAt: null, bannedAt: null });
    });

    it('addEntry: a duplicate is a 409 and one of work or illustration is required', async () => {
      const { svc, prisma } = setup();
      const staff = { accountId: 'staff1', organizerId: null as string | null };
      prisma.contest.findFirst.mockResolvedValue(live({ organizerId: null }));
      prisma.account.findFirst.mockResolvedValue({ id: 'cr1' });
      prisma.illustration.findFirst.mockResolvedValue({ genres: [] });
      await expect(svc.addEntry(staff, 'c1', { creatorId: 'cr1' })).rejects.toBeInstanceOf(BadRequestException);
      prisma.contestEntry.create.mockRejectedValue({ code: 'P2002' });
      await expect(svc.addEntry(staff, 'c1', { creatorId: 'cr1', illustrationId: 'i1' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('setVoting changes the vote and its weight while live, audited with before and after', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live({ publicVoting: false }));
      await svc.setVoting(actor, 'c1', { publicVoting: true, publicWeight: 40 });
      expect(prisma.contest.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { publicVoting: true, publicWeight: 40 } });
      expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ action: 'voting', detail: { from: { publicVoting: false, publicWeight: 0 }, to: { publicVoting: true, publicWeight: 40 } } });
      await expect(svc.setVoting(actor, 'c1', { publicVoting: true, publicWeight: 140 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('entryScores lists each juror and the mean', async () => {
      const { svc, prisma } = setup();
      prisma.contest.findFirst.mockResolvedValue(live());
      prisma.contestEntry.findFirst.mockResolvedValue(liveEntry);
      prisma.contestEntryScore.findMany.mockResolvedValue([{ criterion: 'Narration', value: 8, reviewer: { id: 'r1', displayName: 'Mina' } }]);
      prisma.contestEntryScore.groupBy.mockResolvedValue([{ entryId: 'e1', criterion: 'Narration', _avg: { value: 8 } }]);
      expect(await svc.entryScores(actor, 'c1', 'e1')).toEqual({ reviewers: [{ accountId: 'r1', name: 'Mina', scores: { Narration: 8 } }], mean: { Narration: 8 } });
    });
  });
});
