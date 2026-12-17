import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { EditeurController } from './editeur.controller';
import { MyContractsController } from './my-contracts.controller';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SessionGuard } from '../auth/guards/session.guard';

describe('EditeurController guard stack', () => {
  const r = new Reflector();
  const proto = EditeurController.prototype;

  it('defaults to verified editors for any route', () => {
    expect(r.get(ROLES_KEY, EditeurController)).toEqual(['editor']);
  });

  it('opts out only the two verification routes, explicitly', () => {
    expect(r.getAllAndOverride(ROLES_KEY, [proto.access, EditeurController])).toEqual([]);
    expect(r.getAllAndOverride(ROLES_KEY, [proto.request, EditeurController])).toEqual([]);
  });

  it('the talent radar keeps the verified-editor default (no opt-out)', () => {
    expect(r.getAllAndOverride(ROLES_KEY, [proto.talentRadar, EditeurController])).toEqual(['editor']);
  });

  it('the shortlist routes keep the verified-editor default (no opt-out)', () => {
    for (const h of [proto.shortlist, proto.addShortlist, proto.removeShortlist]) {
      expect(r.getAllAndOverride(ROLES_KEY, [h, EditeurController])).toEqual(['editor']);
    }
  });

  it('the vitrine routes keep the verified-editor default and act on the session account only', async () => {
    for (const h of [proto.vitrine, proto.setVitrine]) expect(r.getAllAndOverride(ROLES_KEY, [h, EditeurController])).toEqual(['editor']);
    const service = { vitrine: jest.fn().mockResolvedValue({ slots: [] }), setVitrine: jest.fn().mockResolvedValue({ slots: [] }) };
    const c = new EditeurController(service as never, {} as never, {} as never, {} as never, {} as never);
    await c.vitrine({ accountId: 'ed-1' } as never);
    await c.setVitrine({ accountId: 'ed-1' } as never, { workIds: ['w1'] });
    expect(service.vitrine).toHaveBeenCalledWith('ed-1');
    expect(service.setVitrine).toHaveBeenCalledWith('ed-1', ['w1']);
  });

  it('Task 33: the editorial-line routes keep the verified-editor default and act on the session account only', async () => {
    for (const h of [proto.editorialLine, proto.setEditorialLine]) expect(r.getAllAndOverride(ROLES_KEY, [h, EditeurController])).toEqual(['editor']);
    const line = { tags: ['Seinen'], profileTags: [] };
    const talents = { editorialLine: jest.fn().mockResolvedValue(line), setEditorialLine: jest.fn().mockResolvedValue(line) };
    const c = new EditeurController({} as never, talents as never, {} as never, {} as never, {} as never);
    expect(await c.editorialLine({ accountId: 'ed-1' } as never)).toBe(line);
    expect(await c.setEditorialLine({ accountId: 'ed-1' } as never, { tags: ['Seinen'] })).toBe(line);
    expect(talents.editorialLine).toHaveBeenCalledWith('ed-1');
    expect(talents.setEditorialLine).toHaveBeenCalledWith('ed-1', ['Seinen']);
  });

  it('the contract routes keep the verified-editor default (no opt-out)', () => {
    for (const h of [proto.propose, proto.contractsList, proto.moveContract, proto.talentWorks]) {
      expect(r.getAllAndOverride(ROLES_KEY, [h, EditeurController])).toEqual(['editor']);
    }
  });
});

describe('GET /editeur/talents/:id/works (CS-11)', () => {
  it("lists only a radar-eligible talent's public works, through the 18+-aware submission options", async () => {
    const talents = { assertEligible: jest.fn().mockResolvedValue(undefined) };
    const contests = { submissionOptions: jest.fn().mockResolvedValue({ works: [{ id: 'w1', title: 'Les Marées', image: null }], illustrations: [{ id: 'i1' }] }) };
    const c = new EditeurController({} as never, talents as never, {} as never, {} as never, contests as never);
    const res = await c.talentWorks({ accountId: 'ed-1', identityDegraded: false } as never, 'ta-1');
    expect(talents.assertEligible).toHaveBeenCalledWith('ed-1', 'ta-1');
    // CS-11: a work its group withdrew from the editor space is not offered.
    expect(contests.submissionOptions).toHaveBeenCalledWith('ta-1', { accountId: 'ed-1', identityDegraded: false }, { NOT: { rightsOptOuts: { has: 'espace_editeurs' } } });
    expect(res).toEqual({ items: [{ id: 'w1', title: 'Les Marées', image: null }] });
  });
});

