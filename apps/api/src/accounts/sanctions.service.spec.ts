import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SanctionsAdminController } from './sanctions.controller';
import { APPEALS_LIST_SPEC, SanctionsService } from './sanctions.service';
import { parseAdminListQuery } from '../admin-list/admin-list';
import { signAppealToken } from './appeal-token';

const jwt = new JwtService({ secret: 'dev-secret-change-in-prod' });
const future = (h: number) => new Date(Date.now() + h * 3_600_000);
const user = { id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya' };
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
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const gateway = { disconnectUser: jest.fn().mockResolvedValue(undefined) };
  return { tx, prisma, redis, email, bans, notifications, gateway, svc: new SanctionsService(prisma as never, redis as never, email as never, bans as never, jwt, notifications as never, gateway as never) };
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
    const { svc, email, notifications, gateway } = make();
    await svc.afterTemporary({ sanctionId: 's1', userId: 'u2', type: 'suspension', email: 'a@b.fr', displayName: 'Aya', endsAt: future(24) }, 'Spam');
    expect(gateway.disconnectUser).toHaveBeenCalledWith('u2'); // a socket joined before the suspension must re-join read-only
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'u2', type: 'sanction', refId: 's1', message: expect.stringContaining('suspendu jusqu') }));
    expect(email.send).toHaveBeenCalledWith('account_suspended', 'a@b.fr', expect.objectContaining({ reason: 'Spam', until: expect.any(String), appealUrl: expect.stringContaining('/sanctions/appel?token=') }));
    await svc.afterTemporary({ sanctionId: 's2', userId: 'u2', type: 'warning', email: 'a@b.fr', displayName: 'Aya', endsAt: null }, 'Ton');
    expect(email.send).toHaveBeenLastCalledWith('account_warned', 'a@b.fr', expect.objectContaining({ reason: 'Ton' }));
  });
  it('a failing e-mail never undoes the committed sanction', async () => {
    const { svc, email } = make();
    email.send.mockRejectedValue(new Error('queue'));
    await expect(svc.afterTemporary({ sanctionId: 's1', userId: 'u2', type: 'warning', email: 'a@b.fr', displayName: 'Aya', endsAt: null }, 'x')).resolves.toBeUndefined();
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
  it('closes the pending appeal of the lifted sanction in the same transaction (single lift and bulk alike)', async () => {
    const { svc, prisma, tx } = make('admin');
    prisma.sanction.findUnique.mockResolvedValue({ type: 'warning', userId: 'u2' });
    tx.sanction.findUnique.mockResolvedValue(row({ type: 'warning', endsAt: null }));
    await svc.lift('u1', 's1', 'Erreur');
    // `lifted` (« Sanction levée »), not `closed` (« Appel classé », kept for a sanction that ended on its own).
    expect(tx.appeal.updateMany).toHaveBeenCalledWith({ where: { sanctionId: 's1', status: 'pending' }, data: expect.objectContaining({ status: 'lifted', decisionNote: 'Erreur', decidedById: 'u1' }) });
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
  it('refuses deciding your own appeal, and a maintainer deciding one from a staff account', async () => {
    const a = make('admin');
    a.prisma.appeal.findUnique.mockResolvedValue(pending(row({ user: { ...user, id: 'u9' } }))); // the actor IS the appellant
    await expect(a.svc.decide('u9', 'a1', { status: 'lifted', decisionNote: 'x' })).rejects.toThrow('vous concerne');
    expect(a.tx.appeal.updateMany).not.toHaveBeenCalled();
    const b = make('maintainer');
    b.prisma.appeal.findUnique.mockResolvedValue(pending(row({ user: { ...user, role: 'maintainer' } })));
    await expect(b.svc.decide('u9', 'a1', { status: 'upheld', decisionNote: 'x' })).rejects.toThrow("compte de l'équipe");
  });
  it('an appeal on an already-ended suspension is « classé » (no 409 on Lever), and only that', async () => {
    const ended = row({ endsAt: new Date(Date.now() - 1000) });
    const a = make();
    a.prisma.appeal.findUnique.mockResolvedValue(pending(ended));
    await a.svc.decide('u9', 'a1', { status: 'closed', decisionNote: 'Terminée' });
    expect(a.tx.appeal.updateMany).toHaveBeenCalledWith({ where: { id: 'a1', status: 'pending' }, data: expect.objectContaining({ status: 'closed' }) });
    expect(a.email.send).toHaveBeenCalledWith('appeal_decided', 'a@b.fr', expect.objectContaining({ decision: 'Appel classé' }));
    const b = make();
    b.prisma.appeal.findUnique.mockResolvedValue(pending(ended));
    await expect(b.svc.decide('u9', 'a1', { status: 'lifted', decisionNote: 'x' })).rejects.toThrow('classez');
    const c = make();
    c.prisma.appeal.findUnique.mockResolvedValue(pending());
    await expect(c.svc.decide('u9', 'a1', { status: 'closed', decisionNote: 'x' })).rejects.toThrow('encore active');
  });
  it('a decision is notified in-app next to the e-mail', async () => {
    const { svc, prisma, notifications } = make();
    prisma.appeal.findUnique.mockResolvedValue(pending());
    await svc.decide('u9', 'a1', { status: 'upheld', decisionNote: 'Maintenu' });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'u2', type: 'sanction', message: expect.stringContaining('Sanction maintenue') }));
  });
  it('history and mine page by cursor with a next cursor', async () => {
    const { svc, prisma } = make();
    const many = Array.from({ length: 21 }, (_, i) => ({ ...row({ id: `s${i}` }), actor: null, liftedBy: null }));
    prisma.sanction.findMany.mockResolvedValue(many);
    const r = await svc.mine('u2', 'c0');
    expect(prisma.sanction.findMany).toHaveBeenCalledWith(expect.objectContaining({ cursor: { id: 'c0' }, skip: 1, take: 21 }));
    expect(r.items).toHaveLength(20);
    expect(r.nextCursor).toBe('s19');
    expect((await svc.history('u2')).nextCursor).toBe('s19');
    prisma.sanction.findMany.mockResolvedValue(many.slice(0, 3));
    expect((await svc.mine('u2')).nextCursor).toBeNull();
  });
  it('refuses a blank response note', async () => {
    await expect(make().svc.decide('u9', 'a1', { status: 'upheld', decisionNote: ' ' })).rejects.toThrow(BadRequestException);
  });
});

