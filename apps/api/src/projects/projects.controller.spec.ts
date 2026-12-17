import { Test, TestingModule } from '@nestjs/testing';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { BadRequestException, NotFoundException, RequestMethod } from '@nestjs/common';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { PagesService } from './pages.service';
import { ProjectChatService } from './project-chat.service';
import { ProjectDeletionService } from './project-deletion.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { DeleteProjectDto } from './dto/delete-project.dto';

describe('ProjectsController', () => {
  let controller: ProjectsController;
  let service: { getMine: jest.Mock; getWorkspace: jest.Mock; updateInfo: jest.Mock; setArchived: jest.Mock };
  let pages: { createPage: jest.Mock; listRelay: jest.Mock };
  let chat: { list: jest.Mock; send: jest.Mock };
  let deletion: { remove: jest.Mock; preview: jest.Mock };

  beforeEach(async () => {
    service = {
      getMine: jest.fn().mockResolvedValue({ items: [] }),
      getWorkspace: jest.fn().mockResolvedValue({ id: 'p' }),
      updateInfo: jest.fn().mockResolvedValue({ title: 'x' }),
      setArchived: jest.fn().mockResolvedValue({ archivedAt: null }),
    };
    pages = {
      createPage: jest.fn().mockResolvedValue({ id: 'page-1' }),
      listRelay: jest.fn().mockResolvedValue({ events: [], nextCursor: null, heldSince: {} }),
    };
    chat = {
      list: jest.fn().mockResolvedValue({ items: [], nextCursor: null, conversationId: 'conv-1', canPost: true }),
      send: jest.fn().mockResolvedValue({ id: 'msg-1' }),
    };
    deletion = {
      remove: jest.fn().mockResolvedValue({ deletedAt: 'x', purgeAt: 'y' }),
      preview: jest.fn().mockResolvedValue({ published: 0, scheduled: 0, openCalls: 0, members: 0, purgeAt: 'y' }),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ProjectsController],
      providers: [
        { provide: ProjectsService, useValue: service },
        { provide: PagesService, useValue: pages },
        { provide: ProjectChatService, useValue: chat },
        { provide: ProjectDeletionService, useValue: deletion },
      ],
    })
      .overrideGuard(SessionGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get<ProjectsController>(ProjectsController);
  });

  it('is guarded by SessionGuard (401 without a session)', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ProjectsController) as unknown[] | undefined;
    expect(guards).toEqual([SessionGuard]);
  });

  it('passes the session accountId + parsed query to the service', async () => {
    await controller.mine({ accountId: 'acc-me' } as never, { scope: 'all', status: 'en-pause', type: 'manga', q: ' brume ', page: '2' });
    expect(service.getMine).toHaveBeenCalledWith('acc-me', {
      scope: 'all',
      status: 'en-pause',
      type: 'manga',
      q: 'brume',
      page: 2,
      sort: 'activite',
      archived: false,
      deleted: false,
    });
  });

  it('defaults to the legacy picker query when no params are passed', async () => {
    await controller.mine({ accountId: 'acc-me' } as never, {});
    expect(service.getMine).toHaveBeenCalledWith('acc-me', {
      scope: 'projects',
      status: 'tous',
      type: 'tous',
      q: undefined,
      page: 1,
      sort: 'activite',
      archived: false,
      deleted: false,
    });
  });

  // ── CS-16 « Supprimer le projet » ──────────────────────────────────────────
  it('DELETE /projects/:slug hands the typed title and the acknowledgement to the service (re-checked there)', async () => {
    await controller.remove({ accountId: 'acc-me' } as never, 'brume', { title: 'Brume', acknowledge: true });
    expect(deletion.remove).toHaveBeenCalledWith('acc-me', 'brume', { title: 'Brume', acknowledge: true });
    expect(Reflect.getMetadata(METHOD_METADATA, ProjectsController.prototype.remove)).toBe(RequestMethod.DELETE);
  });

  // Fix round 1: Express 5 leaves req.body undefined on a bodiless DELETE and the pipe hands it back as is.
  it('a bodiless DELETE reaches the service with an empty confirmation (its French 400, after the 404/403), never a 500', async () => {
    await controller.remove({ accountId: 'acc-me' } as never, 'brume', undefined as never);
    expect(deletion.remove).toHaveBeenCalledWith('acc-me', 'brume', { title: undefined, acknowledge: undefined });
    // the default value keeps the DTO type the global pipe validates against
    expect(Reflect.getMetadata('design:paramtypes', ProjectsController.prototype, 'remove')[2]).toBe(DeleteProjectDto);
  });

  it('a stranger\'s bodiless DELETE is the 404 that hides the project, not a crash', async () => {
    const prisma = { project: { findUnique: jest.fn().mockResolvedValue({ id: 'p', slug: 'brume', title: 'Brume', ownerId: 'acc-owner', deletedAt: null, work: { creators: [{ accountId: 'acc-owner', groupRole: 'leader', permissions: [] }] } }) } };
    const real = new ProjectDeletionService(prisma as never, {} as never, {} as never, {} as never, {} as never);
    const c = new ProjectsController(service as never, pages as never, chat as never, real);
    await expect(c.remove({ accountId: 'acc-stranger' } as never, 'brume', undefined as never)).rejects.toBeInstanceOf(NotFoundException);
    await expect(c.remove({ accountId: 'acc-owner' } as never, 'brume', undefined as never)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('GET /projects/:slug/deletion gives the confirm dialog its counts', async () => {
    await controller.deletionPreview({ accountId: 'acc-me' } as never, 'brume');
    expect(deletion.preview).toHaveBeenCalledWith('acc-me', 'brume');
    expect(Reflect.getMetadata(PATH_METADATA, ProjectsController.prototype.deletionPreview)).toBe(':slug/deletion');
    expect(Reflect.getMetadata(METHOD_METADATA, ProjectsController.prototype.deletionPreview)).toBe(RequestMethod.GET);
  });

  // ── CS-2 workspace routes ──────────────────────────────────────────────────
  it('GET :slug → getWorkspace(accountId, slug)', async () => {
    await controller.workspace({ accountId: 'acc-me' } as never, 'lames-de-brume');
    expect(service.getWorkspace).toHaveBeenCalledWith('acc-me', 'lames-de-brume');
  });

  it('PATCH :slug → updateInfo(accountId, slug, body)', async () => {
    await controller.updateInfo({ accountId: 'acc-me' } as never, 'lames-de-brume', { title: 'Neuf' } as never);
    expect(service.updateInfo).toHaveBeenCalledWith('acc-me', 'lames-de-brume', { title: 'Neuf' });
  });

  it('POST :slug/pages → pages.createPage(accountId, slug, body)', async () => {
    await controller.createPage({ accountId: 'acc-me' } as never, 'lames-de-brume', { stage: 'nemu' } as never);
    expect(pages.createPage).toHaveBeenCalledWith('acc-me', 'lames-de-brume', { stage: 'nemu' });
  });

  // ── Studio 3A Archiver / Restaurer ───────────────────────────────────────
  it('POST :slug/archive → setArchived(accountId, slug, true); DELETE → false', async () => {
    await controller.archive({ accountId: 'acc-me' } as never, 'lames-de-brume');
    expect(service.setArchived).toHaveBeenCalledWith('acc-me', 'lames-de-brume', true);
    await controller.restore({ accountId: 'acc-me' } as never, 'lames-de-brume');
    expect(service.setArchived).toHaveBeenLastCalledWith('acc-me', 'lames-de-brume', false);
  });

  // ── CS-16, owner decision 2026-12-15 (Q1): no restore of a deleted project ──
  it('no route answers POST :slug/restore (a deleted project is purged, never restored)', () => {
    const proto = ProjectsController.prototype as unknown as Record<string, unknown>;
    const routes = Object.getOwnPropertyNames(proto)
      .filter((k) => typeof proto[k] === 'function' && Reflect.getMetadata(PATH_METADATA, proto[k] as object) !== undefined)
      .map((k) => [Reflect.getMetadata(METHOD_METADATA, proto[k] as object), Reflect.getMetadata(PATH_METADATA, proto[k] as object)]);
    expect(routes.length).toBeGreaterThan(5);
    expect(routes).not.toContainEqual([RequestMethod.POST, ':slug/restore']);
  });

  // ── CS-8 discussion routes ─────────────────────────────────────────────────
  it('GET :slug/messages → chat.list(accountId, slug, { cursor, limit })', async () => {
    await controller.messages({ accountId: 'acc-me' } as never, 'lames-de-brume', 'msg-9', '10');
    expect(chat.list).toHaveBeenCalledWith('acc-me', 'lames-de-brume', { cursor: 'msg-9', limit: 10 });
  });

  it('GET :slug/messages ignores a non-numeric limit (service default wins)', async () => {
    await controller.messages({ accountId: 'acc-me' } as never, 'lames-de-brume', undefined, 'abc');
    expect(chat.list).toHaveBeenCalledWith('acc-me', 'lames-de-brume', { cursor: undefined, limit: undefined });
  });

  it('POST :slug/messages → chat.send(accountId, slug, body)', async () => {
    await controller.sendMessage({ accountId: 'acc-me' } as never, 'lames-de-brume', { text: 'Salut' } as never);
    expect(chat.send).toHaveBeenCalledWith('acc-me', 'lames-de-brume', { text: 'Salut' });
  });

  // ── Studio 2C « Journal du relais » ────────────────────────────────────────
  it('GET :slug/relay → pages.listRelay(accountId, slug, { chapterId, cursor })', async () => {
    await controller.relay({ accountId: 'acc-me' } as never, 'lames-de-brume', 'ch-1', 'ev-9');
    expect(pages.listRelay).toHaveBeenCalledWith('acc-me', 'lames-de-brume', { chapterId: 'ch-1', cursor: 'ev-9' });
  });
});
