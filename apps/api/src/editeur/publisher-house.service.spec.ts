import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PublisherHouseService, houseNameOf, shownHouseName } from './publisher-house.service';
import { requestContext } from '../observability/request-context';

const NOW = new Date('2026-12-17T10:00:00.000Z');
const house = (over = {}) => ({
  id: 'h1', accountId: 'ed', name: 'Maison Kodama', website: null, description: null, logoUrl: null,
  pendingName: null, pendingNameAt: null, createdAt: NOW, updatedAt: NOW, ...over,
});

function build() {
  const tx = {
    publisherHouse: {
      findUnique: jest.fn().mockResolvedValue(house({ pendingName: 'Kodama Manga', pendingNameAt: NOW })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(house({ name: 'Kodama Manga' })),
    },
    editorPick: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    publisherHouse: {
      findUnique: jest.fn().mockResolvedValue(house()),
      upsert: jest.fn().mockResolvedValue(house({ name: 'Kana' })),
      update: jest.fn((a: { data: object }) => Promise.resolve(house(a.data))),
    },
    editorVerificationRequest: { findFirst: jest.fn().mockResolvedValue(null) },
    account: { findUnique: jest.fn().mockResolvedValue({ role: 'editor', displayName: 'Kana' }) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const media = {
    getForOwner: jest.fn().mockResolvedValue({ id: 'm1', kind: 'house_logo', status: 'ready', variants: { web: 'https://cdn/house_logo/ed/m1/web.webp' } }),
    deleteOwnerAvatarMedia: jest.fn().mockResolvedValue(undefined),
  };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const actionLog = { recordOrFail: jest.fn().mockResolvedValue(undefined) };
  const service = new PublisherHouseService(prisma as never, media as never, notifications as never, actionLog as never);
  return { prisma, tx, media, notifications, actionLog, service };
}

describe('house name (Task 35: the one reader)', () => {
  it('the house name first, else the approved request, else the account name', async () => {
    const { prisma } = build();
    await expect(houseNameOf(prisma as never, 'ed')).resolves.toBe('Maison Kodama');
    prisma.publisherHouse.findUnique.mockResolvedValue(null);
    prisma.editorVerificationRequest.findFirst.mockResolvedValue({ houseName: 'Ancien nom' });
    await expect(houseNameOf(prisma as never, 'ed')).resolves.toBe('Ancien nom');
    expect(prisma.editorVerificationRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { accountId: 'ed', status: 'approved' } }));
    prisma.editorVerificationRequest.findFirst.mockResolvedValue(null);
    await expect(houseNameOf(prisma as never, 'ed')).resolves.toBe('Kana');
  });

  it('shownHouseName: the house row wins, even erased (empty), over the request', () => {
    expect(shownHouseName({ name: 'Neuf' }, 'Ancien')).toBe('Neuf');
    expect(shownHouseName({ name: '' }, 'Ancien')).toBe('');
    expect(shownHouseName(null, 'Ancien')).toBe('Ancien');
    expect(shownHouseName(undefined, undefined)).toBeNull();
  });
});

describe('PublisherHouseService, the publisher side (Task 35)', () => {
  it('reads its own house', async () => {
    const { service, prisma } = build();
    await expect(service.get('ed')).resolves.toEqual({
      house: { name: 'Maison Kodama', website: null, description: null, logoUrl: null, pendingName: null, pendingNameAt: null },
    });
    expect(prisma.publisherHouse.findUnique).toHaveBeenCalledWith({ where: { accountId: 'ed' } });
  });

  it('a verified publisher without a row (flagged before houses existed) gets one, named the usual way; an admin has none', async () => {
    const { service, prisma } = build();
    prisma.publisherHouse.findUnique.mockResolvedValue(null);
    await expect(service.get('ed')).resolves.toMatchObject({ house: { name: 'Kana' } });
    expect(prisma.publisherHouse.upsert).toHaveBeenCalledWith({ where: { accountId: 'ed' }, create: { accountId: 'ed', name: 'Kana' }, update: {} });
    prisma.account.findUnique.mockResolvedValue({ role: 'admin', displayName: 'Sam' });
    prisma.publisherHouse.upsert.mockClear();
    await expect(service.get('adm')).resolves.toEqual({ house: null });
    expect(prisma.publisherHouse.upsert).not.toHaveBeenCalled();
    await expect(service.update('adm', { website: null })).rejects.toThrow(new NotFoundException("Les comptes admin n'ont pas de maison."));
    await expect(service.requestNameChange('adm', 'X')).rejects.toThrow(NotFoundException);
    await expect(service.cancelNameChange('adm')).rejects.toThrow(NotFoundException);
  });

  it('Task 25: an admin viewing the site as a publisher without a row sees the house named the usual way, nothing is created', async () => {
    const { service, prisma } = build();
    prisma.publisherHouse.findUnique.mockResolvedValue(null);
    const r = await requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: 'ed' } }, () => service.get('ed'));
    expect(r).toEqual({ house: { name: 'Kana', website: null, description: null, logoUrl: null, pendingName: null, pendingNameAt: null } });
    expect(prisma.publisherHouse.upsert).not.toHaveBeenCalled();
  });

  it('saves the site and the presentation directly (trimmed, blank = none); an absent key is left as is', async () => {
    const { service, prisma, media } = build();
    const r = await service.update('ed', { website: ' https://kodama.fr ', description: '  Seinen et josei.  ' });
    expect(prisma.publisherHouse.update).toHaveBeenCalledWith({ where: { id: 'h1' }, data: { website: 'https://kodama.fr', description: 'Seinen et josei.' } });
    expect(r.house).toMatchObject({ website: 'https://kodama.fr', description: 'Seinen et josei.' });
    await service.update('ed', { description: '   ' });
    expect(prisma.publisherHouse.update).toHaveBeenLastCalledWith({ where: { id: 'h1' }, data: { description: null } });
    expect(media.deleteOwnerAvatarMedia).not.toHaveBeenCalled();
  });

  it('only an https site is stored, whatever reaches the service', async () => {
    const { service, prisma } = build();
    await expect(service.update('ed', { website: 'http://kodama.fr' })).rejects.toThrow(BadRequestException);
    await expect(service.update('ed', { website: 'javascript:alert(1)' })).rejects.toThrow(BadRequestException);
    expect(prisma.publisherHouse.update).not.toHaveBeenCalled();
  });

  it('sets the logo from its own ready house_logo upload, then drops the older logo files', async () => {
    const { service, prisma, media } = build();
    const r = await service.update('ed', { logoMediaId: 'm1' });
    expect(media.getForOwner).toHaveBeenCalledWith('ed', 'm1');
    expect(prisma.publisherHouse.update).toHaveBeenCalledWith({ where: { id: 'h1' }, data: { logoUrl: 'https://cdn/house_logo/ed/m1/web.webp' } });
    expect(r.house?.logoUrl).toBe('https://cdn/house_logo/ed/m1/web.webp');
    expect(media.deleteOwnerAvatarMedia).toHaveBeenCalledWith('ed', 'm1', 'house_logo');
  });

  it('refuses another kind of media or one still processing; someone else\'s media is refused by the media service', async () => {
    const { service, prisma, media } = build();
    media.getForOwner.mockResolvedValueOnce({ id: 'm2', kind: 'avatar', status: 'ready', variants: { web: 'x' } });
    await expect(service.update('ed', { logoMediaId: 'm2' })).rejects.toThrow(BadRequestException);
    media.getForOwner.mockResolvedValueOnce({ id: 'm3', kind: 'house_logo', status: 'pending', variants: {} });
    await expect(service.update('ed', { logoMediaId: 'm3' })).rejects.toThrow(ConflictException);
    media.getForOwner.mockRejectedValueOnce(new ForbiddenException());
    await expect(service.update('ed', { logoMediaId: 'm4' })).rejects.toThrow(ForbiddenException);
    expect(prisma.publisherHouse.update).not.toHaveBeenCalled();
  });

  it('« Retirer le logo »: clears the column first, then deletes every logo file', async () => {
    const { service, prisma, media } = build();
    await service.update('ed', { logoMediaId: null });
    expect(prisma.publisherHouse.update).toHaveBeenCalledWith({ where: { id: 'h1' }, data: { logoUrl: null } });
    expect(media.deleteOwnerAvatarMedia).toHaveBeenCalledWith('ed', undefined, 'house_logo');
    expect(prisma.publisherHouse.update.mock.invocationCallOrder[0]).toBeLessThan(media.deleteOwnerAvatarMedia.mock.invocationCallOrder[0]);
  });

  it('a name change waits for an admin: the name stays, the request is stored (trimmed) with its date', async () => {
    const { service, prisma } = build();
    const r = await service.requestNameChange('ed', '  Kodama Manga ');
    expect(prisma.publisherHouse.update).toHaveBeenCalledWith({ where: { id: 'h1' }, data: { pendingName: 'Kodama Manga', pendingNameAt: expect.any(Date) } });
    expect(r.house).toMatchObject({ name: 'Maison Kodama', pendingName: 'Kodama Manga' });
  });

  it('the current name, or a blank one, is not a change', async () => {
    const { service, prisma } = build();
    await expect(service.requestNameChange('ed', ' Maison Kodama ')).rejects.toThrow(new BadRequestException("C'est déjà le nom de votre maison."));
    await expect(service.requestNameChange('ed', '   ')).rejects.toThrow(BadRequestException);
    expect(prisma.publisherHouse.update).not.toHaveBeenCalled();
  });

  it('« Annuler la demande » clears the waiting name', async () => {
    const { service, prisma } = build();
    prisma.publisherHouse.findUnique.mockResolvedValue(house({ pendingName: 'Kodama Manga', pendingNameAt: NOW }));
    const r = await service.cancelNameChange('ed');
    expect(prisma.publisherHouse.update).toHaveBeenCalledWith({ where: { id: 'h1' }, data: { pendingName: null, pendingNameAt: null } });
    expect(r.house?.pendingName).toBeNull();
  });
});

