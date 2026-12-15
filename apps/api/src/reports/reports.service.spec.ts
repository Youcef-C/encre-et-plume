import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PLUS18_GENRE_LABELS } from '@encre-et-plume/shared';
import { ReportsService } from './reports.service';
import type { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

function makePrisma() {
  return {
    work: { findFirst: jest.fn().mockResolvedValue({ id: 'w1', title: 'Néon Sutra', slug: 'neon-sutra', creators: [{ account: { displayName: 'Aya' } }] }) },
    illustration: { findFirst: jest.fn().mockResolvedValue({ id: 'i1', title: 'Aube', artistName: 'Mei', artistId: 'x', genres: [] }) },
    comment: { findFirst: jest.fn().mockResolvedValue({ body: 'Un avis', targetType: 'illustration', targetId: 'i1', author: { displayName: 'Léa' } }) },
    review: { findFirst: jest.fn().mockResolvedValue({ text: 'Très bon', authorName: 'Hugo', workId: 'w1', author: { displayName: 'Hugo D.' } }) },
    account: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', displayName: 'Théo M.', profileSlug: 'theo-m' }) },
    message: { findFirst: jest.fn().mockResolvedValue({ senderId: 'u-sender', conversationId: 'conv-1', sender: { displayName: 'Nadia B.' } }) },
    report: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'r1', status: 'queued' }),
    },
  };
}
const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
const build = (p: ReturnType<typeof makePrisma>) => new ReportsService(p as unknown as PrismaService, ageGate as never);
const dto = { targetType: 'work', targetId: 'w1', reason: 'spam' } as const;