describe('GET /editeur/trends access (PE-5)', () => {
  const guardFor = (account: { role: string; verified: boolean }) => {
    const prisma = { account: { findUniqueOrThrow: jest.fn().mockResolvedValue(account) } };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ accountId: 'a1' }) }),
      getHandler: () => EditeurController.prototype.trendsDashboard,
      getClass: () => EditeurController,
    } as unknown as ExecutionContext;
    return () => new RolesGuard(new Reflector(), prisma as never).canActivate(ctx);
  };

  it('403 for an unverified editor and for a non-editor, 200 path for a verified editor', async () => {
    await expect(guardFor({ role: 'editor', verified: false })()).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guardFor({ role: 'utilisateur', verified: false })()).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guardFor({ role: 'editor', verified: true })()).resolves.toBe(true);
  });

  it('Task 34: passes the window (30 by default) and the session account, for the radar block rule on « Nouveaux talents »', async () => {
    const trends = { trends: jest.fn().mockResolvedValue({}) };
    const c = new EditeurController({} as never, {} as never, {} as never, trends as never, {} as never);
    await c.trendsDashboard({ accountId: 'ed-1' } as never, { window: '7' });
    await c.trendsDashboard({ accountId: 'ed-1' } as never, {});
    expect(trends.trends.mock.calls.map(([q, viewer]) => [q.period.days, viewer])).toEqual([[7, 'ed-1'], [30, 'ed-1']]);
  });

  it('Task 36: the parsed query (period, filters, rows) reaches the service; a bad one is a 400 before any query', async () => {
    const trends = { trends: jest.fn().mockResolvedValue({}) };
    const c = new EditeurController({} as never, {} as never, {} as never, trends as never, {} as never);
    await c.trendsDashboard({ accountId: 'ed-1' } as never, { from: '2026-01-01', to: '2026-01-31', genre: 'josei', format: 'manga', limit: '20' });
    expect(trends.trends.mock.calls[0][0]).toMatchObject({ period: { from: '2026-01-01', to: '2026-01-31', days: 31 }, genres: ['Josei'], format: 'manga', limit: 20 });
    expect(() => c.trendsDashboard({ accountId: 'ed-1' } as never, { window: '14' })).toThrow(BadRequestException);
    expect(trends.trends).toHaveBeenCalledTimes(1);
  });

  it('Task 36 fix 2: always the publisher scope, an admin calling it included; no query param can change it', () => {
    const trends = { trends: jest.fn().mockResolvedValue({}) };
    const c = new EditeurController({} as never, {} as never, {} as never, trends as never, {} as never);
    void c.trendsDashboard({ accountId: 'admin-1' } as never, {});
    expect(trends.trends.mock.calls[0][0].scope).toBe('publisher');
    expect(() => c.trendsDashboard({ accountId: 'admin-1' } as never, { scope: 'admin' })).toThrow('Paramètre inconnu : scope.');
  });
});

describe('MyContractsController guard stack (PE-4)', () => {
  it('is session-only (any account can be the talent) and carries no role gate', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, MyContractsController)).toEqual([SessionGuard]);
    expect(new Reflector().get(ROLES_KEY, MyContractsController)).toBeUndefined();
  });

  it('scopes every route to the caller as the talent', async () => {
    const contracts = { list: jest.fn().mockResolvedValue({}), transition: jest.fn().mockResolvedValue({}) };
    const c = new MyContractsController(contracts as never);
    await c.list({ accountId: 'me' } as never, '2');
    expect(contracts.list).toHaveBeenCalledWith('talent', 'me', '2');
    await c.move({ accountId: 'me' } as never, 'c1', { status: 'signed' });
    expect(contracts.transition).toHaveBeenCalledWith('c1', 'me', 'talent', 'signed');
  });
});

describe('ContestOrganizerController guard stack (PE-6)', () => {
  it('is verified editors only, with no route opting out', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ContestOrganizerController } = require('./contest-organizer.controller');
    const r = new Reflector();
    expect(r.get(ROLES_KEY, ContestOrganizerController)).toEqual(['editor']);
    for (const k of Object.getOwnPropertyNames(ContestOrganizerController.prototype).filter((n) => n !== 'constructor' && n !== 'actor')) {
      expect(r.getAllAndOverride(ROLES_KEY, [ContestOrganizerController.prototype[k], ContestOrganizerController])).toEqual(['editor']);
    }
  });
});

