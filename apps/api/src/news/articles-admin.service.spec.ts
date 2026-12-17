import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { parseAdminListQuery } from '../admin-list/admin-list';
import { ArticlesAdminController } from './articles-admin.controller';
import { ARTICLES_LIST_SPEC, ArticlesAdminService, publishDueArticles, type ArticleActor } from './articles-admin.service';
import type { PrismaService } from '../prisma/prisma.service';

const staff: ArticleActor = { id: 's1', role: 'maintainer' };
const admin: ArticleActor = { id: 'a1', role: 'admin' };
const editor: ArticleActor = { id: 'e1', role: 'editor' };
const editorAuthor = { id: 'e1', displayName: 'Maison Kodama', role: 'editor' };
const byEditor = { authorId: 'e1', author: editorAuthor, authorKind: 'editor' };
const q = (raw: Record<string, unknown> = {}) => parseAdminListQuery(raw, ARTICLES_LIST_SPEC);
const future = () => new Date(Date.now() + 86_400_000).toISOString();

const art = (over: Record<string, unknown> = {}) => ({
  id: 'ar1', title: 'Titre', category: 'concours', body: 'Texte', excerpt: 'Texte', coverImage: null, readMinutes: 1, status: 'draft', authorId: 's1',
  scheduledAt: null, publishedAt: null, rejectionReason: null, updatedAt: new Date(), author: { id: 's1', displayName: 'Rédaction', role: 'maintainer' }, authorKind: 'staff', contest: null, ...over,
});

function build(current: unknown = art()) {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    account: { findUnique: jest.fn() },
    contest: { findFirst: jest.fn().mockResolvedValue({ id: 'c1' }) },
    article: {
      findFirst: jest.fn().mockResolvedValue(current), findUniqueOrThrow: jest.fn().mockResolvedValue(current), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue(art({ id: 'new1' })), updateMany: jest.fn().mockResolvedValue({ count: 1 }), deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    articleEvent: { create: jest.fn().mockResolvedValue({ id: 'ev9' }), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  const queue = { enqueue: jest.fn() };
  return { prisma, queue, svc: new ArticlesAdminService(prisma as unknown as PrismaService, queue as never, { mediaBase: 'https://cdn.example.fr/' } as never) };
}
const dto = { title: ' Annonce ', category: 'concours' as const, body: '<p>Le <strong>concours</strong> commence.</p>' };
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
    await svc.list(editor, q());
    expect(prisma.article.findMany.mock.calls[0][0].where).toEqual({ authorId: 'e1' });
  });

  it('PE-6: « mine » narrows a staff list to the caller\'s own articles (the contest modal links one of them)', async () => {
    const { svc, prisma } = build();
    await svc.list(staff, q({ mine: 'true' }));
    expect(prisma.article.findMany.mock.calls[0][0].where).toEqual({ authorId: 's1' });
  });

  it('list filters by derived state (scheduled = draft with a date), paginated', async () => {
    const { svc, prisma } = build();
    await svc.list(staff, q({ status: 'scheduled,published', category: 'concours', sort: 'author', dir: 'asc', page: '3', size: '25' }));
    expect(prisma.article.findMany.mock.calls[0][0]).toMatchObject({
      where: { AND: [{ OR: [{ status: 'draft', scheduledAt: { not: null } }, { status: 'published' }] }, { category: { in: ['concours'] } }] },
      orderBy: [{ author: { displayName: 'asc' } }, { id: 'desc' }], skip: 50, take: 25,
    });
    await expect(svc.list(staff, q({ status: 'nope' }))).rejects.toBeInstanceOf(BadRequestException);
    expect(() => q({ sort: 'body' })).toThrow(BadRequestException);
  });

  it('staff publish a draft now; approving an editor article is admin-only; a second publish is a 409', async () => {
    const { svc, prisma } = build(art());
    await svc.publish(staff, 'ar1');
    expect(prisma.article.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'ar1', status: 'draft' }, data: { status: 'published', scheduledAt: null } });
    expect(events(prisma)).toEqual(['publish']);

    const p = build(art({ status: 'pending_review', ...byEditor }));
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

    const r = build(art({ status: 'pending_review', ...byEditor }));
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
    await svc.update(staff, 'ar1', { body: '<h2>Titre</h2><p>Un texte.</p>' });
    expect(prisma.article.updateMany.mock.calls[0][0].data).toMatchObject({ excerpt: 'Titre Un texte.' });
  });

  it('delete: an editor only while unpublished; every delete is audited', async () => {
    await expect(build(art({ authorId: 'e1', status: 'published' })).svc.remove(editor, 'ar1')).rejects.toBeInstanceOf(ConflictException);
    const { svc, prisma } = build(art({ authorId: 'e1', status: 'pending_review' }));
    await svc.remove(editor, 'ar1');
    expect(events(prisma)).toEqual(['delete']);
  });

  it('preview returns the sanitized html: what is previewed is what is stored', () => {
    const { svc } = build();
    expect(svc.preview('<p style="color:red">Bonjour <script>alert(1)</script><strong>ami</strong></p>')).toEqual({ bodyHtml: '<p>Bonjour <strong>ami</strong></p>', readMinutes: 1 });
  });

  it('stores the sanitized html, with the excerpt and the reading time taken from its text', async () => {
    const { svc, prisma } = build();
    const words = 'mot '.repeat(600).trim();
    await svc.create(staff, { ...dto, body: `<p onclick="x" class="ep-align-center">${words}</p><iframe src="https://evil.example"></iframe>` });
    const data = prisma.article.create.mock.calls[0][0].data;
    expect(data.body).toBe(`<p class="ep-align-center">${words}</p>`);
    expect(data.readMinutes).toBe(3);
    expect(data.excerpt).toMatch(/^mot mot .*…$/);
  });

  it('refuses a body over 50 000 visible characters (markup does not count) and an empty one', async () => {
    const { svc, prisma } = build();
    await expect(svc.create(staff, { ...dto, body: `<p>${'a'.repeat(50_001)}</p>` })).rejects.toThrow(new BadRequestException('Le texte dépasse 50 000 caractères.'));
    await expect(svc.update(staff, 'ar1', { body: `<p><strong>${'a'.repeat(25_001)}</strong></p><p>${'a'.repeat(25_000)}</p>` })).rejects.toThrow('Le texte dépasse 50 000 caractères.');
    await expect(svc.create(staff, { ...dto, body: '<p></p><p><script>x</script></p>' })).rejects.toThrow("Le corps de l'article est obligatoire.");
    await expect(svc.create(staff, { ...dto, body: `<p><strong>${'a'.repeat(50_000)}</strong></p>` })).resolves.toBeDefined();
    expect(prisma.article.create).toHaveBeenCalledTimes(1);
  });
});