describe('listAppeals', () => {
  const q = (o: object = {}) => ({ ...parseAdminListQuery({}, APPEALS_LIST_SPEC), ...o });
  it('a maintainer never sees ban appeals; an admin sees all', async () => {
    const m = make('maintainer');
    await m.svc.listAppeals('u9', q());
    expect(m.prisma.appeal.findMany.mock.calls[0][0].where).toEqual({ OR: [{ userId: null }, { userId: { not: 'u9' } }], sanction: { type: { not: 'ban' } }, user: { role: { in: ['utilisateur', 'editor'] } } });
    const a = make('admin');
    await a.svc.listAppeals('u9', q());
    expect(a.prisma.appeal.findMany.mock.calls[0][0].where).toEqual({ OR: [{ userId: null }, { userId: { not: 'u9' } }] }); // never your own appeal; an erased person's (userId null) still listed
  });
  it('keeps the pending-first order by default and the visibility rule under filters', async () => {
    const m = make('maintainer');
    await m.svc.listAppeals('u9', q({ filters: { status: ['pending'], level: ['ban'] } }));
    const arg = m.prisma.appeal.findMany.mock.calls[0][0];
    expect(arg.orderBy).toEqual([{ decidedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'asc' }, { id: 'asc' }]);
    expect(arg.where.sanction).toEqual({ type: { not: 'ban' } });
    expect(arg.where.AND).toEqual([{ status: { in: ['pending'] } }, { sanction: { type: { in: ['ban'] } } }]);
  });
  it('sorts by person and refuses unknown values', async () => {
    const m = make('admin');
    await m.svc.listAppeals('u9', q({ sort: 'userName', dir: 'desc' }));
    expect(m.prisma.appeal.findMany.mock.calls[0][0].orderBy).toEqual([{ user: { displayName: 'desc' } }, { id: 'asc' }]);
    await expect(m.svc.listAppeals('u9', q({ filters: { status: ['x'] } }))).rejects.toThrow(BadRequestException);
    expect(() => parseAdminListQuery({ foo: '1' }, APPEALS_LIST_SPEC)).toThrow(BadRequestException);
  });
  it('the export applies the same visibility rule and maps the rows', async () => {
    const m = make('maintainer');
    m.prisma.appeal.findMany.mockResolvedValue([{ createdAt: new Date(0), status: 'pending', decidedAt: null, decisionNote: null, decidedBy: null, user: { displayName: 'Aya' }, sanction: { type: 'suspension', reason: 'Spam' } }]);
    const rows = await m.svc.exportAppeals('u9', q(), 0, 10);
    expect(m.prisma.appeal.findMany.mock.calls[0][0].where.sanction).toEqual({ type: { not: 'ban' } });
    expect(rows[0]).toEqual([new Date(0), 'Aya', 'Suspension temporaire', 'Spam', 'En cours d’examen', null, null, null]);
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

describe('SanctionsAdminController appeals export (AD-1)', () => {
  it('scopes the count and rows to the caller, logs and writes the header', async () => {
    const svc = { countAppeals: jest.fn().mockResolvedValue(0), exportAppeals: jest.fn() };
    const actionLog = { recordOrFail: jest.fn() };
    const out: string[] = [];
    const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
    const c = new SanctionsAdminController(svc as never, { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } as never, actionLog as never);
    await c.exportAppeals({ accountId: 'm1', headers: {} } as never, res as never, { status: 'pending' });
    expect(svc.countAppeals).toHaveBeenCalledWith('m1', expect.objectContaining({ filters: { status: ['pending'] } }));
    expect(out[0]).toBe('﻿Déposé le;Personne;Sanction;Motif de la sanction;Statut;Décidé par;Décidé le;Réponse\r\n');
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_export', metadata: { list: 'appeals', filters: { status: ['pending'] }, rows: 0 } }));
  });
});