describe('Task 23: every publisher-space and moderation-desk route admits an admin and a verified publisher', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ContestOrganizerController } = require('./contest-organizer.controller');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { RedactionController } = require('../redaction/redaction.controller');
  const handlers = (ctrl: { prototype: object }) =>
    Object.getOwnPropertyNames(ctrl.prototype)
      .filter((n) => n !== 'constructor' && n !== 'actor')
      .map((n) => [n, (ctrl.prototype as Record<string, unknown>)[n]] as const);
  const pass = (ctrl: object, handler: unknown, account: { role: string; verified: boolean }) => {
    const prisma = { account: { findUniqueOrThrow: jest.fn().mockResolvedValue(account) } };
    const ctx = { switchToHttp: () => ({ getRequest: () => ({ accountId: 'a1' }) }), getHandler: () => handler, getClass: () => ctrl } as unknown as ExecutionContext;
    return new RolesGuard(new Reflector(), prisma as never).canActivate(ctx);
  };
  const publisherSpace = [
    ...handlers(EditeurController).filter(([n]) => n !== 'access' && n !== 'request').map(([n, h]) => [EditeurController, n, h] as const),
    ...handlers(ContestOrganizerController).map(([n, h]) => [ContestOrganizerController, n, h] as const),
  ];

  it.each(publisherSpace.map(([c, n, h]) => [n, c, h]))('%s: admin and verified publisher pass, an unverified publisher and a member do not', async (_n, ctrl, h) => {
    await expect(pass(ctrl, h, { role: 'admin', verified: false })).resolves.toBe(true);
    await expect(pass(ctrl, h, { role: 'editor', verified: true })).resolves.toBe(true);
    await expect(pass(ctrl, h, { role: 'editor', verified: false })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(pass(ctrl, h, { role: 'utilisateur', verified: false })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('the moderation desk overview admits an admin and a maintainer, not a publisher', async () => {
    const h = RedactionController.prototype.overview;
    await expect(pass(RedactionController, h, { role: 'admin', verified: false })).resolves.toBe(true);
    await expect(pass(RedactionController, h, { role: 'maintainer', verified: false })).resolves.toBe(true);
    await expect(pass(RedactionController, h, { role: 'editor', verified: true })).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('Task 24 « À repérer » routes', () => {
  const proto = EditeurController.prototype;
  const handlers = () => [proto.scoutedList, proto.scoutState, proto.scout, proto.unscout];
  const guardFor = (handler: unknown, account: { role: string; verified: boolean }) => {
    const prisma = { account: { findUniqueOrThrow: jest.fn().mockResolvedValue(account) } };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ accountId: 'a1' }) }),
      getHandler: () => handler,
      getClass: () => EditeurController,
    } as unknown as ExecutionContext;
    return new RolesGuard(new Reflector(), prisma as never).canActivate(ctx);
  };

  it('keep the verified-editor default (no opt-out)', () => {
    for (const h of handlers()) expect(new Reflector().getAllAndOverride(ROLES_KEY, [h, EditeurController])).toEqual(['editor']);
  });

  it('refuse an unverified editor and a member, admit a verified editor and an admin', async () => {
    for (const h of handlers()) {
      await expect(guardFor(h, { role: 'editor', verified: false })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(guardFor(h, { role: 'utilisateur', verified: true })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(guardFor(h, { role: 'maintainer', verified: true })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(guardFor(h, { role: 'editor', verified: true })).resolves.toBe(true);
      await expect(guardFor(h, { role: 'admin', verified: false })).resolves.toBe(true);
    }
  });

  it('act on the session account only', async () => {
    const service = {
      scouted: jest.fn().mockResolvedValue({ items: [], total: 0, page: 2, pageSize: 12, totalPages: 0 }),
      isScouted: jest.fn().mockResolvedValue(true),
      scout: jest.fn().mockResolvedValue(undefined),
      unscout: jest.fn().mockResolvedValue(undefined),
    };
    const c = new EditeurController(service as never, {} as never, {} as never, {} as never, {} as never);
    const req = { accountId: 'ed-1' } as never;
    await c.scoutedList(req, '2');
    expect(service.scouted).toHaveBeenCalledWith('ed-1', '2');
    await expect(c.scoutState(req, 'w-1')).resolves.toEqual({ scouted: true });
    expect(service.isScouted).toHaveBeenCalledWith('ed-1', 'w-1');
    await expect(c.scout(req, { workId: 'w-1' })).resolves.toEqual({ scouted: true });
    expect(service.scout).toHaveBeenCalledWith('ed-1', 'w-1');
    await c.unscout(req, 'w-1');
    expect(service.unscout).toHaveBeenCalledWith('ed-1', 'w-1');
  });
});
