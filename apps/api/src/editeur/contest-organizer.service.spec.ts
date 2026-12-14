import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { ContestBrief } from '@encre-et-plume/shared';
import { ContestOrganizerService } from './contest-organizer.service';

const DAY = 86_400_000;
const future = (d: number) => new Date(Date.now() + d * DAY).toISOString();
const brief = (over: Partial<ContestBrief> = {}): ContestBrief => ({
  title: 'Prix du jeune mangaka', theme: 'Premiers pas', description: null, rules: null,
  contentTypes: ['manga'], genres: [], level: 'ouvert', participation: 'solo', maxTeamSize: null,
  startAt: null, deadline: future(30), resultsAt: null, winnerCount: 1,
  prizes: ['1re place : une rencontre éditoriale'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false, ...over,
});
const actor = { accountId: 'ed1', organizerId: 'ed1' as string | null };

function setup() {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    contest: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    contestEntry: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]) },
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
  id: 'c1', organizerId: 'ed1', title: 'T', theme: 'th', description: null, rules: null, contentTypes: ['manga'], genres: [], level: 'ouvert',
  participation: 'solo', maxTeamSize: null, startAt: null, endsAt: new Date(Date.now() + 30 * DAY), resultsAt: null, winnerCount: 1,
  prizes: ['1re place : x'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false, active: true, publishedAt: null,
  resultsPublishedAt: null, ...over,
});

describe('ContestOrganizerService', () => {
  it('creates a draft owned by the caller', async () => {
    const { svc, prisma } = setup();
    prisma.contest.create.mockResolvedValue(row());
    prisma.contest.update.mockResolvedValue(row());
    await svc.create(actor, brief());
    expect(prisma.contest.create.mock.calls[0][0].data).toMatchObject({ organizerId: 'ed1', publishedAt: null, endsAt: expect.any(Date) });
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

  it('results need a closed contest and a ranking, and are final', async () => {
    const { svc, prisma, queue } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() })); // still open
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(BadRequestException);
    const closed = row({ publishedAt: new Date(), endsAt: new Date(Date.now() - DAY) });
    prisma.contest.findFirst.mockResolvedValue(closed);
    prisma.contestEntry.count.mockResolvedValue(0); // nobody ranked
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(BadRequestException);
    prisma.contestEntry.count.mockResolvedValue(2);
    prisma.contestEntry.findMany.mockResolvedValueOnce([{ id: 'e1', participantId: 'p1' }, { id: 'e2', participantId: 'p2' }]).mockResolvedValue([]);
    await svc.publishResults(actor, 'c1');
    expect(prisma.contest.update.mock.calls.at(-1)[0].data.resultsPublishedAt).toBeInstanceOf(Date);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
    prisma.contest.findFirst.mockResolvedValue({ ...closed, resultsPublishedAt: new Date() });
    await expect(svc.publishResults(actor, 'c1')).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }] })).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a ranking with duplicate ranks or entries', async () => {
    const { svc, prisma } = setup();
    prisma.contest.findFirst.mockResolvedValue(row({ publishedAt: new Date() }));
    await expect(svc.setRanking(actor, 'c1', { ranks: [{ entryId: 'e1', rank: 1 }, { entryId: 'e2', rank: 1 }] })).rejects.toBeInstanceOf(BadRequestException);
  });
});
