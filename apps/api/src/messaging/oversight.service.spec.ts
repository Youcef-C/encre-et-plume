import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { OversightService } from './oversight.service';
import { loadMessageExtras } from './message-extras';
import { loadShareCards } from '../share/share.service';

// The page decorations are the shared MC-15 / PUB-5 loaders (tested on their own): here, that each runs once per page.
jest.mock('./message-extras', () => ({ loadMessageExtras: jest.fn() }));
jest.mock('../share/share.service', () => ({ loadShareCards: jest.fn() }));
const REPLY = { id: 'm0', senderId: 'p-lea', senderName: 'Léa Martin', excerpt: 'On commence quand ?', deleted: false };
const CARD = { targetType: 'work', targetId: 'w1', title: 'Lames de Brume', url: '/oeuvre/lames-de-brume', imageUrl: null };
beforeEach(() => {
  (loadMessageExtras as jest.Mock).mockReset().mockResolvedValue(new Map([['m1', { likeCount: 0, likedByMe: false, replyTo: REPLY }]]));
  (loadShareCards as jest.Mock).mockReset().mockResolvedValue(new Map([['m2', CARD]]));
});
const SIG = { motive: 'signalement' as const };

// AD-11: staff read access to any conversation. Reached by person or for the salon (never a browse-all list of
// private conversations), read-only, and every read is logged BEFORE any content is served (fail-closed).
const at = (iso: string) => new Date(iso);
const DM = {
  id: 'c-dm',
  type: 'dm',
  name: null,
  projectId: null,
  lastMessageAt: at('2026-12-14T10:00:00Z'),
  participants: [
    { accountId: 'p-yuki', account: { displayName: 'Yuki Moreau' } },
    { accountId: 'p-lea', account: { displayName: 'Léa Martin' } },
  ],
  _count: { messages: 12, participants: 2 },
};
const PROJECT_CHAT = { ...DM, id: 'c-proj', type: 'group', name: null, projectId: 'proj-1', _count: { messages: 40, participants: 2 } };
const SALON = { id: 'c-salon', type: 'salon', name: 'Le Comptoir', projectId: null, lastMessageAt: at('2026-12-14T11:00:00Z'), participants: [], _count: { messages: 900, participants: 312 } };

function make() {
  const prisma = {
    account: { findUnique: jest.fn().mockResolvedValue({ id: 'p-yuki', displayName: 'Yuki Moreau', deletedAt: null }) },
    conversation: {
      findMany: jest.fn().mockResolvedValue([DM, PROJECT_CHAT]),
      count: jest.fn().mockResolvedValue(2),
      findUnique: jest.fn().mockResolvedValue(DM),
    },
    project: { findMany: jest.fn().mockResolvedValue([{ id: 'proj-1', title: 'Lames de Brume' }]) },
    // r-1: a report on Yuki's profile (a participant of c-dm)
    report: { findUnique: jest.fn().mockResolvedValue({ targetType: 'profile', targetId: 'p-yuki' }) },
    conversationParticipant: { findUnique: jest.fn().mockResolvedValue({ accountId: 'p-yuki' }) },
    message: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([
        // newest first, as read
        { id: 'm2', senderId: 'p-lea', body: '', attachments: [{ mediaId: 'med-1', name: 'planche.png', kind: 'image' }], attachmentIds: ['med-1'], createdAt: at('2026-12-14T10:00:00Z'), editedAt: null, sender: { displayName: 'Léa Martin' } },
        { id: 'm1', senderId: 'p-yuki', body: 'Tu as vu la planche ?', attachments: [], attachmentIds: [], createdAt: at('2026-12-14T09:00:00Z'), editedAt: at('2026-12-14T09:05:00Z'), sender: { displayName: 'Yuki Moreau' } },
      ]),
    },
    media: { findMany: jest.fn().mockResolvedValue([{ id: 'med-1', bucketKey: 'attachment/med-1.png', visibility: 'private' }]) },
  };
  const actionLog = { recordOrFail: jest.fn().mockResolvedValue(undefined) };
  const s3 = { presignGet: jest.fn(async (key: string) => `https://signed/${key}`), publicUrl: jest.fn((key: string) => `https://cdn/${key}`) };
  return { prisma, actionLog, s3, service: new OversightService(prisma as never, actionLog as never, s3 as never) };
}

