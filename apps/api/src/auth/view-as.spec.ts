import { Controller, Delete, Get, INestApplication, Patch, Post, Put, Req, UseGuards, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request = require('supertest');
const cookieParser = require('cookie-parser') as typeof import('cookie-parser');
import { VIEW_AS_READ_ONLY } from '@encre-et-plume/shared';
import { ViewAsGuard } from './guards/view-as.guard';
import { ViewAsService, VIEW_AS_TTL_S } from './view-as.service';
import { ViewAsController } from './view-as.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailVerificationService } from './email-verification.service';
import { PasswordResetService } from './password-reset.service';
import { SessionGuard, type AuthRequest } from './guards/session.guard';
import { OptionalSessionGuard } from './guards/optional-session.guard';
import { RolesGuard } from './guards/roles.guard';
import { Roles } from './decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../prisma/prisma.service';
import { ActionLogService } from '../action-log/action-log.service';
import { ListController } from '../list/list.controller';
import { ListService } from '../list/list.service';
import { EditeurController } from '../editeur/editeur.controller';
import { EditeurService } from '../editeur/editeur.service';
import { TalentsService } from '../editeur/talents.service';
import { ContractsService } from '../editeur/contracts.service';
import { TrendsService } from '../editeur/trends.service';
import { ContestsService } from '../contests/contests.service';
import { requestContext, viewingAs } from '../observability/request-context';

const SECRET = 'view-as-secret';
const ADMIN = '0190a000-0000-7000-8000-00000000000a';
const OTHER_ADMIN = '0190a000-0000-7000-8000-00000000000b';
const MEMBER = '0190a000-0000-7000-8000-000000000001';
const EDITOR = '0190a000-0000-7000-8000-000000000002';
const GONE = '0190a000-0000-7000-8000-000000000003';
const UNKNOWN = '0190a000-0000-7000-8000-0000000000ff';
const JTI = 'admin-jti';

/** A route set that only exists here: one write per verb with NO guard at all (the global guard alone must refuse
 *  them), a public read, an admin-only read, and a probe of the request's identity. */
@Controller('probe')
class ProbeController {
  calls = 0;
  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() req: AuthRequest) {
    return { accountId: req.accountId, realAccountId: req.realAccountId ?? null, als: viewingAs() ?? null };
  }
  @Get('public')
  @UseGuards(OptionalSessionGuard)
  pub(@Req() req: AuthRequest) {
    return { accountId: req.accountId ?? null };
  }
  @Get('admin')
  @UseGuards(SessionGuard, RolesGuard)
  @Roles('admin')
  adminOnly() {
    return { ok: true };
  }
  @Post('w') post() { this.calls++; }
  @Put('w') put() { this.calls++; }
  @Patch('w') patch() { this.calls++; }
  @Delete('w') del() { this.calls++; }
}

type Row = { id: string; role: string; deletedAt: Date | null; displayName: string; verified: boolean };

