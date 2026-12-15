import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { RIGHTS_DEFAULT_CLAUSES } from '@encre-et-plume/shared';
import { RightsService } from './rights.service';
import { formerMustConsent, rightsAllow, rightsStatus } from './rights';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * CS-11 « Droits & licence »: append-only versions, consents bound to a version, server-side gates. Rights-holders are
 * the current members AND the former co-authors (a credited contribution keeps its rights, CPI L113-3), an erased
 * account excepted. The mocked Prisma below is a tiny in-memory store so a write is seen by the re-read that follows.
 */

const RETIRED = new Date('2026-11-01T10:00:00Z');
const creator = (accountId: string, name: string, groupRole = 'member', retiredAt: Date | null = null) => ({ accountId, groupRole, retiredAt, account: { displayName: name, avatar: null } });
const LEAD = creator('acc-lead', 'Mira Ito', 'leader');
const YUKI = creator('acc-yuki', 'Yuki Moreau');
const LEA = creator('acc-lea', 'Léa Martin', 'member', RETIRED); // a former co-author
const project = (creators = [LEAD, YUKI], o: Record<string, unknown> = {}) => ({
  id: 'proj-1', slug: 'lames-de-brume', title: 'Lames de brume', ownerId: 'acc-lead', visibility: 'prive', workId: 'work-1', deletedAt: null, work: { creators }, ...o,
});
const ALL = { ...RIGHTS_DEFAULT_CLAUSES };
const agreement = (version: number, consents: string[] = [], o: Record<string, unknown> = {}) => ({
  id: `ag-${version}`, workId: 'work-1', version, ownershipModel: 'equal', soleOwnerId: null, soleOwner: null,
  clauses: { ...ALL }, notes: null, createdAt: new Date('2026-12-01T10:00:00Z'), createdBy: { displayName: 'Mira Ito' },
  consents: consents.map((accountId) => ({ accountId, acceptedAt: new Date('2026-12-02T10:00:00Z') })), ...o,
});
const terms = { ownershipModel: 'equal' as const, clauses: { ...ALL }, notes: null };
/** A former co-author's last accepted terms, as rightsConsent.findMany returns them. */
const accepted = (accountId: string, o: Record<string, unknown> = {}) => ({ accountId, agreement: { workId: 'work-1', ownershipModel: 'equal', soleOwnerId: null, clauses: { ...ALL }, notes: null, ...o } });

function build(p: any = project(), latest: any = null, opts: { formerConsents?: unknown[]; optOuts?: string[]; erased?: { accountId: string; retiredAt: Date | null }[] } = {}) {
  const versions: any[] = latest ? [latest] : [];
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    project: { findUnique: jest.fn().mockResolvedValue(p) },
    // The live rights-holders (the project's creators), or the erased ones when the query asks for them.
    workCreator: {
      findMany: jest.fn(async (q: any) =>
        q?.where?.account?.deletedAt?.not === null
          ? (opts.erased ?? []).map((c) => ({ workId: 'work-1', ...c }))
          : (p?.work?.creators ?? []).map((c: any) => ({ workId: 'work-1', accountId: c.accountId, retiredAt: c.retiredAt })),
      ),
    },
    rightsAgreement: {
      findMany: jest.fn(async () => [...versions].sort((a, b) => b.version - a.version)),
      create: jest.fn(async ({ data }: any) => {
        const row = { ...data, id: 'ag-new', consents: [], soleOwner: null, createdBy: { displayName: 'Mira Ito' }, createdAt: new Date() };
        versions.push(row);
        return { id: row.id };
      }),
      findUnique: jest.fn(),
    },
    rightsConsent: {
      create: jest.fn(async ({ data }: any) => versions.find((v) => v.id === data.agreementId)?.consents.push({ accountId: data.accountId, acceptedAt: new Date() })),
      findMany: jest.fn().mockResolvedValue(opts.formerConsents ?? []),
    },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Mira Ito' }) },
    groupEvent: { create: jest.fn() },
    work: { update: jest.fn() },
    chapter: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $queryRaw: jest.fn().mockResolvedValue([{ rightsOptOuts: opts.optOuts ?? [] }]), // the Work row lock
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  const queue = { enqueue: jest.fn() };
  return { prisma, queue, versions, svc: new RightsService(prisma as unknown as PrismaService, queue as never) };
}