describe('ReportsService.create', () => {
  it('stores a queued report for an existing work, reporter from the session', async () => {
    const p = makePrisma();
    await expect(build(p).create('acc-a', { ...dto, details: ' texte ' })).resolves.toEqual({
      reportId: 'r1',
      status: 'queued',
    });
    expect(p.report.create).toHaveBeenCalledWith({
      data: {
        targetType: 'work', targetId: 'w1', reporterId: 'acc-a', reason: 'spam', details: 'texte',
        targetTitle: 'Néon Sutra', targetPath: '/oeuvre/neon-sutra', targetOwnerName: 'Aya',
      },
      select: { id: true, status: true },
    });
  });

  it('404s when the target does not exist', async () => {
    const p = makePrisma();
    p.work.findFirst.mockResolvedValue(null);
    await expect(build(p).create('acc-a', dto)).rejects.toThrow(NotFoundException);
    expect(p.report.create).not.toHaveBeenCalled();
  });

  it('resolves illustration and profile targets', async () => {
    const p = makePrisma();
    await build(p).create('acc-a', { targetType: 'illustration', targetId: 'i1', reason: 'spam' });
    await build(p).create('acc-a', { targetType: 'profile', targetId: 'p1', reason: 'usurpation' });
    expect(p.illustration.findFirst).toHaveBeenCalledWith({
      where: { id: 'i1', ...PUBLIC_CONTENT },
      select: { id: true, title: true, artistName: true },
    });
    expect(p.account.findFirst).toHaveBeenCalledWith({ where: { id: 'p1', deletedAt: null }, select: { id: true, displayName: true, profileSlug: true } });
  });

  it('refuses to report your own profile', async () => {
    const p = makePrisma();
    await expect(
      build(p).create('p1', { targetType: 'profile', targetId: 'p1', reason: 'spam' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('reports a visible comment, snapshotting an excerpt, its target path and its author', async () => {
    const p = makePrisma();
    await build(p).create('acc-a', { targetType: 'comment', targetId: 'c1', reason: 'spam' });
    expect(p.comment.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'c1', status: 'visible', author: { deletedAt: null }, OR: [{ parentId: null }, { parent: { status: { not: 'deleted' } } }] } }));
    expect(p.report.create.mock.calls[0][0].data).toMatchObject({
      targetType: 'comment', targetTitle: 'Un avis', targetPath: '/illustration/i1', targetOwnerName: 'Léa',
    });
  });

  it('a minor cannot report a comment on 18+ content (same gate as reading it)', async () => {
    const p = makePrisma();
    ageGate.assertMayView18Plus.mockRejectedValueOnce(new Error('403'));
    p.illustration.findFirst.mockResolvedValue({ title: 'Nuit', artistId: 'x', genres: [PLUS18_GENRE_LABELS[0]] });
    await expect(build(p).create('acc-a', { targetType: 'comment', targetId: 'c1', reason: 'spam' })).rejects.toThrow();
    expect(p.report.create).not.toHaveBeenCalled();
  });

  it('404s on a hidden or missing comment, or one on an unpublished target', async () => {
    const p = makePrisma();
    p.comment.findFirst.mockResolvedValue(null);
    await expect(build(p).create('acc-a', { targetType: 'comment', targetId: 'c1', reason: 'spam' })).rejects.toThrow(NotFoundException);
    p.comment.findFirst.mockResolvedValue({ body: 'x', targetType: 'illustration', targetId: 'i1', author: { displayName: 'Léa' } });
    p.illustration.findFirst.mockResolvedValue(null);
    await expect(build(p).create('acc-a', { targetType: 'comment', targetId: 'c1', reason: 'spam' })).rejects.toThrow(NotFoundException);
  });

  it('reports a visible review on a public work, snapshotting an excerpt and its author', async () => {
    const p = makePrisma();
    p.work.findFirst.mockResolvedValue({ title: 'Brume', slug: 'brume', audienceRating: 'Tous publics', creators: [] });
    await build(p).create('acc-a', { targetType: 'review', targetId: 'r1', reason: 'spam' });
    expect(p.review.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'r1', status: 'visible' });
    expect(p.report.create.mock.calls[0][0].data).toMatchObject({ targetType: 'review', targetTitle: 'Très bon', targetPath: '/oeuvre/brume', targetOwnerName: 'Hugo D.' });
  });

  it('404s on a hidden or missing review, or one on an unpublished work', async () => {
    const p = makePrisma();
    p.review.findFirst.mockResolvedValue(null);
    await expect(build(p).create('acc-a', { targetType: 'review', targetId: 'r1', reason: 'spam' })).rejects.toThrow(NotFoundException);
    p.review.findFirst.mockResolvedValue({ text: 'x', authorName: 'H', workId: 'w1', author: null });
    p.work.findFirst.mockResolvedValue(null);
    await expect(build(p).create('acc-a', { targetType: 'review', targetId: 'r1', reason: 'spam' })).rejects.toThrow(NotFoundException);
  });

  describe('MC-10: a private message', () => {
    const msg = { targetType: 'message', targetId: 'm1', reason: 'spam' } as const;

    it('is reportable by a participant; the snapshot keeps no message text, only the sender and the staff thread', async () => {
      const p = makePrisma();
      await build(p).create('acc-a', msg);
      expect(p.message.findFirst).toHaveBeenCalledWith({
        where: { id: 'm1', conversation: { participants: { some: { accountId: 'acc-a' } } }, sender: { deletedAt: null } },
        select: { senderId: true, conversationId: true, sender: { select: { displayName: true } } },
      });
      expect(p.report.create.mock.calls[0][0].data).toMatchObject({
        targetType: 'message', targetId: 'm1', targetTitle: null, targetPath: '/admin/messages/conv-1', targetOwnerName: 'Nadia B.',
      });
    });

    it('404s for someone outside the conversation, or an unknown message (same answer)', async () => {
      const p = makePrisma();
      p.message.findFirst.mockResolvedValue(null);
      await expect(build(p).create('acc-a', msg)).rejects.toThrow(NotFoundException);
      expect(p.report.create).not.toHaveBeenCalled();
    });

    it('refuses to report your own message', async () => {
      const p = makePrisma();
      await expect(build(p).create('u-sender', msg)).rejects.toThrow(BadRequestException);
      expect(p.report.create).not.toHaveBeenCalled();
    });
  });

  it('returns the existing open report instead of duplicating', async () => {
    const p = makePrisma();
    p.report.findFirst.mockResolvedValue({ id: 'r0', status: 'reviewing' });
    await expect(build(p).create('acc-a', dto)).resolves.toEqual({ reportId: 'r0', status: 'reviewing' });
    expect(p.report.create).not.toHaveBeenCalled();
    expect(p.report.findFirst).toHaveBeenCalledWith({
      where: { reporterId: 'acc-a', targetType: 'work', targetId: 'w1', status: { in: ['queued', 'reviewing'] } },
      select: { id: true, status: true },
    });
  });

  it('only public works are reportable', async () => {
    const p = makePrisma();
    await build(p).create('acc-a', dto);
    expect(p.work.findFirst).toHaveBeenCalledWith({
      where: { id: 'w1', ...PUBLIC_CONTENT },
      select: expect.objectContaining({ id: true, title: true, slug: true }),
    });
  });

  it('a double submit losing the unique-index race returns the winner', async () => {
    const p = makePrisma();
    p.report.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'r9', status: 'queued' });
    p.report.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(build(p).create('acc-a', dto)).resolves.toEqual({ reportId: 'r9', status: 'queued' });
  });
});