describe('editor approval cannot be bypassed (AD-8)', () => {
  it("a rejected editor draft cannot be published or scheduled by a maintainer; an admin's publish is the recorded approval and tells the editor", async () => {
    const rejected = art({ status: 'draft', ...byEditor, rejectionReason: 'Hors sujet' });
    const m = build(rejected);
    await expect(m.svc.publish(staff, 'ar1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(m.svc.publish(staff, 'ar1', future())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(m.svc.update(staff, 'ar1', { scheduledAt: future() })).rejects.toBeInstanceOf(ForbiddenException);
    expect(m.prisma.article.updateMany).not.toHaveBeenCalled();
    const ad = build(rejected);
    await ad.svc.publish(admin, 'ar1', future());
    expect(events(ad.prisma)).toEqual(['approve']);
    expect(ad.prisma.article.updateMany.mock.calls[0][0].data).toMatchObject({ scheduledAt: expect.any(Date), reviewedById: 'a1' });
    expect(ad.queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'article-review', expect.objectContaining({ recipientId: 'e1', type: 'article_review', refId: 'ar1' }), expect.anything());
  });

  it("who wrote it is fixed at creation: an editor article stays one after the account's role changes, and vice versa", async () => {
    const { svc, prisma } = build();
    await svc.create(editor, { ...dto, contestId: 'c1' });
    await svc.create(staff, dto);
    expect(prisma.article.create.mock.calls.map((c: any) => c[0].data.authorKind)).toEqual(['editor', 'staff']);
    const demoted = art({ ...byEditor, status: 'pending_review', author: { ...editorAuthor, role: 'utilisateur' } });
    await expect(build(demoted).svc.publish(staff, 'ar1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build(art({ status: 'draft', author: { ...editorAuthor, role: 'editor' } })).svc.publish(staff, 'ar1')).resolves.toBeDefined();
  });

  it('the review notification is keyed on the article and the event, so a retry never sends twice and two decisions never collide', async () => {
    const { svc, queue } = build(art({ status: 'pending_review', ...byEditor }));
    await svc.publish(admin, 'ar1');
    expect(queue.enqueue.mock.calls[0][3]).toEqual({ idempotencyKey: 'article-review-ar1-ev9' });
    const r = build(art({ status: 'pending_review', ...byEditor }));
    await r.svc.reject(admin, 'ar1', 'Hors sujet');
    expect(r.queue.enqueue.mock.calls[0][3]).toEqual({ idempotencyKey: 'article-review-ar1-ev9' });
  });

  it('an unpublished editor article is republished by an admin only', async () => {
    await expect(build(art({ status: 'unpublished', ...byEditor })).svc.publish(staff, 'ar1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reject notifies the editor with the reason', async () => {
    const { svc, queue } = build(art({ status: 'pending_review', ...byEditor }));
    await svc.reject(admin, 'ar1', 'Hors sujet');
    const payload = queue.enqueue.mock.calls[0][2];
    expect(payload).toMatchObject({ recipientId: 'e1', type: 'article_review' });
    expect(payload.message).toContain('Hors sujet');
  });

  it('an editor edit of a rejected draft drops any schedule', async () => {
    const { svc, prisma } = build(art({ ...byEditor, status: 'draft' }));
    await svc.update(editor, 'ar1', { title: 'Mieux' });
    expect(prisma.article.updateMany.mock.calls[0][0].data).toMatchObject({ scheduledAt: null });
  });

  it('the sweep re-checks: an editor article without an approve event is not published, its schedule is dropped', async () => {
    const { prisma } = build();
    prisma.article.findMany.mockResolvedValue([{ id: 'ar1', title: 'T', scheduledAt: new Date(), authorKind: 'editor' }]);
    prisma.articleEvent.findFirst = jest.fn().mockResolvedValue(null);
    expect(await publishDueArticles(prisma as unknown as PrismaService)).toBe(0);
    expect(prisma.article.updateMany.mock.calls[0][0].data).toEqual({ scheduledAt: null });
    expect(prisma.articleEvent.create.mock.calls[0][0].data).toMatchObject({ articleId: 'ar1', actorId: null, action: 'unschedule', detail: { reason: 'not_approved' } });
    prisma.article.updateMany.mockClear();
    prisma.articleEvent.findFirst = jest.fn().mockResolvedValue({ id: 'ev' });
    expect(await publishDueArticles(prisma as unknown as PrismaService)).toBe(1);
    expect(prisma.article.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'published' });
  });
});

describe('media and cursor guards (AD-8)', () => {
  it('refuses a cover that is not on the media CDN; an inline image off the CDN is dropped by the sanitizer', async () => {
    const { svc, prisma } = build();
    await expect(svc.create(staff, { ...dto, coverImage: 'https://evil.example/x.png' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.create(staff, { ...dto, coverImage: 'https://cdn.example.fr.evil.example/x.png' })).rejects.toBeInstanceOf(BadRequestException);
    await svc.create(staff, { ...dto, body: '<p>a<img src="https://evil.example/x.png"></p>' });
    expect(prisma.article.create.mock.calls[0][0].data.body).toBe('<p>a</p>');
    const fig = '<figure><img src="https://cdn.example.fr/a.webp" alt="x" /><figcaption>Légende</figcaption></figure><p>a</p>';
    await expect(svc.create(staff, { ...dto, coverImage: 'https://cdn.example.fr/article/x.webp', body: fig })).resolves.toBeDefined();
    expect(prisma.article.create.mock.calls[1][0].data.body).toBe(fig);
  });

  it('refuses every cover when no media CDN is configured', async () => {
    const { prisma, queue } = build();
    const svc = new ArticlesAdminService(prisma as unknown as PrismaService, queue as never, { mediaBase: '' } as never);
    await expect(svc.create(staff, { ...dto, coverImage: 'https://cdn.example.fr/article/x.webp' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('flags a rejected draft in the list', async () => {
    const { svc, prisma } = build();
    prisma.article.findMany.mockResolvedValue([art({ rejectionReason: 'Non' })]);
    expect((await svc.list(staff, q())).items[0].rejected).toBe(true);
  });
});

describe('publishDueArticles', () => {
  it('publishes due drafts at their date, once, audited by the scheduler', async () => {
    const { prisma } = build();
    const at = new Date(Date.now() - 60_000);
    prisma.article.findMany.mockResolvedValue([{ id: 'ar1', title: 'T', scheduledAt: at, authorKind: 'staff' }]);
    expect(await publishDueArticles(prisma as unknown as PrismaService)).toBe(1);
    expect(prisma.article.findMany.mock.calls[0][0].where).toMatchObject({ status: 'draft', scheduledAt: { lte: expect.any(Date) } });
    expect(prisma.article.updateMany.mock.calls[0][0].data).toEqual({ status: 'published', publishedAt: at, scheduledAt: null });
    expect(prisma.articleEvent.create.mock.calls[0][0].data).toMatchObject({ actorId: null, action: 'publish' });
    prisma.article.updateMany.mockResolvedValue({ count: 0 }); // already taken by another worker
    expect(await publishDueArticles(prisma as unknown as PrismaService)).toBe(0);
  });
});

describe('ArticlesAdminController export (AD-1)', () => {
  const mk = (role: 'editor' | 'admin') => {
    const svc = { actor: jest.fn().mockResolvedValue({ id: 'x', role }), count: jest.fn().mockResolvedValue(0), exportRows: jest.fn() };
    const actionLog = { recordOrFail: jest.fn() };
    const out: string[] = [];
    const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
    const c = new ArticlesAdminController(svc as never, { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } as never, actionLog as never);
    return { c, svc, actionLog, out, res };
  };
  it('refuses a publisher before anything is read or logged', async () => {
    const { c, svc, actionLog, res } = mk('editor');
    await expect(c.export({ accountId: 'x', headers: {} } as never, res as never, {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.count).not.toHaveBeenCalled();
    expect(actionLog.recordOrFail).not.toHaveBeenCalled();
  });
  it('lets staff export, logged, with the header', async () => {
    const { c, actionLog, out, res } = mk('admin');
    await c.export({ accountId: 'x', headers: {} } as never, res as never, { status: 'draft' });
    expect(out[0]).toBe('﻿Titre;Statut;Catégorie;Auteur;Concours;Créé le;Publié le;Programmé le\r\n');
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ metadata: { list: 'articles', filters: { status: ['draft'] }, rows: 0 } }));
  });
});
