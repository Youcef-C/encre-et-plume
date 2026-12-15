import { NotificationsFanoutProcessor } from './notifications-fanout.processor';
import { PUBLIC_CONTENT } from '../../moderation/visibility';

const live = (id: string, participantId: string) => ({ id, participantId, participant: { deletedAt: null }, work: null });

describe('NotificationsFanoutProcessor contest-results (PE-6)', () => {
  const setup = (resultsPublishedAt: Date | null, resultsAnnouncedAt: Date | null = null) => {
    const prisma = {
      contest: { findUnique: jest.fn().mockResolvedValue({ title: 'Prix', resultsPublishedAt, resultsAnnouncedAt }), updateMany: jest.fn() },
      notification: { findFirst: jest.fn().mockResolvedValue(null) },
      contestEntry: { findMany: jest.fn().mockResolvedValue([live('e1', 'p1'), live('e2', 'p2')]) },
    };
    const queues = { enqueue: jest.fn() };
    const notifications = { create: jest.fn() };
    return { prisma, queues, notifications, p: new NotificationsFanoutProcessor(notifications as never, prisma as never, queues as never) };
  };

  it('expands into one idempotent job per accepted entrant', async () => {
    const { p, queues } = setup(new Date());
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(queues.enqueue).toHaveBeenCalledTimes(2);
    expect(queues.enqueue.mock.calls.map((c) => c[3].idempotencyKey)).toEqual(['contest-results-e1-first', 'contest-results-e2-first']);
  });

  it('marks the results announced only after every entrant was queued (a crash midway means a re-run, not a loss)', async () => {
    const { p, queues, prisma } = setup(new Date());
    queues.enqueue.mockRejectedValueOnce(new Error('redis down'));
    await expect(p.process({ contestId: 'c1' }, { name: 'contest-results' } as never)).rejects.toThrow('redis down');
    expect(prisma.contest.updateMany).not.toHaveBeenCalled();
    queues.enqueue.mockResolvedValue(undefined);
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(prisma.contest.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', resultsAnnouncedAt: null }, data: { resultsAnnouncedAt: expect.any(Date) } });
  });

  it('AD-9: a closed contest tells each accepted entrant once, then marks the closure announced', async () => {
    const { p, queues, prisma } = setup(null);
    await p.process({ contestId: 'c1' }, { name: 'contest-closed' } as never);
    expect(queues.enqueue.mock.calls.map((c) => [c[1], c[2].recipientId, c[3].idempotencyKey])).toEqual([
      ['contest-result', 'p1', 'contest-closed-e1-first'], ['contest-result', 'p2', 'contest-closed-e2-first'],
    ]);
    expect(queues.enqueue.mock.calls[0][2].message).toContain('clôturé');
    expect(prisma.contest.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', closedAnnouncedAt: null }, data: { closedAnnouncedAt: expect.any(Date) } });
  });

  it("owner 2026-12-15: a kept entry of an erased participant is announced to its work's live co-authors instead, each told once", async () => {
    const { p, prisma, queues } = setup(new Date());
    const gone = { participant: { deletedAt: new Date() } };
    prisma.contestEntry.findMany.mockResolvedValue([
      live('e1', 'p1'),
      { id: 'e2', participantId: 'x1', ...gone, work: { creators: [{ accountId: 'co1' }, { accountId: 'p1' }] } }, // p1 also enters on their own
      { id: 'e3', participantId: 'x2', ...gone, work: null }, // an erased artist's illustration: nobody left to tell
    ]);
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    // Every accepted entry, the erased participants' included; the audience is the live current co-authors.
    expect(prisma.contestEntry.findMany.mock.calls[0][0].where).toEqual({ contestId: 'c1', accepted: true });
    expect(prisma.contestEntry.findMany.mock.calls[0][0].select.work.select.creators.where).toEqual({ retiredAt: null, account: { deletedAt: null } });
    expect(queues.enqueue.mock.calls.map((c) => [c[2].recipientId, c[3].idempotencyKey])).toEqual([
      ['p1', 'contest-results-e1-first'],
      ['co1', 'contest-results-e2-co1-first'],
    ]);
  });

  it('does nothing once announced', async () => {
    const { p, queues } = setup(new Date(), new Date());
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(queues.enqueue).not.toHaveBeenCalled();
  });

  it('sends nothing when the publishing transaction never committed', async () => {
    const { p, queues } = setup(null);
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(queues.enqueue).not.toHaveBeenCalled();
  });

  it('still delivers a single notification for any other job', async () => {
    const { p, notifications } = setup(null);
    await p.process({ recipientId: 'p1', type: 'contest' } as never, { name: 'contest' } as never);
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'p1' }));
  });

  it('a sweep window re-queues entrants under fresh ids, and a notice already delivered is not sent twice', async () => {
    const { p, queues, notifications, prisma } = setup(new Date());
    await p.process({ contestId: 'c1', bucket: 7 }, { name: 'contest-results' } as never);
    expect(queues.enqueue.mock.calls.map((c) => c[3].idempotencyKey)).toEqual(['contest-results-e1-7', 'contest-results-e2-7']);
    expect(queues.enqueue.mock.calls[0][1]).toBe('contest-result');
    const data = queues.enqueue.mock.calls[0][2];
    prisma.notification.findFirst.mockResolvedValueOnce({ id: 'n1' }); // its first-run job completed and was removed
    await p.process(data, { name: 'contest-result' } as never);
    expect(notifications.create).not.toHaveBeenCalled();
    await p.process(data, { name: 'contest-result' } as never);
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationsFanoutProcessor goal-reached (MR-2)', () => {
  const AT = '2026-12-15T10:00:00.000Z';
  const setup = (goal: Record<string, unknown> | null) => {
    const prisma = {
      fundingGoal: { findUnique: jest.fn().mockResolvedValue(goal) },
      work: { findFirst: jest.fn().mockResolvedValue({ slug: 'lames', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'owner' } }) },
      account: { findFirst: jest.fn().mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'yuki' }) },
      subscription: { findMany: jest.fn().mockResolvedValueOnce([{ id: 's1', supporterId: 'fan1' }, { id: 's2', supporterId: 'fan2' }]).mockResolvedValue([]) },
    };
    const queues = { enqueue: jest.fn().mockResolvedValue(undefined) };
    return { prisma, queues, p: new NotificationsFanoutProcessor({ create: jest.fn() } as never, prisma as never, queues as never) };
  };

  it('tells the owner and each current supporter, one idempotent job each', async () => {
    const { p, queues, prisma } = setup({ title: 'Impression', workId: 'work-1', accountId: null, reachedAt: new Date(AT) });
    await p.process({ goalId: 'g1', reachedAt: AT } as never, { name: 'goal-reached' } as never);
    expect(queues.enqueue.mock.calls.map((c) => [c[2].recipientId, c[2].type, c[3].idempotencyKey])).toEqual([
      ['owner', 'support', `goal-reached-g1-${Date.parse(AT)}-owner`],
      ['fan1', 'support', `goal-reached-g1-${Date.parse(AT)}-fan1`],
      ['fan2', 'support', `goal-reached-g1-${Date.parse(AT)}-fan2`],
    ]);
    expect(queues.enqueue.mock.calls[0][2].message).toBe('Objectif atteint pour « Lames de Brume » : « Impression ».');
    expect(queues.enqueue.mock.calls[1][2].message).toBe('« Lames de Brume » a atteint son objectif « Impression » grâce à vos soutiens.');
    // Only live, still-paying supporters of this scope.
    expect(prisma.subscription.findMany.mock.calls[0][0].where).toMatchObject({ scope: 'project', scopeId: 'work-1', status: 'active', supporter: { deletedAt: null } });
  });

  it('a goal deleted, or re-armed by a new target since, is not announced', async () => {
    const gone = setup(null);
    await gone.p.process({ goalId: 'g1', reachedAt: AT } as never, { name: 'goal-reached' } as never);
    const rearmed = setup({ title: 'Impression', workId: null, accountId: 'owner', reachedAt: null });
    await rearmed.p.process({ goalId: 'g1', reachedAt: AT } as never, { name: 'goal-reached' } as never);
    expect(gone.queues.enqueue).not.toHaveBeenCalled();
    expect(rearmed.queues.enqueue).not.toHaveBeenCalled();
  });
});

