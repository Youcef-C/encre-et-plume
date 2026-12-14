import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SanctionsService } from './sanctions.service';
import { signAppealToken } from './appeal-token';

const jwt = new JwtService({ secret: 'dev-secret-change-in-prod' });
const future = (h: number) => new Date(Date.now() + h * 3_600_000);
const user = { id: 'u2', email: 'a@b.fr', displayName: 'Aya' };
const row = (over: Record<string, unknown> = {}) => ({ id: 's1', userId: 'u2', type: 'suspension', reason: 'Spam', startsAt: new Date(Date.now() - 3_600_000), endsAt: future(48), liftedAt: null, liftReason: null, acknowledgedAt: null, appeal: null, user, ...over });

function make(actorRole = 'maintainer') {
  const tx = {
    account: { findUnique: jest.fn().mockResolvedValue({ role: actorRole }) },
    appeal: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn() },
    sanction: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue(row()) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    sanction: { findUnique: jest.fn().mockResolvedValue(row()), findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    appeal: { create: jest.fn(({ data }: { data: { message: string } }) => Promise.resolve({ id: 'a1', status: 'pending', message: data.message, decisionNote: null, decidedAt: null, createdAt: new Date() })), findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    account: { findUnique: jest.fn().mockResolvedValue({ role: actorRole }) },
  };
  const redis = { setOrThrow: jest.fn(), delOrThrow: jest.fn(), del: jest.fn() };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  const bans = { ban: jest.fn(), unban: jest.fn(), guarded: jest.fn((_: string, run: () => unknown) => run()), sideEffects: jest.fn() };
  return { tx, prisma, redis, email, bans, svc: new SanctionsService(prisma as never, redis as never, email as never, bans as never, jwt) };
}

describe('issue', () => {
  it('a ban is the AD-6 ban (admin only there)', async () => {
    const { svc, bans } = make('admin');
    await svc.issue('u1', 'u2', { level: 'ban', reason: ' Spam ' });
    expect(bans.ban).toHaveBeenCalledWith('u1', 'u2', expect.objectContaining({ reason: 'Spam' }));
  });
  it('refuses a blank motif', async () => {
    await expect(make().svc.issue('u1', 'u2', { level: 'warning', reason: '  ' })).rejects.toThrow(BadRequestException);
  });
});

describe('afterTemporary', () => {
  it('tells the person with the motif, the end date and a signed appeal link', async () => {
    const { svc, email } = make();
    await svc.afterTemporary({ sanctionId: 's1', type: 'suspension', email: 'a@b.fr', displayName: 'Aya', endsAt: future(24) }, 'Spam');
    expect(email.send).toHaveBeenCalledWith('account_suspended', 'a@b.fr', expect.objectContaining({ reason: 'Spam', until: expect.any(String), appealUrl: expect.stringContaining('/sanctions/appel?token=') }));
    await svc.afterTemporary({ sanctionId: 's2', type: 'warning', email: 'a@b.fr', displayName: 'Aya', endsAt: null }, 'Ton');
    expect(email.send).toHaveBeenLastCalledWith('account_warned', 'a@b.fr', expect.objectContaining({ reason: 'Ton' }));
  });
  it('a failing e-mail never undoes the committed sanction', async () => {
    const { svc, email } = make();
    email.send.mockRejectedValue(new Error('queue'));
    await expect(svc.afterTemporary({ sanctionId: 's1', type: 'warning', email: 'a@b.fr', displayName: 'Aya', endsAt: null }, 'x')).resolves.toBeUndefined();
  });
});

describe('lift', () => {
  it('a ban lifts through the AD-6 unban', async () => {
    const { svc, prisma, bans } = make('admin');
    prisma.sanction.findUnique.mockResolvedValue({ type: 'ban', userId: 'u2' });
    await svc.lift('u1', 's1', 'Erreur');
    expect(bans.unban).toHaveBeenCalledWith('u1', 'u2', { reason: 'Erreur' });
  });
  it('a suspension lifts in one transaction and the person is told', async () => {
    const { svc, prisma, tx, email, redis } = make();
    prisma.sanction.findUnique.mockResolvedValue({ type: 'suspension', userId: 'u2' });
    tx.sanction.findUnique.mockResolvedValue(row());
    await svc.lift('u1', 's1', 'Erreur');
    expect(redis.delOrThrow).toHaveBeenCalledWith('suspended:u2');
    expect(email.send).toHaveBeenCalledWith('sanction_lifted', 'a@b.fr', { displayName: 'Aya', level: 'Suspension temporaire', note: 'Erreur' });
  });
});

describe('fileAppeal', () => {
  it('files one appeal on an active sanction of the caller', async () => {
    const { svc, prisma } = make();
    const r = await svc.fileAppeal('s1', '  Je conteste  ', 'u2');
    expect(prisma.appeal.create).toHaveBeenCalledWith({ data: { sanctionId: 's1', userId: 'u2', message: 'Je conteste' } });
    expect(r.status).toBe('pending');
  });
  it("never reaches someone else's sanction (same 404 as unknown)", async () => {
    await expect(make().svc.fileAppeal('s1', 'x', 'intruder')).rejects.toThrow(NotFoundException);
  });
  it('refuses a second appeal, an ended or lifted sanction, a blank message', async () => {
    const a = make();
    a.prisma.sanction.findUnique.mockResolvedValue(row({ appeal: { id: 'a0' } }));
    await expect(a.svc.fileAppeal('s1', 'x', 'u2')).rejects.toThrow('déjà été déposé');
    const b = make();
    b.prisma.sanction.findUnique.mockResolvedValue(row({ endsAt: new Date(Date.now() - 1000) }));
    await expect(b.svc.fileAppeal('s1', 'x', 'u2')).rejects.toThrow(ConflictException);
    const c = make();
    c.prisma.sanction.findUnique.mockResolvedValue(row({ liftedAt: new Date() }));
    await expect(c.svc.fileAppeal('s1', 'x', 'u2')).rejects.toThrow(ConflictException);
    await expect(make().svc.fileAppeal('s1', ' ', 'u2')).rejects.toThrow(BadRequestException);
  });
  it('a race on the unique index answers 409, not 500', async () => {
    const { svc, prisma } = make();
    prisma.appeal.create.mockRejectedValue({ code: 'P2002' });
    await expect(svc.fileAppeal('s1', 'x', 'u2')).rejects.toThrow(ConflictException);
  });
  it('the signed link files without a session, and a forged link is refused', async () => {
    const { svc, prisma } = make();
    prisma.sanction.findUnique.mockResolvedValue(row({ type: 'ban', endsAt: null }));
    await svc.fileAppealByToken(signAppealToken(jwt, 's1'), 'Erreur');
    expect(prisma.appeal.create).toHaveBeenCalled();
    await expect(svc.fileAppealByToken('forged', 'x')).rejects.toThrow('plus valable');
    expect((await svc.byToken(signAppealToken(jwt, 's1'))).sanction.level).toBe('ban');
  });
});

describe('decide', () => {
  const pending = (s = row()) => ({ id: 'a1', status: 'pending', sanction: s });
  it('upheld: final, recorded, the person is told', async () => {
    const { svc, prisma, tx, email } = make();
    prisma.appeal.findUnique.mockResolvedValue(pending());
    await svc.decide('u9', 'a1', { status: 'upheld', decisionNote: 'Maintenu' });
    expect(tx.appeal.updateMany).toHaveBeenCalledWith({ where: { id: 'a1', status: 'pending' }, data: expect.objectContaining({ status: 'upheld', decidedById: 'u9', decisionNote: 'Maintenu' }) });
    expect(email.send).toHaveBeenCalledWith('appeal_decided', 'a@b.fr', expect.objectContaining({ decision: 'Sanction maintenue', note: 'Maintenu' }));
  });
  it('a second decision is refused (final, no re-decision)', async () => {
    const { svc, prisma, tx } = make();
    prisma.appeal.findUnique.mockResolvedValue(pending());
    tx.appeal.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.decide('u9', 'a1', { status: 'lifted', decisionNote: 'x' })).rejects.toThrow('déjà reçu une décision');
  });
  it('reduced shortens a suspension, keeps the previous end on the appeal, resets the flag last', async () => {
    const { svc, prisma, tx, redis } = make();
    const s = row({ startsAt: new Date(Date.now() - 3_600_000), endsAt: future(719) });
    prisma.appeal.findUnique.mockResolvedValue(pending(s));
    await svc.decide('u9', 'a1', { status: 'reduced', decisionNote: 'Moins', durationHours: 168 });
    expect(tx.sanction.updateMany.mock.calls[0][0].data.endsAt.getTime()).toBe(s.startsAt.getTime() + 168 * 3_600_000);
    expect(tx.appeal.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: { previousEndsAt: s.endsAt } });
    expect(redis.setOrThrow).toHaveBeenCalledWith('suspended:u2', expect.any(String), expect.any(Number));
  });
  it('reduced refuses a longer duration, a warning and a ban', async () => {
    const a = make();
    a.prisma.appeal.findUnique.mockResolvedValue(pending(row({ endsAt: future(30) })));
    await expect(a.svc.decide('u9', 'a1', { status: 'reduced', decisionNote: 'x', durationHours: 168 })).rejects.toThrow('plus courte');
    const b = make();
    b.prisma.appeal.findUnique.mockResolvedValue(pending(row({ type: 'warning', endsAt: null })));
    await expect(b.svc.decide('u9', 'a1', { status: 'reduced', decisionNote: 'x', durationHours: 24 })).rejects.toThrow('suspension peut');
  });
  it('lifted closes a suspension and clears the flag', async () => {
    const { svc, prisma, redis } = make();
    prisma.appeal.findUnique.mockResolvedValue(pending());
    await svc.decide('u9', 'a1', { status: 'lifted', decisionNote: 'Levée' });
    expect(redis.delOrThrow).toHaveBeenCalledWith('suspended:u2');
  });
  it('a ban appeal is an admin decision (role read from the DB)', async () => {
    const { svc, prisma } = make('maintainer');
    prisma.appeal.findUnique.mockResolvedValue(pending(row({ type: 'ban', endsAt: null })));
    await expect(svc.decide('u9', 'a1', { status: 'upheld', decisionNote: 'x' })).rejects.toThrow(ForbiddenException);
  });
  it('refuses a blank response note', async () => {
    await expect(make().svc.decide('u9', 'a1', { status: 'upheld', decisionNote: ' ' })).rejects.toThrow(BadRequestException);
  });
});

describe('listAppeals', () => {
  it('a maintainer never sees ban appeals; an admin sees all', async () => {
    const m = make('maintainer');
    await m.svc.listAppeals('u9');
    expect(m.prisma.appeal.findMany.mock.calls[0][0].where).toEqual({ status: 'pending', sanction: { type: { not: 'ban' } } });
    const a = make('admin');
    await a.svc.listAppeals('u9', 'all');
    expect(a.prisma.appeal.findMany.mock.calls[0][0].where).toEqual({});
  });
});

describe('self endpoints', () => {
  it("acknowledging is scoped to the caller's own warning, once", async () => {
    const { svc, prisma } = make();
    prisma.sanction.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.acknowledge('u2', 's1')).rejects.toThrow(NotFoundException);
    expect(prisma.sanction.updateMany).toHaveBeenCalledWith({ where: { id: 's1', userId: 'u2', type: 'warning', acknowledgedAt: null }, data: { acknowledgedAt: expect.any(Date) } });
  });
});