describe('OversightService (AD-11)', () => {
  describe('list', () => {
    it('no browse-all: without a person, only the salon may be listed (400, nothing read, nothing logged)', async () => {
      const { service, prisma, actionLog } = make();
      await expect(service.list('staff-1', {})).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.list('staff-1', { type: 'dm' })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.conversation.findMany).not.toHaveBeenCalled();
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();
    });

    it("a person's conversations: logged first (who someone talks to is personal), every type including salon, newest activity first, paginated", async () => {
      const { service, prisma, actionLog } = make();
      const order: string[] = [];
      actionLog.recordOrFail.mockImplementation(async () => void order.push('log'));
      prisma.conversation.findMany.mockImplementation(async () => (order.push('read'), [DM, PROJECT_CHAT]));

      const res = await service.list('staff-1', { participantId: 'p-yuki', page: 2, limit: 10, motive: 'securite' });

      expect(order).toEqual(['log', 'read']);
      expect(actionLog.recordOrFail).toHaveBeenCalledWith({ actorId: 'staff-1', action: 'message_oversight_view', targetType: 'account', targetId: 'p-yuki', metadata: { motive: 'securite' } });
      const where = { participants: { some: { accountId: 'p-yuki' } } };
      expect(prisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }], skip: 10, take: 10 }));
      expect(prisma.conversation.count).toHaveBeenCalledWith({ where });
      // the CS-8 project titles in one query for the page (no N+1)
      expect(prisma.project.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.project.findMany).toHaveBeenCalledWith({ where: { id: { in: ['proj-1'] } }, select: { id: true, title: true } });
      expect(res).toEqual({
        items: [
          { id: 'c-dm', type: 'dm', name: null, participants: [{ id: 'p-yuki', displayName: 'Yuki Moreau' }, { id: 'p-lea', displayName: 'Léa Martin' }], participantCount: 2, project: null, lastMessageAt: '2026-12-14T10:00:00.000Z', messageCount: 12 },
          expect.objectContaining({ id: 'c-proj', type: 'group', project: { id: 'proj-1', title: 'Lames de Brume' }, messageCount: 40 }),
        ],
        page: 2,
        pageSize: 10,
        total: 2,
        person: { id: 'p-yuki', displayName: 'Yuki Moreau' },
      });
    });

    it('the type filter narrows; an unknown or erased person is a 404, logged nowhere', async () => {
      const { service, prisma, actionLog } = make();
      await service.list('staff-1', { participantId: 'p-yuki', type: 'group', ...SIG });
      expect(prisma.conversation.count).toHaveBeenCalledWith({ where: { type: 'group', participants: { some: { accountId: 'p-yuki' } } } });

      prisma.account.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'p-gone', displayName: 'Compte supprimé', deletedAt: new Date() });
      actionLog.recordOrFail.mockClear();
      await expect(service.list('staff-1', { participantId: 'p-x', ...SIG })).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.list('staff-1', { participantId: 'p-gone', ...SIG })).rejects.toBeInstanceOf(NotFoundException);
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();
    });

    it('the salon listing (public, no person): no log; its members are counted, never listed', async () => {
      const { service, prisma, actionLog } = make();
      prisma.conversation.findMany.mockResolvedValue([SALON]);
      prisma.conversation.count.mockResolvedValue(1);
      const res = await service.list('staff-1', { type: 'salon' });
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();
      expect(prisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { type: 'salon' }, skip: 0, take: 20 }));
      // members are loaded only for a DM or a group
      expect(prisma.conversation.findMany.mock.calls[0][0].select.participants.where).toEqual({ conversation: { type: { not: 'salon' } } });
      expect(res.items).toEqual([{ id: 'c-salon', type: 'salon', name: 'Le Comptoir', participants: [], participantCount: 312, project: null, lastMessageAt: '2026-12-14T11:00:00.000Z', messageCount: 900 }]);
      expect(res.person).toBeNull();
    });
  });

  describe('thread', () => {
    it('logs the read (type + participant ids, never content) BEFORE reading a single message, then serves the most recent slice in chronological order', async () => {
      const { service, prisma, actionLog } = make();
      const order: string[] = [];
      actionLog.recordOrFail.mockImplementation(async () => void order.push('log'));
      const rows = await prisma.message.findMany();
      prisma.message.findMany.mockImplementation(async () => (order.push('read'), rows));

      const res = await service.thread('staff-1', 'c-dm', { page: 1, motive: 'signalement', reportId: 'r-1' });

      expect(order).toEqual(['log', 'read']);
      expect(actionLog.recordOrFail).toHaveBeenCalledWith({
        actorId: 'staff-1',
        action: 'message_oversight_view',
        targetType: 'conversation',
        targetId: 'c-dm',
        metadata: { type: 'dm', participantIds: ['p-yuki', 'p-lea'], motive: 'signalement', reportId: 'r-1' },
      });
      expect(prisma.message.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { conversationId: 'c-dm' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 0, take: 50 }));
      expect(res.items.map((m) => m.id)).toEqual(['m1', 'm2']);
      expect(res.items[0]).toEqual({ id: 'm1', senderId: 'p-yuki', senderName: 'Yuki Moreau', body: 'Tu as vu la planche ?', attachments: [], createdAt: '2026-12-14T09:00:00.000Z', editedAt: '2026-12-14T09:05:00.000Z', replyTo: REPLY, share: null, removedAt: null });
      // MC-15 quotes and PUB-5 share cards: one loader call per page (a share-only message is never empty).
      expect(loadMessageExtras).toHaveBeenCalledTimes(1);
      expect(loadShareCards).toHaveBeenCalledTimes(1);
      expect(res.items[1]).toMatchObject({ id: 'm2', replyTo: null, share: CARD });
      expect(res).toMatchObject({ page: 1, pageSize: 50, total: 12, conversation: { id: 'c-dm', type: 'dm', messageCount: 12 } });
    });

    it('MC-10 × AD-5: staff still read a message removed by moderation, original text and files, marked removed', async () => {
      const { service, prisma } = make();
      prisma.message.findMany.mockResolvedValue([
        { id: 'm2', senderId: 'p-lea', body: 'Contenu retiré', attachments: [{ mediaId: 'med-1', name: 'planche.png', kind: 'image' }], attachmentIds: ['med-1'], createdAt: at('2026-12-14T10:00:00Z'), editedAt: null, removedAt: at('2026-12-15T08:00:00Z'), sender: { displayName: 'Léa Martin' } },
      ]);
      const res = await service.thread('staff-1', 'c-dm', { page: 1, ...SIG });
      expect(res.items[0]).toMatchObject({ body: 'Contenu retiré', removedAt: '2026-12-15T08:00:00.000Z', attachments: [expect.objectContaining({ url: 'https://signed/attachment/med-1.png' })] });
    });

    it('attachments inline: one media query for the page, each private file a short-lived signed URL', async () => {
      const { service, prisma, s3 } = make();
      const res = await service.thread('staff-1', 'c-dm', { page: 1, ...SIG });
      expect(prisma.media.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.media.findMany).toHaveBeenCalledWith({ where: { id: { in: ['med-1'] } }, select: { id: true, bucketKey: true, visibility: true } });
      expect(s3.presignGet).toHaveBeenCalledWith('attachment/med-1.png', expect.any(Number));
      expect(res.items[1].attachments).toEqual([{ mediaId: 'med-1', name: 'planche.png', kind: 'image', url: 'https://signed/attachment/med-1.png' }]);

      prisma.media.findMany.mockResolvedValue([]); // the file is gone
      expect((await service.thread('staff-1', 'c-dm', { page: 1, ...SIG })).items[1].attachments[0].url).toBeNull();
    });

    it('the salon read is logged too, by type only (its membership is public and unbounded)', async () => {
      const { service, prisma, actionLog } = make();
      prisma.conversation.findUnique.mockResolvedValue(SALON);
      prisma.message.findMany.mockResolvedValue([]);
      prisma.media.findMany.mockClear();
      const res = await service.thread('staff-1', 'c-salon', { page: 3, limit: 100, motive: 'obligation_legale' });
      expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ targetType: 'conversation', targetId: 'c-salon', metadata: { type: 'salon', motive: 'obligation_legale' } }));
      expect(prisma.message.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 200, take: 100 }));
      expect(prisma.media.findMany).not.toHaveBeenCalled(); // no attachment on the page: no query
      expect(res).toMatchObject({ items: [], page: 3, pageSize: 100, total: 900 });
    });

    it('an unknown conversation is a 404, logged nowhere; a log that cannot be written serves nothing (503)', async () => {
      const { service, prisma, actionLog } = make();
      prisma.conversation.findUnique.mockResolvedValueOnce(null);
      await expect(service.thread('staff-1', 'c-x', { page: 1, ...SIG })).rejects.toBeInstanceOf(NotFoundException);
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();

      actionLog.recordOrFail.mockRejectedValue(new Error('connection lost (actor 1234, ip ...)'));
      const err = await service.thread('staff-1', 'c-dm', { page: 1, ...SIG }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect((err as Error).message).not.toMatch(/connection|1234/);
      expect(prisma.message.findMany).not.toHaveBeenCalled();
    });
  });

  describe('purpose (RGPD art. 5.2)', () => {
    it('no read without a motive: 400 for a person\'s list or a thread, nothing read, nothing logged', async () => {
      const { service, prisma, actionLog } = make();
      await expect(service.list('staff-1', { participantId: 'p-yuki' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.thread('staff-1', 'c-dm', { page: 1 })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.conversation.findMany).not.toHaveBeenCalled();
      expect(prisma.conversation.findUnique).not.toHaveBeenCalled();
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();
    });

    it('a report id goes with the « signalement » motive only, and must name a real report', async () => {
      const { service, prisma, actionLog } = make();
      await expect(service.thread('staff-1', 'c-dm', { page: 1, motive: 'securite', reportId: 'r-1' })).rejects.toBeInstanceOf(BadRequestException);
      prisma.report.findUnique.mockResolvedValueOnce(null);
      await expect(service.list('staff-1', { participantId: 'p-yuki', motive: 'signalement', reportId: 'r-x' })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.report.findUnique).toHaveBeenCalledWith({ where: { id: 'r-x' }, select: { targetType: true, targetId: true } });
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();

      await service.list('staff-1', { participantId: 'p-yuki', motive: 'signalement', reportId: 'r-1' });
      expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ targetType: 'account', metadata: { motive: 'signalement', reportId: 'r-1' } }));
    });

    it('a report backs a read only if it concerns it: 400 and nothing logged for an unrelated report', async () => {
      const { service, prisma, actionLog } = make();
      const sig = { motive: 'signalement' as const, reportId: 'r-2' };
      // a profile report on someone who is not in the conversation
      prisma.report.findUnique.mockResolvedValue({ targetType: 'profile', targetId: 'p-other' });
      prisma.conversationParticipant.findUnique.mockResolvedValue(null);
      await expect(service.thread('staff-1', 'c-dm', { page: 1, ...sig })).rejects.toThrow('Ce signalement ne concerne pas cette conversation.');
      expect(prisma.conversationParticipant.findUnique).toHaveBeenCalledWith({ where: { conversationId_accountId: { conversationId: 'c-dm', accountId: 'p-other' } }, select: { accountId: true } });
      // …or on another person than the one whose list is read
      await expect(service.list('staff-1', { participantId: 'p-yuki', ...sig })).rejects.toThrow('Ce signalement ne concerne pas cette personne.');
      // a report on a work (not a participant, not a message) backs no read of messages
      prisma.report.findUnique.mockResolvedValue({ targetType: 'work', targetId: 'w-1' });
      await expect(service.thread('staff-1', 'c-dm', { page: 1, ...sig })).rejects.toBeInstanceOf(BadRequestException);
      // a message report (MC-10) on a message of another conversation, or sent by someone else
      prisma.report.findUnique.mockResolvedValue({ targetType: 'message', targetId: 'm-9' });
      prisma.message.findFirst.mockResolvedValue(null);
      await expect(service.thread('staff-1', 'c-dm', { page: 1, ...sig })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.message.findFirst).toHaveBeenCalledWith({ where: { id: 'm-9', conversationId: 'c-dm' }, select: { id: true } });
      await expect(service.list('staff-1', { participantId: 'p-yuki', ...sig })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.message.findFirst).toHaveBeenLastCalledWith({ where: { id: 'm-9', senderId: 'p-yuki' }, select: { id: true } });

      expect(prisma.conversation.findUnique).not.toHaveBeenCalled();
      expect(prisma.conversation.findMany).not.toHaveBeenCalled();
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();
    });

    it('a related report is accepted: a participant, or one of the conversation\'s (or the person\'s) messages', async () => {
      const { service, prisma, actionLog } = make();
      const sig = { motive: 'signalement' as const, reportId: 'r-1' };
      await service.thread('staff-1', 'c-dm', { page: 1, ...sig }); // Yuki's profile, Yuki in c-dm
      await service.list('staff-1', { participantId: 'p-yuki', ...sig }); // Yuki's profile, Yuki's list
      prisma.report.findUnique.mockResolvedValue({ targetType: 'message', targetId: 'm1' });
      prisma.message.findFirst.mockResolvedValue({ id: 'm1' });
      await service.thread('staff-1', 'c-dm', { page: 1, ...sig }); // a message of c-dm
      await service.list('staff-1', { participantId: 'p-yuki', ...sig }); // a message Yuki sent
      expect(actionLog.recordOrFail.mock.calls.map((c) => c[0].metadata)).toEqual([
        expect.objectContaining({ motive: 'signalement', reportId: 'r-1' }),
        { motive: 'signalement', reportId: 'r-1' },
        expect.objectContaining({ motive: 'signalement', reportId: 'r-1' }),
        { motive: 'signalement', reportId: 'r-1' },
      ]);
    });

    it('the public salon listing needs no motive (nothing personal is read, nothing logged)', async () => {
      const { service, prisma } = make();
      prisma.conversation.findMany.mockResolvedValue([SALON]);
      await expect(service.list('staff-1', { type: 'salon' })).resolves.toMatchObject({ person: null });
    });
  });
});