describe('Task 25: « Voir en tant que » (read-only, logged)', () => {
  let app: INestApplication;
  let probe: ProbeController;
  const kv = new Map<string, string>();
  const ttl = new Map<string, number>();
  const accounts = new Map<string, Row>();
  const redis = {
    get: jest.fn(async (k: string) => kv.get(k) ?? null),
    getOrThrow: jest.fn(async (k: string) => kv.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void kv.set(k, v)),
    setOrThrow: jest.fn(async (k: string, v: string, t?: number) => {
      kv.set(k, v);
      if (t) ttl.set(k, t);
    }),
    delIfEquals: jest.fn(async (k: string, v: string) => (kv.get(k) === v ? kv.delete(k) : false)),
  };
  const prisma = {
    account: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => accounts.get(where.id) ?? null),
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => accounts.get(id)).filter(Boolean)),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
        const a = accounts.get(where.id);
        if (!a) throw new Error('No Account found');
        return a;
      }),
    },
  };
  const actionLog = { record: jest.fn().mockResolvedValue(undefined), recordOrFail: jest.fn().mockResolvedValue(undefined) };
  const authService = { me: jest.fn(async (id: string) => ({ id, displayName: accounts.get(id)?.displayName, needsCguReconsent: true })) };
  const list = { getList: jest.fn().mockResolvedValue([]) };
  const talents = { list: jest.fn().mockResolvedValue({ items: [] }), addToShortlist: jest.fn() };
  const jwt = new JwtService({ secret: SECRET });
  const cookie = (sub: string, jti = JTI) => `ep_session=${jwt.sign({ sub, jti, ims: Date.now() })}`;
  const asAdmin = cookie(ADMIN);
  const start = (accountId: string, c = asAdmin) => request(app.getHttpServer()).post('/admin/view-as').set('Cookie', c).send({ accountId });

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [ViewAsController, AuthController, ListController, EditeurController, ProbeController],
      providers: [
        { provide: APP_GUARD, useClass: ViewAsGuard },
        ViewAsService,
        SessionGuard,
        OptionalSessionGuard,
        RolesGuard,
        { provide: JwtService, useValue: jwt },
        { provide: RedisService, useValue: redis },
        { provide: PrismaService, useValue: prisma },
        { provide: ActionLogService, useValue: actionLog },
        { provide: AuthService, useValue: authService },
        { provide: EmailVerificationService, useValue: {} },
        { provide: PasswordResetService, useValue: {} },
        { provide: ListService, useValue: list },
        { provide: TalentsService, useValue: talents },
        { provide: EditeurService, useValue: {} },
        { provide: ContractsService, useValue: {} },
        { provide: TrendsService, useValue: {} },
        { provide: ContestsService, useValue: {} },
      ],
    }).compile();
    app = mod.createNestApplication({ logger: false });
    app.use(cookieParser());
    // What CorrelationIdMiddleware does for every route in the app.
    app.use((_req: unknown, _res: unknown, next: () => void) => requestContext.run({ requestId: 'test' }, next));
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();
    probe = mod.get(ProbeController);
  });

  afterAll(() => app.close());

  afterEach(() => jest.spyOn(Date, 'now').mockRestore());

  beforeEach(() => {
    kv.clear();
    ttl.clear();
    accounts.clear();
    for (const r of [
      { id: ADMIN, role: 'admin', deletedAt: null, displayName: 'Awa Admin', verified: false },
      { id: OTHER_ADMIN, role: 'admin', deletedAt: null, displayName: 'Bo Admin', verified: false },
      { id: MEMBER, role: 'utilisateur', deletedAt: null, displayName: 'Mia Membre', verified: false },
      { id: EDITOR, role: 'editor', deletedAt: null, displayName: 'Éd Éditions', verified: true },
      { id: GONE, role: 'utilisateur', deletedAt: new Date(), displayName: 'Compte supprimé', verified: false },
    ]) accounts.set(r.id, r);
    jest.clearAllMocks();
    probe.calls = 0;
  });

  describe('start: POST /admin/view-as', () => {
    it('is admin only: a member is refused and nothing is stored', async () => {
      await start(EDITOR, cookie(MEMBER, 'member-jti')).expect(403);
      expect(kv.size).toBe(0);
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();
    });

    it.each([
      ['an admin account', OTHER_ADMIN, 403],
      ['the admin themself', ADMIN, 400],
      ['a deleted account', GONE, 404],
      ['an unknown account', UNKNOWN, 404],
      ['a malformed id', 'nope', 400],
    ])('refuses %s', async (_label, id, status) => {
      await start(id).expect(status);
      expect(kv.size).toBe(0);
      expect(actionLog.recordOrFail).not.toHaveBeenCalled();
    });

    it('logs admin_view_as_start (fail-closed) then stores the mode for this session only, for 60 minutes', async () => {
      await start(MEMBER).expect(204);
      expect(actionLog.recordOrFail).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: ADMIN, action: 'admin_view_as_start', targetType: 'account', targetId: MEMBER, metadata: { expiresAt: expect.any(String) } }),
      );
      expect([...kv.keys()]).toEqual([`view-as:${JTI}`]);
      expect(ttl.get(`view-as:${JTI}`)).toBe(VIEW_AS_TTL_S);
      expect(VIEW_AS_TTL_S).toBe(3600);
    });

    it('never starts without its log line', async () => {
      actionLog.recordOrFail.mockRejectedValueOnce(new Error('db down'));
      const res = await start(MEMBER);
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(kv.size).toBe(0);
    });
  });

  describe('while on', () => {
    beforeEach(async () => {
      await start(MEMBER).expect(204);
      jest.clearAllMocks();
    });

    it('every read resolves as the target, the real admin id stays on the request and in the request context', async () => {
      const res = await request(app.getHttpServer()).get('/probe/me').set('Cookie', asAdmin).expect(200);
      expect(res.body).toEqual({ accountId: MEMBER, realAccountId: ADMIN, als: { adminId: ADMIN, targetId: MEMBER } });
      const pub = await request(app.getHttpServer()).get('/probe/public').set('Cookie', asAdmin).expect(200);
      expect(pub.body.accountId).toBe(MEMBER);
    });

    it('GET /me/list serves the target’s list', async () => {
      await request(app.getHttpServer()).get('/me/list').set('Cookie', asAdmin).expect(200);
      expect(list.getList).toHaveBeenCalledWith(MEMBER);
    });

    it('the publisher shortlist is the viewed publisher’s, and staff routes follow the target’s role', async () => {
      await request(app.getHttpServer()).post('/admin/view-as/stop').set('Cookie', asAdmin).expect(204);
      await start(EDITOR).expect(204);
      await request(app.getHttpServer()).get('/editeur/shortlist').set('Cookie', asAdmin).expect(200);
      expect(talents.list).toHaveBeenCalledWith(EDITOR, expect.anything(), undefined, undefined, { shortlistOnly: true });
      await request(app.getHttpServer()).get('/probe/admin').set('Cookie', asAdmin).expect(403);
    });

    it('an admin viewing a member reaches no admin route', async () => {
      await request(app.getHttpServer()).get('/probe/admin').set('Cookie', asAdmin).expect(403);
    });

    it('GET /auth/me answers the target with the viewAs marker (and no blocking CGU re-consent)', async () => {
      const res = await request(app.getHttpServer()).get('/auth/me').set('Cookie', asAdmin).expect(200);
      expect(authService.me).toHaveBeenCalledWith(MEMBER);
      expect(res.body).toMatchObject({ id: MEMBER, viewAs: { by: 'Awa Admin' }, needsCguReconsent: false });
    });

    it.each(['post', 'put', 'patch', 'delete'] as const)('a %s answers 403 « Lecture seule », even on a route with no guard', async (verb) => {
      const res = await request(app.getHttpServer())[verb]('/probe/w').set('Cookie', asAdmin).expect(403);
      expect(res.body).toMatchObject({ message: 'Lecture seule', error: VIEW_AS_READ_ONLY });
      expect(probe.calls).toBe(0);
    });

    it('a real write route is refused before its handler (À repérer)', async () => {
      await request(app.getHttpServer()).post('/editeur/shortlist').set('Cookie', asAdmin).send({ talentId: EDITOR }).expect(403);
      expect(talents.addToShortlist).not.toHaveBeenCalled();
    });

    it('cannot re-target or nest: starting again is a write', async () => {
      await start(EDITOR).expect(403);
      expect(JSON.parse(kv.get(`view-as:${JTI}`)!).targetId).toBe(MEMBER);
    });

    it('only this session is in the mode: another session of the same admin acts as the admin', async () => {
      const other = cookie(ADMIN, 'other-jti');
      const res = await request(app.getHttpServer()).get('/probe/me').set('Cookie', other).expect(200);
      expect(res.body.accountId).toBe(ADMIN);
      await request(app.getHttpServer()).post('/probe/w').set('Cookie', other).expect(201);
    });

    it('a forged or foreign token never reaches the mode', async () => {
      const forged = `ep_session=${new JwtService({ secret: 'other' }).sign({ sub: ADMIN, jti: JTI })}`;
      await request(app.getHttpServer()).get('/probe/me').set('Cookie', forged).expect(401);
      // Someone else's token carrying this jti: the stored admin is not them, so no mode (and no swap).
      const res = await request(app.getHttpServer()).get('/probe/me').set('Cookie', cookie(OTHER_ADMIN, JTI)).expect(200);
      expect(res.body.accountId).toBe(OTHER_ADMIN);
    });

    it('a Redis outage never lets a write through', async () => {
      redis.getOrThrow.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const res = await request(app.getHttpServer()).post('/probe/w').set('Cookie', asAdmin);
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(probe.calls).toBe(0);
    });
  });

  describe('stop and expiry', () => {
    beforeEach(async () => {
      await start(MEMBER).expect(204);
      jest.clearAllMocks();
    });

    it('POST /admin/view-as/stop ends the mode and logs admin_view_as_end', async () => {
      await request(app.getHttpServer()).post('/admin/view-as/stop').set('Cookie', asAdmin).expect(204);
      expect(kv.size).toBe(0);
      expect(actionLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: ADMIN, action: 'admin_view_as_end', targetType: 'account', targetId: MEMBER, metadata: { reason: 'stop' } }),
      );
      const res = await request(app.getHttpServer()).get('/probe/me').set('Cookie', asAdmin).expect(200);
      expect(res.body.accountId).toBe(ADMIN);
    });

    it('stop outside the mode is a no-op (no end line)', async () => {
      await request(app.getHttpServer()).post('/admin/view-as/stop').set('Cookie', asAdmin).expect(204);
      jest.clearAllMocks();
      await request(app.getHttpServer()).post('/admin/view-as/stop').set('Cookie', asAdmin).expect(204);
      expect(actionLog.record).not.toHaveBeenCalled();
    });

    it('logout stays open, ends the mode, and logs the logout as the real admin', async () => {
      await request(app.getHttpServer()).post('/auth/logout').set('Cookie', asAdmin).expect(204);
      expect(kv.has(`view-as:${JTI}`)).toBe(false);
      expect(actionLog.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: ADMIN, action: 'admin_view_as_end', metadata: { reason: 'logout' } }));
      expect(actionLog.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: ADMIN, action: 'logout' }));
      expect(actionLog.record).not.toHaveBeenCalledWith(expect.objectContaining({ actorId: MEMBER }));
    });

    it('expires on its own after 60 minutes (and says so in the log)', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now + VIEW_AS_TTL_S * 1000);
      const res = await request(app.getHttpServer()).get('/probe/me').set('Cookie', asAdmin).expect(200);
      expect(res.body.accountId).toBe(ADMIN);
      expect(kv.size).toBe(0);
      expect(actionLog.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_view_as_end', metadata: { reason: 'expired' } }));
    });

    it('losing the admin role ends it at the next request', async () => {
      accounts.set(ADMIN, { ...accounts.get(ADMIN)!, role: 'maintainer' });
      const res = await request(app.getHttpServer()).get('/probe/me').set('Cookie', asAdmin).expect(200);
      expect(res.body).toMatchObject({ accountId: ADMIN, realAccountId: null });
      expect(kv.size).toBe(0);
      expect(actionLog.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_view_as_end', metadata: { reason: 'revoked' } }));
    });

    it('a target deleted or promoted to admin meanwhile ends it', async () => {
      accounts.set(MEMBER, { ...accounts.get(MEMBER)!, role: 'admin' });
      const res = await request(app.getHttpServer()).get('/probe/me').set('Cookie', asAdmin).expect(200);
      expect(res.body.accountId).toBe(ADMIN);
      expect(kv.size).toBe(0);
    });

    it('two concurrent ends write one end line', async () => {
      await Promise.all([
        request(app.getHttpServer()).post('/admin/view-as/stop').set('Cookie', asAdmin),
        request(app.getHttpServer()).post('/admin/view-as/stop').set('Cookie', asAdmin),
      ]);
      expect(actionLog.record.mock.calls.filter(([e]) => e.action === 'admin_view_as_end')).toHaveLength(1);
    });
  });
});
