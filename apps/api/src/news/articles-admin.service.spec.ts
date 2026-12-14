import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ArticlesAdminService, publishDueArticles, type ArticleActor } from './articles-admin.service';
import type { PrismaService } from '../prisma/prisma.service';

const staff: ArticleActor = { id: 's1', role: 'maintainer' };
const admin: ArticleActor = { id: 'a1', role: 'admin' };
const editor: ArticleActor = { id: 'e1', role: 'editor' };
const future = () => new Date(Date.now() + 86_400_000).toISOString();

const art = (over: Record<string, unknown> = {}) => ({
  id: 'ar1', title: 'Titre', category: 'concours', body: 'Texte', excerpt: 'Texte', coverImage: null, readMinutes: 1, status: 'draft', authorId: 's1',
  scheduledAt: null, publishedAt: null, rejectionReason: null, updatedAt: new Date(), author: null, contest: null, ...over,
});

function build(current: unknown = art()) {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    account: { findUnique: jest.fn() },
    contest: { findFirst: jest.fn().mockResolvedValue({ id: 'c1' }) },
    article: {
      findFirst: jest.fn().mockResolvedValue(current), findUniqueOrThrow: jest.fn().mockResolvedValue(current), findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue(art({ id: 'new1' })), updateMany: jest.fn().mockResolvedValue({ count: 1 }), deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    articleEvent: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  return { prisma, svc: new ArticlesAdminService(prisma as unknown as PrismaService) };
}
const dto = { title: ' Annonce ', category: 'concours' as const, body: 'Le **concours** commence.' };
const events = (p: Record<string, any>) => p.articleEvent.create.mock.calls.map((c: any) => c[0].data.action);

describe('ArticlesAdminService', () => {
  it('reads the role from the DB: a plain user, or an unverified editor, is refused', async () => {
    const { svc, prisma } = build();
    prisma.account.findUnique.mockResolvedValue({ role: 'utilisateur', verified: false });
    await expect(svc.actor('x')).rejects.toBeInstanceOf(ForbiddenException);
    prisma.account.findUnique.mockResolvedValue({ role: 'editor', verified: false });
    await expect(svc.actor('x')).rejects.toBeInstanceOf(ForbiddenException);
    prisma.account.findUnique.mockResolvedValue({ role: 'editor', verified: true });
    await expect(svc.actor('x')).resolves.toEqual({ id: 'x', role: 'editor' });
  });

  it('staff create a draft with a derived excerpt and reading time, and audit it', async () => {
    const { svc, prisma } = build();
    await svc.create(staff, dto);
    expect(prisma.article.create.mock.calls[0][0].data).toMatchObject({ title: 'Annonce', status: 'draft', authorId: 's1', excerpt: 'Le concours commence.', readMinutes: 1 });
    expect(events(prisma)).toEqual(['create']);
  });

  it("an editor's article needs one of THEIR contests and lands pending_review", async () => {
    const { svc, prisma } = build();
    await expect(svc.create(editor, dto)).rejects.toBeInstanceOf(ForbiddenException);
    prisma.contest.findFirst.mockResolvedValue(null);
    await expect(svc.create(editor, { ...dto, contestId: '0191a000-0000-7000-8000-000000000001' })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contest.findFirst.mock.calls[0][0].where).toMatchObject({ organizerId: 'e1' });
    prisma.contest.findFirst.mockResolvedValue({ id: 'c1' });
    await svc.create(editor, { ...dto, contestId: 'c1' });
    expect(prisma.article.create.mock.calls[0][0].data.status).toBe('pending_review');
    await expect(svc.create(editor, { ...dto, contestId: 'c1', scheduledAt: future() })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an editor only sees and lists their own', async () => {
    const { svc, prisma } = build(null);
    await expect(svc.get(editor, 'ar1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.article.findFirst.mock.calls[0][0].where).toEqual({ id: 'ar1', authorId: 'e1' });
    await svc.list(editor, {});
    expect(prisma.article.findMany.mock.calls[0][0].where).toEqual({ authorId: 'e1' });
  });

  it('list filters by derived state (scheduled = draft with a date), paginated', async () => {
    const { svc, prisma } = build();
    await svc.list(staff, { status: 'scheduled' });
    expect(prisma.article.findMany.mock.calls[0][0]).toMatchObject({ where: { status: 'draft', scheduledAt: { not: null } }, take: 21 });
    await expect(svc.list(staff, { status: 'nope' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('staff publish a draft now; approving an editor article is admin-only; a second publish is a 409', async () => {
    const { svc, prisma } = build(art());
    await svc.publish(staff, 'ar1');
    expect(prisma.article.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'ar1', status: 'draft' }, data: { status: 'published', scheduledAt: null } });
    expect(events(prisma)).toEqual(['publish']);

    const p = build(art({ status: 'pending_review', authorId: 'e1' }));
    await expect(p.svc.publish(staff, 'ar1')).rejects.toBeInstanceOf(ForbiddenException);
    await p.svc.publish(admin, 'ar1');
    expect(p.prisma.article.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'published', reviewedById: 'a1' });
    expect(events(p.prisma)).toEqual(['approve']);

    await expect(build(art({ status: 'published' })).svc.publish(staff, 'ar1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('an editor can never publish, unpublish or reject', async () => {
    const { svc } = build(art({ authorId: 'e1' }));
    await expect(svc.publish(editor, 'ar1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.unpublish(editor, 'ar1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.reject(editor, 'ar1', 'x')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.reject(staff, 'ar1', 'x')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a future date schedules (stays a draft, no publishedAt); a past date is refused', async () => {
    const { svc, prisma } = build(art());
    await svc.publish(staff, 'ar1', future());
    expect(prisma.article.updateMany.mock.calls[0][0].data).toEqual({ scheduledAt: expect.any(Date) });
    expect(events(prisma)).toEqual(['schedule']);
    await expect(svc.publish(staff, 'ar1', new Date(Date.now() - 1000).toISOString())).rejects.toBeInstanceOf(BadRequestException);
  });

  it('unpublish only from published; reject needs a motif and goes back to draft with it', async () => {
    const { svc, prisma } = build(art({ status: 'published' }));
    await svc.unpublish(staff, 'ar1');
    expect(prisma.article.updateMany.mock.calls[0][0]).toMatchObject({ where: { status: 'published' }, data: { status: 'unpublished' } });
    prisma.article.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.unpublish(staff, 'ar1')).rejects.toBeInstanceOf(ConflictException);

    const r = build(art({ status: 'pending_review', authorId: 'e1' }));
    await expect(r.svc.reject(admin, 'ar1', '  ')).rejects.toBeInstanceOf(BadRequestException);
    await r.svc.reject(admin, 'ar1', 'Hors sujet');
    expect(r.prisma.article.updateMany.mock.calls[0][0].data).toEqual({ status: 'draft', reviewedById: 'a1', rejectionReason: 'Hors sujet' });
    expect(r.prisma.articleEvent.create.mock.calls[0][0].data).toMatchObject({ action: 'reject', detail: { reason: 'Hors sujet' } });
  });

  it("an editor edits only their draft or pending article; a rejected draft goes back to review; a published one is a 409", async () => {
    const { svc, prisma } = build(art({ authorId: 'e1', status: 'draft', rejectionReason: 'Non' }));
    await svc.update(editor, 'ar1', { title: 'Mieux' });
    expect(prisma.article.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'pending_review', rejectionReason: null });
    expect(events(prisma)).toEqual(['submit']);
    await expect(svc.update(editor, 'ar1', { scheduledAt: future() })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build(art({ authorId: 'e1', status: 'published' })).svc.update(editor, 'ar1', { title: 'x' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('staff edit at any time and the excerpt follows the body', async () => {
    const { svc, prisma } = build(art({ status: 'published' }));
    await svc.update(staff, 'ar1', { body: '## Titre\n\nUn texte.' });
    expect(prisma.article.updateMany.mock.calls[0][0].data).toMatchObject({ excerpt: 'Titre Un texte.' });
  });

  it('delete: an editor only while unpublished; every delete is audited', async () => {
    await expect(build(art({ authorId: 'e1', status: 'published' })).svc.remove(editor, 'ar1')).rejects.toBeInstanceOf(ConflictException);
    const { svc, prisma } = build(art({ authorId: 'e1', status: 'pending_review' }));
    await svc.remove(editor, 'ar1');
    expect(events(prisma)).toEqual(['delete']);
  });

  it('preview uses the public renderer: scripts are stripped', () => {
    const { svc } = build();
    expect(svc.preview('Bonjour <script>alert(1)</script> **ami**').bodyHtml).not.toContain('<script');
    expect(svc.preview('**ami**').bodyHtml).toContain('<strong>ami</strong>');
  });
});

describe('publishDueArticles', () => {
  it('publishes due drafts at their date, once, audited by the scheduler', async () => {
    const { prisma } = build();
    const at = new Date(Date.now() - 60_000);
    prisma.article.findMany.mockResolvedValue([{ id: 'ar1', title: 'T', scheduledAt: at }]);
    expect(await publishDueArticles(prisma as unknown as PrismaService)).toBe(1);
    expect(prisma.article.findMany.mock.calls[0][0].where).toMatchObject({ status: 'draft', scheduledAt: { lte: expect.any(Date) } });
    expect(prisma.article.updateMany.mock.calls[0][0].data).toEqual({ status: 'published', publishedAt: at, scheduledAt: null });
    expect(prisma.articleEvent.create.mock.calls[0][0].data).toMatchObject({ actorId: null, action: 'publish' });
    prisma.article.updateMany.mockResolvedValue({ count: 0 }); // already taken by another worker
    expect(await publishDueArticles(prisma as unknown as PrismaService)).toBe(0);
  });
});
