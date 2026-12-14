import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { RIGHTS_DEFAULT_CLAUSES } from '@encre-et-plume/shared';
import { RightsService } from './rights.service';
import { rightsAllow, rightsStatus } from './rights';
import type { PrismaService } from '../prisma/prisma.service';

/** CS-11 « Droits & licence »: append-only versions, per-member consents bound to a version, server-side gates. */

const creator = (accountId: string, name: string, groupRole = 'member') => ({ accountId, groupRole, account: { displayName: name, avatar: null } });
const LEAD = creator('acc-lead', 'Mira Ito', 'leader');
const YUKI = creator('acc-yuki', 'Yuki Moreau');
const project = (creators = [LEAD, YUKI], o: Record<string, unknown> = {}) => ({
  id: 'proj-1', title: 'Lames de brume', ownerId: 'acc-lead', visibility: 'prive', workId: 'work-1', deletedAt: null, work: { creators }, ...o,
});
const agreement = (version: number, consents: string[] = [], o: Record<string, unknown> = {}) => ({
  id: `ag-${version}`, workId: 'work-1', version, ownershipModel: 'equal', soleOwnerId: null, soleOwner: null,
  clauses: { ...RIGHTS_DEFAULT_CLAUSES }, notes: null, createdAt: new Date('2026-12-01T10:00:00Z'), createdBy: { displayName: 'Mira Ito' },
  consents: consents.map((accountId) => ({ accountId, acceptedAt: new Date('2026-12-02T10:00:00Z') })), ...o,
});
const terms = { ownershipModel: 'equal' as const, clauses: { ...RIGHTS_DEFAULT_CLAUSES }, notes: null };

function build(p: unknown = project(), latest: unknown = null) {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    project: { findUnique: jest.fn().mockResolvedValue(p) },
    workCreator: { findMany: jest.fn(async () => ((p as any)?.work?.creators ?? []).map((c: any) => ({ accountId: c.accountId }))) },
    rightsAgreement: { findFirst: jest.fn().mockResolvedValue(latest), create: jest.fn().mockResolvedValue({ id: 'ag-new', version: 1 }) },
    rightsConsent: { create: jest.fn() },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Mira Ito' }) },
    groupEvent: { create: jest.fn() },
    work: { findUnique: jest.fn().mockResolvedValue({ rightsOptOuts: [] }), update: jest.fn() },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  const queue = { enqueue: jest.fn() };
  return { prisma, queue, svc: new RightsService(prisma as unknown as PrismaService, queue as never) };
}

describe('rightsStatus / rightsAllow', () => {
  it('a solo work never waits; otherwise every CURRENT member must have accepted the LATEST version', async () => {
    const solo = build(project([LEAD]));
    expect((await rightsStatus(solo.prisma as never, 'work-1')).pending).toEqual([]);

    const unset = build();
    expect((await rightsStatus(unset.prisma as never, 'work-1')).pending).toEqual(['acc-lead', 'acc-yuki']);

    const half = build(project(), agreement(2, ['acc-lead']));
    expect((await rightsStatus(half.prisma as never, 'work-1')).pending).toEqual(['acc-yuki']);
    expect(half.prisma.rightsAgreement.findFirst.mock.calls[0][0]).toMatchObject({ where: { workId: 'work-1' }, orderBy: { version: 'desc' } });
    expect(half.prisma.workCreator.findMany.mock.calls[0][0].where).toEqual({ workId: 'work-1', retiredAt: null });
  });

  it('a clause holds only on a complete agreement that grants it (a solo work decides alone)', async () => {
    expect(await rightsAllow(build(project([LEAD])).prisma as never, 'work-1', 'concours')).toBe(true);
    expect(await rightsAllow(build().prisma as never, 'work-1', 'concours')).toBe(false);
    expect(await rightsAllow(build(project(), agreement(1, ['acc-lead', 'acc-yuki'])).prisma as never, 'work-1', 'concours')).toBe(true);
    const refused = agreement(1, ['acc-lead', 'acc-yuki'], { clauses: { ...RIGHTS_DEFAULT_CLAUSES, concours: false } });
    expect(await rightsAllow(build(project(), refused).prisma as never, 'work-1', 'concours')).toBe(false);
  });
});