describe('PublisherHouseService, the admin decision (Task 35)', () => {
  it('« Valider »: in one transaction, the name becomes the requested one (if it is still the one shown), the vitrine blurbs follow, the log is written', async () => {
    const { service, tx, actionLog, notifications } = build();
    tx.editorPick.findMany.mockResolvedValue([{ id: 'p1', work: { title: 'Les Marées' } }]);
    const r = await service.decideName('ed', 'admin-1', { decision: 'approve', name: 'Kodama Manga' });
    expect(tx.publisherHouse.updateMany).toHaveBeenCalledWith({
      where: { accountId: 'ed', pendingName: 'Kodama Manga' },
      data: { name: 'Kodama Manga', pendingName: null, pendingNameAt: null },
    });
    expect(tx.editorPick.findMany).toHaveBeenCalledWith({ where: { editorId: 'ed' }, select: { id: true, work: { select: { title: true } } } });
    expect(tx.editorPick.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { blurb: '« Les Marées » repéré par Kodama Manga' } });
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(
      { actorId: 'admin-1', action: 'house_name_decided', targetType: 'account', targetId: 'ed', metadata: { action: 'approve', from: 'Maison Kodama', to: 'Kodama Manga' } },
      tx,
    );
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: 'ed', type: 'editor_verification', refId: 'h1', sourceUserId: 'admin-1', message: 'Le nouveau nom de votre maison est validé.',
    });
    expect(r.house?.name).toBe('Kodama Manga');
  });

  it('« Refuser »: needs a reason, keeps the name, clears the request, logs it and tells the publisher why', async () => {
    const { service, tx, actionLog, notifications } = build();
    await expect(service.decideName('ed', 'admin-1', { decision: 'refuse', name: 'Kodama Manga', reason: '  ' })).rejects.toThrow(BadRequestException);
    expect(tx.publisherHouse.updateMany).not.toHaveBeenCalled();
    await service.decideName('ed', 'admin-1', { decision: 'refuse', name: 'Kodama Manga', reason: ' Nom déjà pris ' });
    expect(tx.publisherHouse.updateMany).toHaveBeenCalledWith({ where: { accountId: 'ed', pendingName: 'Kodama Manga' }, data: { pendingName: null, pendingNameAt: null } });
    expect(tx.editorPick.findMany).not.toHaveBeenCalled();
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { action: 'refuse', from: 'Maison Kodama', to: 'Kodama Manga', reason: 'Nom déjà pris' } }),
      tx,
    );
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ message: 'Le nouveau nom de votre maison est refusé : Nom déjà pris' }));
  });

  it('a stale decision (cancelled, replaced or already decided since the admin opened it) is a 409: no log, no notice', async () => {
    const { service, tx, actionLog, notifications } = build();
    tx.publisherHouse.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.decideName('ed', 'admin-1', { decision: 'approve', name: 'Kodama Manga' })).rejects.toThrow(ConflictException);
    expect(actionLog.recordOrFail).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('no house: 404', async () => {
    const { service, tx } = build();
    tx.publisherHouse.findUnique.mockResolvedValue(null);
    await expect(service.decideName('ed', 'admin-1', { decision: 'approve', name: 'X' })).rejects.toThrow(NotFoundException);
  });

  it('a failing log rolls the decision back (it runs inside the transaction)', async () => {
    const { service, actionLog, notifications } = build();
    actionLog.recordOrFail.mockRejectedValue(new Error('db down'));
    await expect(service.decideName('ed', 'admin-1', { decision: 'approve', name: 'Kodama Manga' })).rejects.toThrow('db down');
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('a failing notice never undoes the decision', async () => {
    const { service, notifications } = build();
    notifications.create.mockRejectedValue(new Error('x'));
    await expect(service.decideName('ed', 'admin-1', { decision: 'approve', name: 'Kodama Manga' })).resolves.toMatchObject({ house: { name: 'Kodama Manga' } });
  });
});
