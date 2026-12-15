/**
 * AD-10 against a REAL Postgres: every existing audit record lands in UserActionLog through its trigger, in
 * the same transaction (a rolled-back audit leaves no log row), actor-based, with no free text copied.
 *
 * Skips when the database is unreachable (same gate as rgpd.integration.spec.ts). Run it with
 * DIRECT_DATABASE_URL pointing at the project's Postgres.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { dbUnreachable } from '../prisma/db-gate';

process.env['DATABASE_URL'] =
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5433/encre_et_plume?schema=public';

const prisma = new PrismaClient();
let dbAvailable = false;
const tag = randomUUID().slice(0, 8);
const ids: Record<string, string> = {};

const logOf = (actorId: string) => prisma.userActionLog.findMany({ where: { actorId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('action-log.integration');
    return;
  }
  const account = (slug: string, role: 'utilisateur' | 'admin' = 'utilisateur') =>
    prisma.account.create({ data: { displayName: `Journal ${slug} ${tag}`, email: `al-${slug}-${tag}@example.test`, passwordHash: 'x', profileSlug: `al-${slug}-${tag}`, role } });
  const [staff, member, editor] = await Promise.all([account('staff', 'admin'), account('member'), account('editor')]);
  Object.assign(ids, { staff: staff.id, member: member.id, editor: editor.id });
});

afterAll(async () => {
  if (dbAvailable) {
    const people = [ids.staff, ids.member, ids.editor].filter(Boolean);
    await prisma.userActionLog.deleteMany({ where: { actorId: { in: people } } });
    await prisma.supportTicket.deleteMany({ where: { email: `st-${tag}@example.test` } }); // its events cascade
    await prisma.contractEvent.deleteMany({ where: { actorId: { in: people } } });
    await prisma.contractSignature.deleteMany({ where: { accountId: { in: people } } });
    await prisma.contractProposal.deleteMany({ where: { editorId: { in: people } } });
    await prisma.contest.deleteMany({ where: { title: `Concours ${tag}` } });
    await prisma.articleEvent.deleteMany({ where: { articleTitle: `Article ${tag}` } });
    await prisma.article.deleteMany({ where: { title: `Article ${tag}` } });
    await prisma.groupEvent.deleteMany({ where: { actorId: { in: people } } });
    await prisma.editorVerificationRequest.deleteMany({ where: { accountId: { in: people } } });
    await prisma.appeal.deleteMany({ where: { userId: { in: people } } });
    await prisma.sanction.deleteMany({ where: { userId: { in: people } } });
    await prisma.moderationAction.deleteMany({ where: { actorId: { in: people } } });
    await prisma.report.deleteMany({ where: { reporterId: { in: people } } });
    await prisma.roleChangeAudit.deleteMany({ where: { userId: { in: people } } });
    await prisma.account.deleteMany({ where: { id: { in: people } } });
  }
  await prisma.$disconnect();
});

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dbAvailable ? fn() : undefined));

describe('UserActionLog triggers (real Postgres)', () => {
  maybe('role change, report decision and moderation land in the staff actor log, target set, no free text', async () => {
    await prisma.roleChangeAudit.create({ data: { userId: ids.member, oldRole: 'utilisateur', newRole: 'maintainer', changedBy: ids.staff, reason: 'Renfort de la rédaction' } });
    const report = await prisma.report.create({ data: { targetType: 'comment', targetId: randomUUID(), reporterId: ids.member, reason: 'spam' } });
    await prisma.reportAction.create({ data: { reportId: report.id, actorId: ids.staff, action: 'claim', note: 'Je regarde' } });
    const commentId = randomUUID();
    await prisma.moderationAction.create({ data: { targetType: 'comment', targetId: commentId, action: 'hide', actorId: ids.staff, actorWasStaff: true, note: 'Insulte' } });

    const rows = await logOf(ids.staff);
    expect(rows.map((r) => [r.action, r.targetType, r.targetId, r.metadata])).toEqual([
      ['role_change', 'account', ids.member, { oldRole: 'utilisateur', newRole: 'maintainer' }],
      ['report_action', 'report', report.id, { action: 'claim' }],
      ['moderation', 'comment', commentId, { action: 'hide' }],
    ]);
    expect(rows.every((r) => /^[0-9a-f-]{36}$/.test(r.id) && r.id[14] === '7')).toBe(true); // UUIDv7 ids
  });

  maybe('a sanction: issue and lift by the staff, the appeal and the acknowledgement by the person', async () => {
    const s = await prisma.sanction.create({ data: { userId: ids.member, type: 'warning', reason: 'Ton agressif', actorId: ids.staff } });
    await prisma.sanction.update({ where: { id: s.id }, data: { acknowledgedAt: new Date() } });
    const appeal = await prisma.appeal.create({ data: { sanctionId: s.id, userId: ids.member, message: 'Je conteste' } });
    await prisma.appeal.update({ where: { id: appeal.id }, data: { status: 'upheld', decidedById: ids.staff, decisionNote: 'Maintenu', decidedAt: new Date() } });
    await prisma.sanction.update({ where: { id: s.id }, data: { liftedAt: new Date(), liftedById: ids.staff, liftReason: 'Erreur' } });
    // An unrelated update (the erasure blanking the appeal text) is not an action.
    await prisma.appeal.update({ where: { id: appeal.id }, data: { message: '' } });

    const staff = (await logOf(ids.staff)).filter((r) => r.action.startsWith('sanction') || r.action.startsWith('appeal'));
    expect(staff.map((r) => [r.action, r.targetType, r.targetId, r.metadata])).toEqual([
      ['sanction_issued', 'account', ids.member, { level: 'warning' }],
      ['appeal_decided', 'account', ids.member, { status: 'upheld' }],
      ['sanction_lifted', 'account', ids.member, { level: 'warning' }],
    ]);
    const member = (await logOf(ids.member)).map((r) => [r.action, r.targetType, r.targetId]);
    expect(member).toEqual([
      ['sanction_acknowledged', 'sanction', s.id],
      ['appeal_filed', 'sanction', s.id],
    ]);
  });

  maybe('editor verification, contest decision, group change and contract status', async () => {
    const req = await prisma.editorVerificationRequest.create({ data: { accountId: ids.editor, houseName: 'Éditions du Lotus' } });
    await prisma.editorVerificationRequest.update({ where: { id: req.id }, data: { status: 'approved', decidedById: ids.staff, decidedAt: new Date() } });
    const contest = await prisma.contest.create({ data: { category: 'CONCOURS', title: `Concours ${tag}`, subtitle: 'Doté par un éditeur', ctaLabel: 'Participer', href: '/concours' } });
    await prisma.contestEntryAudit.create({ data: { contestId: contest.id, actorId: ids.editor, action: 'results' } });
    await prisma.groupEvent.create({ data: { actorId: ids.member, subjectId: ids.member, kind: 'left' } });
    const contract = await prisma.contractProposal.create({ data: { editorId: ids.editor, talentId: ids.member, houseName: 'Éditions du Lotus', scope: 'Tome 1', contractType: 'edition' } });
    await prisma.contractEvent.create({ data: { contractId: contract.id, status: 'proposed', actorId: ids.editor } });

    expect((await logOf(ids.editor)).map((r) => [r.action, r.targetType, r.targetId, r.metadata])).toEqual([
      ['editor_verification_requested', null, null, null],
      ['contest_action', 'contest', contest.id, { action: 'results' }],
      ['contract_status', 'contract', contract.id, { status: 'proposed' }],
    ]);
    expect((await logOf(ids.staff)).find((r) => r.action === 'editor_verification_decided')).toEqual(
      expect.objectContaining({ targetType: 'account', targetId: ids.editor, metadata: { status: 'approved' } }),
    );
    expect((await logOf(ids.member)).find((r) => r.action === 'group_change')).toEqual(expect.objectContaining({ targetType: 'work', targetId: null, metadata: { kind: 'left' } }));
  });

  maybe('CS-11: a rights change, a consent and a contract co-signature have their own actions', async () => {
    await prisma.groupEvent.create({ data: { actorId: ids.member, kind: 'rights_changed', after: { version: 2, ownershipModel: 'equal' } } });
    await prisma.groupEvent.create({ data: { actorId: ids.member, subjectId: ids.member, kind: 'rights_consented', after: { version: 2 } } });
    const contract = await prisma.contractProposal.create({ data: { editorId: ids.editor, talentId: ids.member, houseName: 'Éditions du Lotus', scope: 'Tome 2', contractType: 'edition', status: 'signed' } }); // closed: the pair already has an open one above
    await prisma.contractSignature.create({ data: { contractId: contract.id, accountId: ids.member } });
    const rows = (await logOf(ids.member)).filter((r) => ['rights_agreement_updated', 'rights_consented', 'contract_signature'].includes(r.action));
    expect(rows.map((r) => [r.action, r.targetType, r.metadata])).toEqual([
      ['rights_agreement_updated', 'work', { version: 2 }],
      ['rights_consented', 'work', { version: 2 }],
      ['contract_signature', 'contract', null],
    ]);
    expect(rows[2]!.targetId).toBe(contract.id);
  });

  maybe('a ban hide is not mirrored row by row (the ban row records it); a jury change carries the juror', async () => {
    const ban = await prisma.sanction.create({ data: { userId: ids.member, type: 'ban', reason: 'Spam', actorId: ids.staff } });
    await prisma.moderationAction.create({ data: { targetType: 'comment', targetId: randomUUID(), action: 'hide', actorId: ids.staff, actorWasStaff: true, sanctionId: ban.id } });
    const staff = await logOf(ids.staff);
    expect(staff.filter((r) => r.action === 'moderation' && r.createdAt >= ban.createdAt)).toHaveLength(0);
    expect(staff.find((r) => r.action === 'sanction_issued' && (r.metadata as { level?: string })?.level === 'ban')).toBeDefined();

    const contest = await prisma.contest.create({ data: { category: 'CONCOURS', title: `Concours ${tag}`, subtitle: 'Doté par un éditeur', ctaLabel: 'Participer', href: '/concours' } });
    await prisma.contestEntryAudit.create({ data: { contestId: contest.id, actorId: ids.editor, action: 'reviewer-add', detail: { accountId: ids.member } } });
    expect((await logOf(ids.editor)).find((r) => r.targetId === contest.id && r.createdAt >= contest.createdAt && (r.metadata as { action?: string }).action === 'reviewer-add')?.metadata).toEqual({ action: 'reviewer-add', accountId: ids.member });
  });

  maybe('AD-8: an article action is mirrored (an edit included); the scheduler (no actor) is nobody\'s action', async () => {
    const article = await prisma.article.create({ data: { title: `Article ${tag}`, category: 'evenement', excerpt: 'Salon', body: 'Texte' } });
    await prisma.articleEvent.create({ data: { articleId: article.id, articleTitle: article.title, actorId: ids.staff, action: 'update', detail: { fields: ['title'] } } });
    await prisma.articleEvent.create({ data: { articleId: article.id, articleTitle: article.title, actorId: null, action: 'publish', detail: { scheduled: true } } });
    const rows = await prisma.userActionLog.findMany({ where: { targetId: article.id } });
    expect(rows.map((r) => [r.actorId, r.action, r.targetType, r.metadata])).toEqual([[ids.staff, 'article_action', 'article', { action: 'update' }]]);
  });

  maybe('AD-14: a support ticket change is mirrored with its kind, the status move and the assignee only, never a reply or note body', async () => {
    const ticket = await prisma.supportTicket.create({ data: { category: 'account', name: `Visiteur ${tag}`, email: `st-${tag}@example.test`, message: 'Je ne peux plus me connecter' } });
    const event = (kind: string, data: { body?: string; detail?: object }) => prisma.supportTicketEvent.create({ data: { ticketId: ticket.id, actorId: ids.staff, kind, ...data } });
    await event('status', { detail: { from: 'new', to: 'open' } });
    await event('assign', { detail: { from: null, to: ids.staff, toName: `Journal staff ${tag}` } });
    const reply = await event('reply', { body: 'Bonjour, voici la marche à suivre', detail: { delivery: 'pending' } });
    await event('note', { body: 'Personne déjà venue la semaine dernière' });
    await event('assign', { detail: { from: ids.staff, to: null, toName: null } });
    // The delivery flag is the one update an event ever gets: not an action.
    await prisma.supportTicketEvent.update({ where: { id: reply.id }, data: { detail: { delivery: 'sent' } } });

    const rows = await prisma.userActionLog.findMany({ where: { targetId: ticket.id } });
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => [r.actorId, r.action, r.targetType, r.metadata])).toEqual(
      expect.arrayContaining([
        [ids.staff, 'support_ticket_action', 'support_ticket', { kind: 'status', from: 'new', to: 'open' }],
        [ids.staff, 'support_ticket_action', 'support_ticket', { kind: 'assign', assigneeId: ids.staff }],
        [ids.staff, 'support_ticket_action', 'support_ticket', { kind: 'reply' }],
        [ids.staff, 'support_ticket_action', 'support_ticket', { kind: 'note' }],
        [ids.staff, 'support_ticket_action', 'support_ticket', { kind: 'assign' }], // unassigned
      ]),
    );
  });

  maybe('same transaction: a rolled-back audit leaves no log row', async () => {
    const before = await prisma.userActionLog.count({ where: { actorId: ids.staff } });
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.roleChangeAudit.create({ data: { userId: ids.member, oldRole: 'maintainer', newRole: 'utilisateur', changedBy: ids.staff } });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await prisma.userActionLog.count({ where: { actorId: ids.staff } })).toBe(before);
  });
});