describe('RightsService', () => {
  it('reads: members only (unknown and private answer 404, a public project 403); per-member status', async () => {
    await expect(build(null).svc.get('acc-lead', 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(build().svc.get('acc-out', 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(build(project(undefined, { visibility: 'public' })).svc.get('acc-out', 'x')).rejects.toBeInstanceOf(ForbiddenException);

    const r = await build(project(), agreement(3, ['acc-lead'])).svc.get('acc-yuki', 'x');
    expect(r.agreement).toMatchObject({ version: 3, ownershipModel: 'equal', updatedBy: 'Mira Ito' });
    expect(r.members).toEqual([
      expect.objectContaining({ accountId: 'acc-lead', acceptedAt: '2026-12-02T10:00:00.000Z' }),
      expect.objectContaining({ accountId: 'acc-yuki', acceptedAt: null }),
    ]);
    expect(r).toMatchObject({ solo: false, complete: false, viewer: { canEdit: false, accepted: false } });
  });

  it('only the group leadership edits the terms', async () => {
    await expect(build().svc.update('acc-yuki', 'x', terms)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a change is a NEW version (consents reset), audited for the whole group, and asks each other member to consent', async () => {
    const { svc, prisma, queue } = build(project(), agreement(2, ['acc-lead', 'acc-yuki']));
    await svc.update('acc-lead', 'x', { ...terms, clauses: { ...RIGHTS_DEFAULT_CLAUSES, concours: false } });
    expect(prisma.rightsAgreement.create.mock.calls[0][0].data).toMatchObject({ workId: 'work-1', version: 3, ownershipModel: 'equal', soleOwnerId: null, createdById: 'acc-lead' });
    expect(prisma.rightsConsent.create).not.toHaveBeenCalled();
    expect(prisma.groupEvent.create.mock.calls[0][0].data).toMatchObject({ workId: 'work-1', projectId: 'proj-1', actorId: 'acc-lead', kind: 'rights_changed', after: expect.objectContaining({ version: 3 }) });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    expect(queue.enqueue.mock.calls[0]).toEqual([
      'notifications-fanout', 'rights-consent', expect.objectContaining({ recipientId: 'acc-yuki', type: 'project_activity', refId: 'ag-new' }), { idempotencyKey: 'rights-ag-new-acc-yuki' },
    ]);
  });

  it('saving the same terms writes nothing (no consent is reset for nothing)', async () => {
    const { svc, prisma } = build(project(), agreement(2, ['acc-lead']));
    await svc.update('acc-lead', 'x', terms);
    expect(prisma.rightsAgreement.create).not.toHaveBeenCalled();
  });

  it('validates: publication is never withdrawn, a sole owner is a current member, notes are capped', async () => {
    const { svc } = build();
    await expect(svc.update('acc-lead', 'x', { ...terms, clauses: { ...RIGHTS_DEFAULT_CLAUSES, publication: false } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('acc-lead', 'x', { ...terms, ownershipModel: 'sole' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('acc-lead', 'x', { ...terms, ownershipModel: 'sole', soleOwnerId: 'acc-out' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('acc-lead', 'x', { ...terms, ownershipModel: 'nope' as never })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('acc-lead', 'x', { ...terms, notes: 'x'.repeat(2001) })).rejects.toBeInstanceOf(BadRequestException);
    const ok = build();
    await ok.svc.update('acc-lead', 'x', { ...terms, ownershipModel: 'sole', soleOwnerId: 'acc-yuki', notes: '  Le scénario reste à Mira.  ' });
    expect(ok.prisma.rightsAgreement.create.mock.calls[0][0].data).toMatchObject({ version: 1, soleOwnerId: 'acc-yuki', notes: 'Le scénario reste à Mira.' });
  });

  it('consent is strictly self, for the version read: a stale version is a 409, a second accept changes nothing', async () => {
    await expect(build(project(), agreement(2)).svc.consent('acc-out', 'x', { version: 2 })).rejects.toBeInstanceOf(NotFoundException);
    await expect(build(project(), null).svc.consent('acc-yuki', 'x', { version: 1 })).rejects.toBeInstanceOf(ConflictException);
    await expect(build(project(), agreement(3)).svc.consent('acc-yuki', 'x', { version: 2 })).rejects.toBeInstanceOf(ConflictException);

    const { svc, prisma } = build(project(), agreement(3, ['acc-lead']));
    await svc.consent('acc-yuki', 'x', { version: 3 });
    expect(prisma.rightsConsent.create.mock.calls[0][0].data).toEqual({ agreementId: 'ag-3', accountId: 'acc-yuki', agreementVersion: 3 });
    expect(prisma.groupEvent.create.mock.calls[0][0].data).toMatchObject({ actorId: 'acc-yuki', subjectId: 'acc-yuki', kind: 'rights_consented', after: { version: 3 } });

    const again = build(project(), agreement(3, ['acc-yuki']));
    await again.svc.consent('acc-yuki', 'x', { version: 3 });
    expect(again.prisma.rightsConsent.create).not.toHaveBeenCalled();
  });
});

describe('CS-11: the withdrawn clauses every surface filters on (Work.rightsOptOuts)', () => {
  it('an opt-out applies as soon as it is written; lifting one waits for every consent', async () => {
    const { svc, prisma } = build(project(), agreement(2, ['acc-lead', 'acc-yuki']));
    prisma.work.findUnique.mockResolvedValue({ rightsOptOuts: ['promotion'] });
    await svc.update('acc-lead', 'x', { ...terms, clauses: { ...RIGHTS_DEFAULT_CLAUSES, concours: false } });
    // promotion is granted again by the new terms, but nobody accepted them yet: it stays withdrawn.
    expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { rightsOptOuts: ['promotion', 'concours'] } });
 
    // A solo owner decides alone: their new terms apply as written.
    const solo = build(project([LEAD]), agreement(1, []));
    solo.prisma.work.findUnique.mockResolvedValue({ rightsOptOuts: ['promotion'] });
    await solo.svc.update('acc-lead', 'x', { ...terms, clauses: { ...RIGHTS_DEFAULT_CLAUSES, concours: false } });
    expect(solo.prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { rightsOptOuts: ['concours'] } });
  });

  it('the consent that completes the agreement makes its clauses the ones in force', async () => {
    const latest = agreement(3, ['acc-lead'], { clauses: { ...RIGHTS_DEFAULT_CLAUSES, concours: false } });
    const done = build(project(), latest);
    await done.svc.consent('acc-yuki', 'x', { version: 3 });
    expect(done.prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { rightsOptOuts: ['concours'] } });

    const half = build(project([LEAD, YUKI, creator('acc-léa', 'Léa Martin')]), latest);
    await half.svc.consent('acc-yuki', 'x', { version: 3 });
    expect(half.prisma.work.update).not.toHaveBeenCalled();
  });
});

describe('CS-11: the notification deep link (GET /rights/:id/location)', () => {
  it("resolves an agreement to its project's slug for a current member only", async () => {
    const { svc, prisma } = build();
    prisma.rightsAgreement.findUnique = jest.fn().mockResolvedValue({ work: { project: { slug: 'lames-de-brume', ...project() } } });
    await expect(svc.location('acc-yuki', 'ag-2')).resolves.toEqual({ projectSlug: 'lames-de-brume' });
    await expect(svc.location('acc-out', 'ag-2')).rejects.toBeInstanceOf(NotFoundException);
    prisma.rightsAgreement.findUnique.mockResolvedValue(null);
    await expect(svc.location('acc-yuki', 'ag-x')).rejects.toBeInstanceOf(NotFoundException);
  });
});
