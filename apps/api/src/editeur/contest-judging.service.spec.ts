import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { AdminContestsController } from './admin-contests.controller';
import { ContestJudgingService } from './contest-judging.service';

type Acc = { role: string; verified: boolean; deletedAt: Date | null };
function setup(contest: { organizerId: string | null; publishedAt: Date | null } | null, acc: Acc | null, reviewerRow: object | null = null) {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    contest: { findUnique: jest.fn().mockResolvedValue(contest), findUniqueOrThrow: jest.fn().mockResolvedValue({ title: 'Prix' }) },
    account: { findUnique: jest.fn().mockResolvedValue(acc), findFirst: jest.fn().mockResolvedValue({ id: 't1' }) },
    contestReviewer: { findUnique: jest.fn().mockResolvedValue(reviewerRow), create: jest.fn(), deleteMany: jest.fn().mockResolvedValue({ count: 1 }), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    contestEntryAudit: { create: jest.fn() },
    contestEntry: { count: jest.fn().mockResolvedValue(0) },
    contestEntryScore: { groupBy: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  const queue = { enqueue: jest.fn() };
  const organizer = { publish: jest.fn(), close: jest.fn(), publishResults: jest.fn(), get: jest.fn().mockResolvedValue({ id: 'c1' }) };
  return { prisma, queue, organizer, svc: new ContestJudgingService(prisma as never, queue as never, organizer as never) };
}
const user: Acc = { role: 'utilisateur', verified: false, deletedAt: null };
const pub = { organizerId: 'ed1', publishedAt: new Date() };

describe('ContestJudgingService (AD-9)', () => {
  it('the staff endpoints are admin + maintainer only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminContestsController)).toEqual(['admin', 'maintainer']);
  });

  it('a regular user with no reviewer row gets the same 404 as an unknown contest', async () => {
    await expect(setup(pub, user).svc.actorFor('u1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup(null, user).svc.actorFor('u1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('an appointed reviewer judges that contest, whatever their role, and only once it is published', async () => {
    expect(await setup(pub, user, { id: 'r' }).svc.actorFor('u1', 'c1')).toEqual({ accountId: 'u1', organizerId: 'ed1' });
    await expect(setup({ organizerId: 'ed1', publishedAt: null }, user, { id: 'r' }).svc.actorFor('u1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a reviewer cannot appoint reviewers (creator or admin only)', async () => {
    await expect(setup(pub, user, { id: 'r' }).svc.actorFor('u1', 'c1', true)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('owner needs to be a verified editor; staff always judge; maintainer manages platform contests only', async () => {
    await expect(setup(pub, { role: 'editor', verified: false, deletedAt: null }).svc.actorFor('ed1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
    expect(await setup(pub, { role: 'editor', verified: true, deletedAt: null }).svc.actorFor('ed1', 'c1', true)).toEqual({ accountId: 'ed1', organizerId: 'ed1' });
    const maint: Acc = { role: 'maintainer', verified: false, deletedAt: null };
    await expect(setup(pub, maint).svc.actorFor('m1', 'c1', true)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await setup({ organizerId: null, publishedAt: null }, maint).svc.actorFor('m1', 'c1', true)).toEqual({ accountId: 'm1', organizerId: null });
    expect(await setup(pub, { role: 'admin', verified: false, deletedAt: null }).svc.actorFor('a1', 'c1', true)).toEqual({ accountId: 'a1', organizerId: 'ed1' });
  });

  it('appointing is audited and notifies the reviewer; a duplicate is a 409', async () => {
    const { svc, prisma, queue } = setup(pub, { role: 'admin', verified: false, deletedAt: null });
    await svc.addReviewer('a1', 'c1', 't1');
    expect(prisma.contestReviewer.create).toHaveBeenCalledWith({ data: { contestId: 'c1', accountId: 't1', addedById: 'a1' } });
    expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'a1', action: 'reviewer-add', detail: { accountId: 't1' } });
    expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 't1' }), expect.anything());
    prisma.contestReviewer.create.mockRejectedValue({ code: 'P2002' });
    await expect(svc.addReviewer('a1', 'c1', 't1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('removing is audited and never touches the scores already given', async () => {
    const { svc, prisma } = setup(pub, { role: 'admin', verified: false, deletedAt: null });
    await svc.removeReviewer('a1', 'c1', 't1');
    expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ action: 'reviewer-remove' });
    expect(prisma.contestEntryScore).not.toHaveProperty('deleteMany');
  });

  it('publish is for platform contests only; an editor contest is published by its organization', async () => {
    const { svc, organizer, prisma } = setup(pub, null);
    prisma.contest.findUnique.mockResolvedValue({ organizerId: 'ed1', organizer: null });
    await expect(svc.setStatus('a1', 'c1', 'publish')).rejects.toBeInstanceOf(ConflictException);
    expect(organizer.publish).not.toHaveBeenCalled();
    await svc.setStatus('a1', 'c1', 'close');
    expect(organizer.close).toHaveBeenCalledWith({ accountId: 'a1', organizerId: 'ed1' }, 'c1');
  });
});