describe('NotificationsFanoutProcessor release (PUB-1/PUB-4 × F-16): the in-app notice and the e-mail, once each', () => {
  const CHAPTER = { number: 12, title: 'La passe du nord', work: { title: 'Lames de Brume', slug: 'lames-de-brume', creators: [{ accountId: 'acc-aya' }, { accountId: 'acc-theo' }] } };
  const setup = (chapter: unknown = CHAPTER) => {
    const order: string[] = [];
    const prisma = { chapter: { findFirst: jest.fn().mockResolvedValue(chapter) } };
    const notifications = { create: jest.fn(async () => void order.push('in-app')) };
    const email = { sendToAccount: jest.fn(async () => void order.push('email')) };
    const blocks = { isBlockedPair: jest.fn().mockResolvedValue(false) };
    return { prisma, notifications, email, blocks, order, p: new NotificationsFanoutProcessor(notifications as never, prisma as never, {} as never, email as never, blocks as never) };
  };
  const job = { recipientId: 'acc-fan', type: 'release' as const, refId: 'ch-12' };

  it('e-mails new_chapter (the work, the chapter, the reader link), keyed per chapter and person, then writes the in-app row', async () => {
    const { p, email, notifications, order } = setup();
    await p.process(job, { name: 'release' } as never);
    expect(email.sendToAccount).toHaveBeenCalledWith(
      'new_chapter',
      'acc-fan',
      { workTitle: 'Lames de Brume', chapter: 'Chapitre 12 : La passe du nord', url: 'http://localhost:3000/lecteur/lames-de-brume?chapitre=12' },
      { idempotencyKey: 'new-chapter-ch-12-acc-fan' },
    );
    expect(notifications.create).toHaveBeenCalledWith({ recipientId: 'acc-fan', type: 'release', refId: 'ch-12', sourceUserId: undefined, message: undefined });
    // The idempotent e-mail first: a retry after a failure never writes a second in-app row before it.
    expect(order).toEqual(['email', 'in-app']);
  });

  it('re-checked AT SEND TIME: still published and public (PUBLIC_CONTENT), the current creators; a block with any of them: no e-mail', async () => {
    const { p, prisma, email, blocks } = setup();
    await p.process(job, { name: 'release' } as never);
    expect(prisma.chapter.findFirst).toHaveBeenCalledWith({
      where: { id: 'ch-12', status: 'published', work: PUBLIC_CONTENT },
      select: { number: true, title: true, work: { select: { title: true, slug: true, creators: { where: { retiredAt: null }, select: { accountId: true } } } } },
    });
    expect(blocks.isBlockedPair).toHaveBeenCalledWith('acc-fan', 'acc-aya');
    expect(email.sendToAccount).toHaveBeenCalledTimes(1);

    const blocked = setup();
    blocked.blocks.isBlockedPair.mockImplementation(async (_a: string, b: string) => b === 'acc-theo');
    await blocked.p.process(job, { name: 'release' } as never);
    expect(blocked.email.sendToAccount).not.toHaveBeenCalled();
    expect(blocked.notifications.create).toHaveBeenCalled(); // the in-app fan-out already filtered blocks when it was queued
  });

  it('a chapter without a title is « Chapitre N »; one gone, hidden or unpublished since sends no e-mail but keeps the in-app notice', async () => {
    const untitled = setup({ ...CHAPTER, number: 3, title: null, work: { ...CHAPTER.work, title: 'Néon Sutra', slug: 'neon-sutra' } });
    await untitled.p.process(job, { name: 'release' } as never);
    expect(untitled.email.sendToAccount).toHaveBeenCalledWith('new_chapter', 'acc-fan', expect.objectContaining({ chapter: 'Chapitre 3' }), expect.anything());
    const gone = setup(null);
    await gone.p.process(job, { name: 'release' } as never);
    expect(gone.email.sendToAccount).not.toHaveBeenCalled();
    expect(gone.notifications.create).toHaveBeenCalled();
  });

  it('a failed e-mail enqueue fails the job before the in-app write (the retry does both, the e-mail key dedups)', async () => {
    const { p, email, notifications } = setup();
    email.sendToAccount.mockRejectedValueOnce(new Error('redis down'));
    await expect(p.process(job, { name: 'release' } as never)).rejects.toThrow('redis down');
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('another job type sends no e-mail', async () => {
    const { p, email } = setup();
    await p.process({ recipientId: 'acc-fan', type: 'project_activity', refId: 'x', message: 'm' }, { name: 'project-activity' } as never);
    expect(email.sendToAccount).not.toHaveBeenCalled();
  });
});