describe('rightsStatus / rightsAllow', () => {
  it('a work with one rights-holder never waits; otherwise every CURRENT member must have accepted the LATEST version', async () => {
    expect((await rightsStatus(build(project([LEAD])).prisma as never, 'work-1')).pending).toEqual([]);
    expect((await rightsStatus(build().prisma as never, 'work-1')).pending).toEqual(['acc-lead', 'acc-yuki']);
    const half = build(project(), agreement(2, ['acc-lead']));
    expect((await rightsStatus(half.prisma as never, 'work-1')).pending).toEqual(['acc-yuki']);
    // Rights-holders: every credit, current or former, an erased account excepted.
    expect(half.prisma.workCreator.findMany.mock.calls[0][0].where).toEqual({ workId: { in: ['work-1'] }, account: { deletedAt: null } });
  });

  it('a pre-CS-11 group work with a departed member: still publishable under the defaults; a change away from them needs the former co-author', async () => {
    // The owner alone in the group, a former co-author credited: not solo (two rights-holders), but with no agreement
    // the work is under the defaults, the state the former contributed under: nothing waits on them.
    const s = await rightsStatus(build(project([LEAD, LEA])).prisma as never, 'work-1');
    expect(s.solo).toBe(false);
    expect(s.pending).toEqual([]);
    // Terms equal to the defaults, accepted by the owner: the former's consent is not needed.
    const defaults = await rightsStatus(build(project([LEAD, LEA]), agreement(1, ['acc-lead'])).prisma as never, 'work-1');
    expect(defaults.pending).toEqual([]);
    expect(defaults.notRequired).toEqual(['acc-lea']);
    // Away from the defaults (sole owner, a withdrawn clause, précisions): the former must consent.
    for (const o of [{ ownershipModel: 'sole', soleOwnerId: 'acc-lead' }, { clauses: { ...ALL, concours: false } }, { notes: 'Partage révisé' }]) {
      expect((await rightsStatus(build(project([LEAD, LEA]), agreement(1, ['acc-lead'], o)).prisma as never, 'work-1')).pending).toEqual(['acc-lea']);
    }
    // Two current members and no agreement: they must still agree on terms.
    expect((await rightsStatus(build(project([LEAD, YUKI, LEA])).prisma as never, 'work-1')).pending).toEqual(['acc-lead', 'acc-yuki']);
  });

  it('a former co-author is a rights-holder: they must consent unless the terms only grant more than their baseline', async () => {
    const v2 = agreement(2, ['acc-lead'], { clauses: { ...ALL, concours: false } });
    // Never accepted anything: the baseline is the defaults, and v2 withdraws concours from them → required.
    expect((await rightsStatus(build(project([LEAD, LEA]), v2).prisma as never, 'work-1')).pending).toEqual(['acc-lea']);
    // Accepted the same terms before → v2 only grants (nothing withdrawn, same ownership and précisions) → not required.
    const same = await rightsStatus(build(project([LEAD, LEA]), agreement(2, ['acc-lead']), { formerConsents: [accepted('acc-lea', { clauses: { ...ALL, concours: false } })] }).prisma as never, 'work-1');
    expect(same.pending).toEqual([]);
    expect(same.notRequired).toEqual(['acc-lea']);
    // v2 withdraws a clause they had granted → required.
    const withdrawn = agreement(2, ['acc-lead'], { clauses: { ...ALL, concours: false } });
    expect((await rightsStatus(build(project([LEAD, LEA]), withdrawn, { formerConsents: [accepted('acc-lea')] }).prisma as never, 'work-1')).pending).toEqual(['acc-lea']);
  });

  it('formerMustConsent: ownership, sole owner, précisions or a withdrawn clause need them; a grant does not', () => {
    const before = { ownershipModel: 'equal' as const, soleOwnerId: null, clauses: { ...ALL, concours: false }, notes: null };
    // Never accepted: compared with the no-agreement defaults (all clauses, equal shares, no précisions).
    expect(formerMustConsent(undefined, before)).toBe(true);
    expect(formerMustConsent(undefined, { ...before, clauses: ALL })).toBe(false);
    expect(formerMustConsent(before, { ...before, clauses: ALL })).toBe(false);
    expect(formerMustConsent(before, { ...before, ownershipModel: 'sole', soleOwnerId: 'acc-lead' })).toBe(true);
    expect(formerMustConsent({ ...before, ownershipModel: 'sole', soleOwnerId: 'a' }, { ...before, ownershipModel: 'sole', soleOwnerId: 'b' })).toBe(true);
    expect(formerMustConsent(before, { ...before, notes: 'Autre partage' })).toBe(true);
    expect(formerMustConsent({ ...before, clauses: ALL }, before)).toBe(true);
  });

  it('a clause holds only on a complete agreement that grants it (a single rights-holder decides alone)', async () => {
    expect(await rightsAllow(build(project([LEAD])).prisma as never, 'work-1', 'concours')).toBe(true);
    expect(await rightsAllow(build().prisma as never, 'work-1', 'concours')).toBe(false);
    expect(await rightsAllow(build(project(), agreement(1, ['acc-lead', 'acc-yuki'])).prisma as never, 'work-1', 'concours')).toBe(true);
    const refused = agreement(1, ['acc-lead', 'acc-yuki'], { clauses: { ...ALL, concours: false } });
    expect(await rightsAllow(build(project(), refused).prisma as never, 'work-1', 'concours')).toBe(false);
  });
});

describe('RightsService', () => {
  it('reads: rights-holders only (unknown and private answer 404, a public project 403); per-holder status', async () => {
    await expect(build(null).svc.get('acc-lead', 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(build().svc.get('acc-out', 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(build(project(undefined, { visibility: 'public' })).svc.get('acc-out', 'x')).rejects.toBeInstanceOf(ForbiddenException);

    // v3 withdraws concours from the defaults Léa contributed under: her consent is required.
    const r = await build(project([LEAD, YUKI, LEA]), agreement(3, ['acc-lead'], { clauses: { ...ALL, concours: false } })).svc.get('acc-yuki', 'x');
    expect(r.agreement).toMatchObject({ version: 3, ownershipModel: 'equal', updatedBy: 'Mira Ito' });
    expect(r.members).toEqual([
      expect.objectContaining({ accountId: 'acc-lead', acceptedAt: '2026-12-02T10:00:00.000Z', former: false, required: true }),
      expect.objectContaining({ accountId: 'acc-yuki', acceptedAt: null, former: false, required: true }),
      expect.objectContaining({ accountId: 'acc-lea', acceptedAt: null, former: true, required: true }),
    ]);
    expect(r).toMatchObject({ solo: false, complete: false, viewer: { canEdit: false, accepted: false, former: false } });
  });

  it('CS-11 (owner 2026-12-15): an erased co-author stays a listed part owner, « Utilisateur supprimé », never asked to consent', async () => {
    const gone = { accountId: 'acc-gone', retiredAt: RETIRED };
    // Their consent, given before the erasure, stays on the record; nothing waits on them.
    const kept = await build(project([LEAD, YUKI]), agreement(2, ['acc-lead', 'acc-yuki', 'acc-gone']), { erased: [gone] }).svc.get('acc-yuki', 'x');
    expect(kept.members.map((m) => m.accountId)).toEqual(['acc-lead', 'acc-yuki', 'acc-gone']);
    expect(kept.members[2]).toEqual({ accountId: 'acc-gone', name: 'Utilisateur supprimé', avatar: null, acceptedAt: '2026-12-02T10:00:00.000Z', former: true, required: false, erased: true });
    expect(kept.complete).toBe(true);
    // A version written after the erasure: they are listed, not asked.
    const next = await build(project([LEAD, YUKI]), agreement(3, ['acc-lead']), { erased: [gone] }).svc.get('acc-yuki', 'x');
    expect(next.members[2]).toMatchObject({ acceptedAt: null, required: false, erased: true });
    expect(next).toMatchObject({ complete: false, solo: false });
    // One live rights-holder left: solo for consent (they decide alone), the erased part still listed.
    const alone = await build(project([LEAD]), agreement(3, []), { erased: [gone] }).svc.get('acc-lead', 'x');
    expect(alone).toMatchObject({ solo: true, complete: true });
    expect(alone.members.map((m) => [m.accountId, m.erased ?? false])).toEqual([['acc-lead', false], ['acc-gone', true]]);
  });

  it('a former co-author keeps read access (and the consent) but never edits', async () => {
    const { svc } = build(project([LEAD, YUKI, LEA]), agreement(2, ['acc-lead', 'acc-yuki']));
    expect((await svc.get('acc-lea', 'x')).viewer).toEqual({ canEdit: false, accepted: false, former: true });
    await expect(svc.update('acc-lea', 'x', terms)).rejects.toBeInstanceOf(ForbiddenException);
    await svc.consent('acc-lea', 'x', { version: 2 });
  });

  it('only the group leadership edits the terms', async () => {
    await expect(build().svc.update('acc-yuki', 'x', terms)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a change is a NEW version (consents reset), audited before → after, and every other rights-holder (former included) is asked', async () => {
    const { svc, prisma, queue } = build(project([LEAD, YUKI, LEA]), agreement(2, ['acc-lead', 'acc-yuki']));
    await svc.update('acc-lead', 'x', { ...terms, clauses: { ...ALL, concours: false }, notes: 'Nouveau partage' });
    expect(prisma.rightsAgreement.create.mock.calls[0][0].data).toMatchObject({ workId: 'work-1', version: 3, ownershipModel: 'equal', soleOwnerId: null, createdById: 'acc-lead' });
    expect(prisma.rightsConsent.create).not.toHaveBeenCalled();
    expect(prisma.groupEvent.create.mock.calls[0][0].data).toMatchObject({
      workId: 'work-1', projectId: 'proj-1', actorId: 'acc-lead', kind: 'rights_changed',
      before: { version: 2, ownershipModel: 'equal', soleOwnerId: null, clauses: ALL },
      after: { version: 3, ownershipModel: 'equal', soleOwnerId: null, clauses: { ...ALL, concours: false }, notesChanged: true },
    });
    expect(queue.enqueue.mock.calls.map((c: any[]) => [c[1], c[2].recipientId])).toEqual([['rights-consent', 'acc-yuki'], ['rights-consent', 'acc-lea']]);
    expect(queue.enqueue.mock.calls[0]).toEqual([
      'notifications-fanout', 'rights-consent', expect.objectContaining({ recipientId: 'acc-yuki', type: 'project_activity', refId: 'ag-new' }), { idempotencyKey: 'rights-ag-new-acc-yuki' },
    ]);
    // The withdrawn clauses are re-synced in the same transaction, under the Work row lock.
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it('a former co-author whose consent the new terms do not need is informed, not asked', async () => {
    const { svc, queue } = build(project([LEAD, YUKI, LEA]), agreement(2, ['acc-lead', 'acc-yuki'], { clauses: { ...ALL, concours: false } }), {
      formerConsents: [accepted('acc-lea', { clauses: { ...ALL, concours: false } })],
    });
    await svc.update('acc-lead', 'x', terms); // grants concours back: more than Léa accepted, nothing less
    const sent = Object.fromEntries(queue.enqueue.mock.calls.map((c: any[]) => [c[2].recipientId, [c[1], c[2].message]]));
    expect(sent['acc-yuki']).toEqual(['rights-consent', expect.stringContaining('votre accord est demandé')]);
    expect(sent['acc-lea']).toEqual(['rights-notice', expect.stringContaining("votre accord n'est pas nécessaire")]);
    expect(sent['acc-lea'][1]).not.toContain('votre accord est demandé');
  });

  it('saving the same terms writes nothing (no consent is reset for nothing)', async () => {
    const { svc, prisma } = build(project(), agreement(2, ['acc-lead']));
    await svc.update('acc-lead', 'x', terms);
    expect(prisma.rightsAgreement.create).not.toHaveBeenCalled();
  });

  it('validates: publication is never withdrawn, a sole owner is a current member, notes are capped', async () => {
    const { svc } = build(project([LEAD, YUKI, LEA]));
    await expect(svc.update('acc-lead', 'x', { ...terms, clauses: { ...ALL, publication: false } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('acc-lead', 'x', { ...terms, ownershipModel: 'sole' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('acc-lead', 'x', { ...terms, ownershipModel: 'sole', soleOwnerId: 'acc-out' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('acc-lead', 'x', { ...terms, ownershipModel: 'sole', soleOwnerId: 'acc-lea' })).rejects.toBeInstanceOf(BadRequestException);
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

  it('the version history is paged newest first, and a former co-author reads it', async () => {
    const { svc, prisma } = build(project([LEAD, LEA]));
    const v = (n: number) => ({ ...agreement(n, ['acc-lead']), consents: [{ acceptedAt: new Date('2026-12-02T10:00:00Z'), account: { displayName: 'Mira Ito' } }] });
    prisma.rightsAgreement.findMany.mockResolvedValue(Array.from({ length: 11 }, (_, i) => v(12 - i)));
    const page = await svc.versions('acc-lea', 'x');
    expect(prisma.rightsAgreement.findMany.mock.calls.at(-1)[0]).toMatchObject({ where: { workId: 'work-1' }, orderBy: { version: 'desc' }, take: 11 });
    expect(page.items.map((i) => i.version)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(page.items[0]!.consents).toEqual([{ name: 'Mira Ito', acceptedAt: '2026-12-02T10:00:00.000Z' }]);
    expect(page.nextBefore).toBe(3);
    await svc.versions('acc-lea', 'x', 3);
    expect(prisma.rightsAgreement.findMany.mock.calls.at(-1)[0].where).toEqual({ workId: 'work-1', version: { lt: 3 } });
    await expect(svc.versions('acc-out', 'x')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CS-11: the withdrawn clauses every surface filters on (Work.rightsOptOuts)', () => {
  it('an opt-out applies as soon as it is written; lifting one waits for every consent; one rights-holder decides alone', async () => {
    const { svc, prisma } = build(project(), agreement(2, ['acc-lead', 'acc-yuki']), { optOuts: ['promotion'] });
    await svc.update('acc-lead', 'x', { ...terms, clauses: { ...ALL, concours: false } });
    // promotion is granted again by the new terms, but nobody accepted them yet: it stays withdrawn.
    expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { rightsOptOuts: ['promotion', 'concours'] } });

    const solo = build(project([LEAD]), agreement(1, []), { optOuts: ['promotion'] });
    await solo.svc.update('acc-lead', 'x', { ...terms, clauses: { ...ALL, concours: false } });
    expect(solo.prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { rightsOptOuts: ['concours'] } });
  });

  it('the consent that completes the agreement makes its clauses the ones in force, and lifts the held releases', async () => {
    const latest = () => agreement(3, ['acc-lead'], { clauses: { ...ALL, concours: false } });
    const done = build(project(), latest(), { optOuts: ['promotion', 'concours'] });
    await done.svc.consent('acc-yuki', 'x', { version: 3 });
    expect(done.prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { rightsOptOuts: ['concours'] } });
    expect(done.prisma.chapter.updateMany).toHaveBeenCalledWith({ where: { workId: 'work-1', status: 'scheduled', rightsHeldAt: { not: null } }, data: { rightsHeldAt: null } });

    // A former co-author whose consent v3 needs (it withdraws concours, which they had granted) keeps it pending.
    const half = build(project([LEAD, YUKI, LEA]), latest(), { optOuts: ['promotion', 'concours'], formerConsents: [accepted('acc-lea')] });
    await half.svc.consent('acc-yuki', 'x', { version: 3 });
    expect(half.prisma.work.update).not.toHaveBeenCalled();
    expect(half.prisma.chapter.updateMany).not.toHaveBeenCalled();
  });
});

describe('CS-11: the notification deep link (GET /rights/:id/location)', () => {
  it('resolves an agreement to its project for a rights-holder: the Studio for a member, the standalone page for a former co-author', async () => {
    const { svc, prisma } = build();
    prisma.rightsAgreement.findUnique.mockResolvedValue({ work: { project: project([LEAD, YUKI, LEA]) } });
    await expect(svc.location('acc-yuki', 'ag-2')).resolves.toEqual({ projectSlug: 'lames-de-brume', member: true });
    await expect(svc.location('acc-lea', 'ag-2')).resolves.toEqual({ projectSlug: 'lames-de-brume', member: false });
    await expect(svc.location('acc-out', 'ag-2')).rejects.toBeInstanceOf(NotFoundException);
    prisma.rightsAgreement.findUnique.mockResolvedValue(null);
    await expect(svc.location('acc-yuki', 'ag-x')).rejects.toBeInstanceOf(NotFoundException);
  });
});
