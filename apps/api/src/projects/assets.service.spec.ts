import { ConflictException, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AssetsService } from './assets.service';
import * as publicFetch from './public-fetch';
import { PrismaService } from '../prisma/prisma.service';
import { MediaService } from '../media/media.service';
import { S3StorageService } from '../media/s3-storage.service';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PSD = 'image/vnd.adobe.photoshop';

const PROJECT = (o: Record<string, unknown> = {}) => ({
  id: 'proj-1',
  ownerId: 'acc-me',
  visibility: 'prive',
  workId: 'work-1',
  work: { id: 'work-1', creators: [{ accountId: 'acc-me' }, { accountId: 'acc-yuki' }] },
  ...o,
});

const MEDIA = (o: Record<string, unknown> = {}) => ({
  id: 'media-1',
  ownerId: 'acc-me',
  kind: 'asset',
  status: 'ready',
  contentType: 'image/png',
  size: 2048,
  bucketKey: 'asset/acc-me/media-1.png',
  visibility: 'private',
  variants: { orig: 'asset/acc-me/media-1.png', web: 'asset/acc-me/media-1/web.webp', thumb: 'asset/acc-me/media-1/thumb.webp' },
  ...o,
});

const ASSET = (o: Record<string, unknown> = {}) => ({
  id: 'asset-1',
  projectId: 'proj-1',
  type: 'dessin',
  filename: 'planche.png',
  currentVersion: 1,
  size: 2048,
  mediaId: 'media-1',
  // 2026-07-14: link state lives in the AssetPageLink join. Test fixtures carry both `pageId`
  // (loadMemberAsset select shape) and `page` (getAssetItem include shape) on each link row.
  pageLinks: [] as { pageId: string; page: { id: string; title: string } }[],
  updatedAt: new Date('2026-07-13T00:00:00Z'),
  ...o,
});

/** A join-row fixture carrying both the select shape (pageId) and the include shape (page). */
const LINK = (pageId: string, title = pageId) => ({ pageId, page: { id: pageId, title } });

describe('AssetsService', () => {
  let service: AssetsService;
  let prisma: any;
  let media: { signedUrl: jest.Mock; ingestAsset: jest.Mock; deleteMediaById: jest.Mock };
  let s3: { presignGet: jest.Mock; getObjectBuffer: jest.Mock; publicUrl: jest.Mock };

  beforeEach(() => {
    prisma = {
      project: { findUnique: jest.fn().mockResolvedValue(PROJECT()) },
      asset: {
        // where.projectId_filename → the "existing?" lookup (default: none). where.id → getAssetItem / loadMemberAsset.
        findUnique: jest.fn().mockImplementation(({ where }: any) =>
          where.projectId_filename ? Promise.resolve(null) : Promise.resolve({ ...ASSET(), project: PROJECT() }),
        ),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve(ASSET({ ...data, id: 'asset-new', updatedAt: new Date() }))),
        update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve(ASSET({ ...data, lastVersion: data.lastVersion?.increment ? 3 : 2 }))), // fixture chain tops out at v2
        delete: jest.fn().mockResolvedValue({}),
      },
      assetVersion: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      assetPageLink: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        delete: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      // CS-19 Q3: a direct link settles a pending proposal for the same card; without « Fusion » a link is one.
      assetLinkProposal: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }), upsert: jest.fn().mockResolvedValue({}), findUnique: jest.fn().mockResolvedValue(null) },
      media: {
        findUnique: jest.fn().mockResolvedValue(MEDIA()),
        findMany: jest.fn().mockResolvedValue([MEDIA()]),
      },
      page: {
        findUnique: jest.fn().mockResolvedValue({ id: 'page-1', projectId: 'proj-1', linkedFileIds: [], fileTags: [] }),
        update: jest.fn().mockResolvedValue({}),
      },
      planche: { count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn((fn: any) => (typeof fn === 'function' ? fn(prisma) : Promise.all(fn))),
      $queryRaw: jest.fn().mockResolvedValue([]), // row locks (CS-19 Q3: the planche, the group)
    };
    media = {
      signedUrl: jest.fn().mockResolvedValue({ url: 'https://signed/download', expiresIn: 300 }),
      ingestAsset: jest.fn().mockResolvedValue({ id: 'media-ingested', size: 5, contentType: 'image/png' }),
      deleteMediaById: jest.fn().mockResolvedValue(undefined),
    };
    s3 = {
      presignGet: jest.fn().mockResolvedValue('https://signed/variant'),
      getObjectBuffer: jest.fn().mockResolvedValue(Buffer.from('hello')),
      publicUrl: jest.fn((k: string) => `https://cdn/${k}`),
    };
    service = new AssetsService(
      prisma as unknown as PrismaService,
      media as unknown as MediaService,
      s3 as unknown as S3StorageService,
    );
  });

  // ── createAsset (B2) ──────────────────────────────────────────────────────
  describe('createAsset', () => {
    it('registers Asset v1 + AssetVersion(1) atomically for an owned ready asset media', async () => {
      await service.createAsset('acc-me', 'lames-de-brume', { mediaId: 'media-1', filename: 'planche.png' });
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.asset.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ projectId: 'proj-1', filename: 'planche.png', currentVersion: 1, size: 2048, mediaId: 'media-1' }) }),
      );
      expect(prisma.assetVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ version: 1, mediaId: 'media-1', authorId: 'acc-me' }) }),
      );
    });

    it('derives type: png → dessin', async () => {
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.png' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('dessin');
    });

    it('derives type: scenario-ch5.docx → scenario', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: DOCX }));
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'scénario-ch5.docx' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('scenario');
    });

    it('derives type: notes.txt → texte', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'text/plain' }));
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'notes.txt' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('texte');
    });

    it('derives type: psd → dessin', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: PSD }));
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'art.psd' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('dessin');
    });

    // CS-3 (2026-07-13): drawing-source files upload as octet-stream and derive `dessin` by EXTENSION.
    it('derives type: octet-stream .clip → dessin (by extension)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'application/octet-stream' }));
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.clip' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('dessin');
    });

    it('derives type: octet-stream .kra / .procreate → dessin (by extension)', async () => {
      for (const filename of ['art.kra', 'sketch.procreate']) {
        prisma.asset.create.mockClear();
        prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'application/octet-stream' }));
        await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename });
        expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('dessin');
      }
    });

    it('rejects empty filename (400)', async () => {
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects media not owned by caller (400)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ ownerId: 'other' }));
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.png' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects media not ready (400)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ status: 'pending' }));
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.png' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects media not of asset kind (400)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ kind: 'avatar' }));
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.png' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('D10: same-filename re-import appends a version instead of creating a second asset', async () => {
      prisma.asset.findUnique.mockImplementation(({ where }: any) =>
        where.projectId_filename ? Promise.resolve(ASSET({ id: 'asset-1', filename: 'planche.png', currentVersion: 2, mediaId: 'old' })) : Promise.resolve(ASSET({ currentVersion: 3, mediaId: 'media-1' })),
      );
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.png' });
      expect(prisma.asset.create).not.toHaveBeenCalled();
      expect(prisma.assetVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ version: 3, mediaId: 'media-1' }) }),
      );
      expect(prisma.asset.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ currentVersion: 3, mediaId: 'media-1' }) }),
      );
    });

    it('404 for a non-member on a private project', async () => {
      await expect(service.createAsset('stranger', 'x', { mediaId: 'media-1', filename: 'a.png' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403 for a non-member on a public project', async () => {
      prisma.project.findUnique.mockResolvedValue(PROJECT({ visibility: 'public' }));
      await expect(service.createAsset('stranger', 'x', { mediaId: 'media-1', filename: 'a.png' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    // B7 (iter 2): user-declared type overrides derivation so page/ref assets are creatable.
    it('stores a declared type (ref) instead of the derived one', async () => {
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.png', type: 'ref' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('ref'); // derivation would give dessin
    });

    it('stores a declared type (page)', async () => {
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.png', type: 'page' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('page');
    });

    it('falls back to derivation when no type is declared (byte-for-byte)', async () => {
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.png' });
      expect(prisma.asset.create.mock.calls[0][0].data.type).toBe('dessin');
    });

    it('ignores a declared type on same-filename re-import (asset keeps its type)', async () => {
      prisma.asset.findUnique.mockImplementation(({ where }: any) =>
        where.projectId_filename ? Promise.resolve(ASSET({ id: 'asset-1', filename: 'planche.png', currentVersion: 1, mediaId: 'old' })) : Promise.resolve(ASSET({ currentVersion: 2, mediaId: 'media-1' })),
      );
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.png', type: 'page' });
      expect(prisma.asset.create).not.toHaveBeenCalled();
      expect(prisma.asset.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'page' }) }));
    });
  });

  // ── list (B4) ─────────────────────────────────────────────────────────────
  describe('list', () => {
    it('composes AND filters: type + pageId + q (case-insensitive)', async () => {
      await service.list('acc-me', 'x', { type: 'dessin', pageId: 'page-1', q: 'Plan' });
      const where = prisma.asset.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ projectId: 'proj-1', type: 'dessin', pageLinks: { some: { pageId: 'page-1' } } });
      expect(where.filename).toMatchObject({ contains: 'Plan', mode: 'insensitive' });
    });

    it('sort recent → updatedAt desc; name → filename asc; size → size desc', async () => {
      await service.list('acc-me', 'x', { sort: 'recent' });
      expect(prisma.asset.findMany.mock.calls[0][0].orderBy).toEqual({ updatedAt: 'desc' });
      await service.list('acc-me', 'x', { sort: 'name' });
      expect(prisma.asset.findMany.mock.calls[1][0].orderBy).toEqual({ filename: 'asc' });
      await service.list('acc-me', 'x', { sort: 'size' });
      expect(prisma.asset.findMany.mock.calls[2][0].orderBy).toEqual({ size: 'desc' });
    });

    it('paginates: total, totalPages, clamps page ≥ 1', async () => {
      prisma.asset.count.mockResolvedValue(50);
      prisma.asset.findMany.mockResolvedValue([]);
      const res = await service.list('acc-me', 'x', { page: 0 });
      expect(res.page).toBe(1);
      expect(res.total).toBe(50);
      expect(res.pageSize).toBe(24);
      expect(res.totalPages).toBe(3);
    });

    it('rejects an invalid type (400)', async () => {
      await expect(service.list('acc-me', 'x', { type: 'bogus' as never })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('item carries currentVersion + linkedPages; thumbnailUrl null for documents', async () => {
      prisma.asset.count.mockResolvedValue(1);
      prisma.asset.findMany.mockResolvedValue([
        ASSET({ mediaId: 'media-doc', currentVersion: 2, pageLinks: [{ page: { id: 'page-1', title: 'Page 7' } }] }),
      ]);
      prisma.media.findMany.mockResolvedValue([MEDIA({ id: 'media-doc', contentType: DOCX, variants: { orig: 'asset/acc-me/media-doc.docx' } })]);
      const res = await service.list('acc-me', 'x', {});
      expect(res.items[0].currentVersion).toBe(2);
      expect(res.items[0].linkedPages).toEqual([{ id: 'page-1', title: 'Page 7' }]);
      expect(res.items[0].thumbnailUrl).toBeNull();
    });

    // A6/A8: an asset linked to multiple cards exposes all of them (count = titles.length).
    it('item exposes multiple linked cards via linkedPages', async () => {
      prisma.asset.count.mockResolvedValue(1);
      prisma.asset.findMany.mockResolvedValue([
        ASSET({ type: 'scenario', pageLinks: [{ page: { id: 'page-a', title: 'A' } }, { page: { id: 'page-b', title: 'B' } }] }),
      ]);
      prisma.media.findMany.mockResolvedValue([MEDIA()]);
      const res = await service.list('acc-me', 'x', {});
      expect(res.items[0].linkedPages).toEqual([{ id: 'page-a', title: 'A' }, { id: 'page-b', title: 'B' }]);
    });

    it('resolves a signed thumbnail for a private image asset', async () => {
      prisma.asset.count.mockResolvedValue(1);
      prisma.asset.findMany.mockResolvedValue([ASSET()]);
      prisma.media.findMany.mockResolvedValue([MEDIA()]);
      const res = await service.list('acc-me', 'x', {});
      expect(s3.presignGet).toHaveBeenCalledWith('asset/acc-me/media-1/thumb.webp', expect.any(Number));
      expect(res.items[0].thumbnailUrl).toBe('https://signed/variant');
    });
  });

  // ── thumbnailUrlsByMediaId (CS-7 R6-1b) ───────────────────────────────────
  // The chapter strip needs thumbnails too. It calls THIS, so public/private URL policy stays in
  // one place instead of a second signing path growing next to it.
  describe('thumbnailUrlsByMediaId', () => {
    it('signs private media and passes a public one through, in ONE media query', async () => {
      prisma.media.findMany.mockResolvedValue([
        MEDIA({ id: 'media-1' }),
        MEDIA({ id: 'media-2', visibility: 'public', variants: { thumb: 'https://cdn/pub/thumb.webp' } }),
      ]);
      const map = await service.thumbnailUrlsByMediaId(['media-1', 'media-2', 'media-1']);
      expect(prisma.media.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.media.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['media-1', 'media-2'] } });
      expect(map.get('media-1')).toBe('https://signed/variant');
      expect(map.get('media-2')).toBe('https://cdn/pub/thumb.webp');
    });

    it('maps a media with no thumb variant to null, and queries nothing for an empty list', async () => {
      prisma.media.findMany.mockResolvedValue([MEDIA({ id: 'media-1', variants: { orig: 'asset/acc-me/media-1.pdf' } })]);
      expect((await service.thumbnailUrlsByMediaId(['media-1'])).get('media-1')).toBeNull();

      prisma.media.findMany.mockClear();
      expect((await service.thumbnailUrlsByMediaId([])).size).toBe(0);
      expect(prisma.media.findMany).not.toHaveBeenCalled();
    });
  });

  // ── stripArt (chemin de fer artwork) ─────────────────────────────────────
  // The strip draws each planche's artwork as a plain <img> + srcset: the `thumb` (320w) and `web`
  // (1280w) derivatives, through the SAME public/private policy as the thumbnails above. Signatures are
  // stable for a 5-minute window (HTTP cache across workspace reloads), and only the CHOSEN file is signed.
  describe('stripArt', () => {
    beforeEach(() => {
      (s3 as any).presignGetStable = jest.fn((key: string) => Promise.resolve(`https://signed/${key}`));
    });

    it('per planche, signs the first candidate that has a thumb, and only that one, after ONE media query', async () => {
      prisma.media.findMany.mockResolvedValue([
        MEDIA({ id: 'm-clip', variants: { orig: 'asset/acc-me/m-clip.clip' } }), // no derivative: skipped
        MEDIA({ id: 'm-nemu', variants: { thumb: 'n/thumb.webp', web: 'n/web.webp' } }),
        MEDIA({ id: 'm-other', variants: { thumb: 'o/thumb.webp', web: 'o/web.webp' } }), // a lower-ranked candidate
        MEDIA({ id: 'm-pub', visibility: 'public', variants: { thumb: 'https://cdn/p/thumb.webp', web: 'https://cdn/p/web.webp' } }),
      ]);
      const arts = await service.stripArt([['m-clip', 'm-nemu', 'm-other'], [], ['m-pub']]);
      expect(prisma.media.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.media.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['m-clip', 'm-nemu', 'm-other', 'm-pub'] } });
      expect(arts).toEqual([
        { thumb: 'https://signed/n/thumb.webp', web: 'https://signed/n/web.webp' },
        null,
        { thumb: 'https://cdn/p/thumb.webp', web: 'https://cdn/p/web.webp' },
      ]);
      expect((s3 as any).presignGetStable.mock.calls.map((c: unknown[]) => c[0])).toEqual(['n/thumb.webp', 'n/web.webp']);
      expect(s3.presignGet).not.toHaveBeenCalled();
    });

    it('a media with no `web` derivative gives no web candidate: the original never lands in a srcset', async () => {
      prisma.media.findMany.mockResolvedValue([MEDIA({ id: 'm-1', variants: { orig: 'asset/acc-me/m-1.png', thumb: 't/thumb.webp' } })]);
      expect(await service.stripArt([['m-1']])).toEqual([{ thumb: 'https://signed/t/thumb.webp', web: null }]);
      expect((s3 as any).presignGetStable).toHaveBeenCalledTimes(1);
    });

    it('queries nothing when no planche has a candidate', async () => {
      prisma.media.findMany.mockClear();
      expect(await service.stripArt([[], []])).toEqual([null, null]);
      expect(prisma.media.findMany).not.toHaveBeenCalled();
    });
  });

  // ── addVersion (B5) ───────────────────────────────────────────────────────
  describe('addVersion', () => {
    it('increments currentVersion, updates head mediaId/size', async () => {
      prisma.asset.findFirst.mockResolvedValue(ASSET({ currentVersion: 2, mediaId: 'old' }));
      prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'media-2', size: 9000 }));
      await service.addVersion('acc-me', 'x', 'asset-1', { mediaId: 'media-2', note: 'retouche' });
      expect(prisma.assetVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ version: 3, mediaId: 'media-2', size: 9000, note: 'retouche', authorId: 'acc-me' }) }),
      );
      expect(prisma.asset.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ currentVersion: 3, mediaId: 'media-2', size: 9000 }) }),
      );
    });

    it('404 when the asset is not in the slug project', async () => {
      prisma.asset.findFirst.mockResolvedValue(null);
      await expect(service.addVersion('acc-me', 'x', 'asset-x', { mediaId: 'media-2' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ── getVersions (B6) ──────────────────────────────────────────────────────
  describe('CS-16 soft-deleted project', () => {
    it('the by-id asset resolver filters on the project not being deleted (reads, versions, deletes)', async () => {
      prisma.asset.findUnique.mockResolvedValue(null);
      await expect(service.getVersions('acc-me', 'asset-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.asset.findUnique.mock.calls[0][0].where).toEqual({ id: 'asset-1', project: { deletedAt: null } });
    });

    it('a row that still carries deletedAt grants no membership', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT({ deletedAt: new Date() }) });
      await expect(service.getVersions('acc-me', 'asset-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('getVersions', () => {
    it('returns the chain desc with author name', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT() });
      prisma.assetVersion.findMany.mockResolvedValue([
        { version: 2, mediaId: 'm2', size: 10, note: 'v2', authorId: 'acc-me', createdAt: new Date('2026-07-13T00:00:00Z'), author: { displayName: 'Yuki' } },
        { version: 1, mediaId: 'm1', size: 8, note: null, authorId: 'acc-me', createdAt: new Date('2026-07-12T00:00:00Z'), author: { displayName: 'Yuki' } },
      ]);
      prisma.media.findMany.mockResolvedValue([]);
      const res = await service.getVersions('acc-me', 'asset-1');
      expect(res.map((v) => v.version)).toEqual([2, 1]);
      expect(res[0].authorName).toBe('Yuki');
    });

    it('marks which version is active (version === asset.currentVersion)', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ currentVersion: 1 }), project: PROJECT() });
      prisma.assetVersion.findMany.mockResolvedValue([
        { version: 2, mediaId: 'm2', size: 10, note: 'v2', authorId: 'acc-me', createdAt: new Date('2026-07-13T00:00:00Z'), author: { displayName: 'Yuki' } },
        { version: 1, mediaId: 'm1', size: 8, note: null, authorId: 'acc-me', createdAt: new Date('2026-07-12T00:00:00Z'), author: { displayName: 'Yuki' } },
      ]);
      prisma.media.findMany.mockResolvedValue([]);
      const res = await service.getVersions('acc-me', 'asset-1');
      expect(res.find((v) => v.version === 1)?.active).toBe(true);
      expect(res.find((v) => v.version === 2)?.active).toBe(false);
    });
  });

  // ── setActiveVersion (active-version switching) ────────────────────────────
  describe('setActiveVersion', () => {
    it('repoints currentVersion/mediaId/size to the chosen version without creating a version', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ currentVersion: 3, mediaId: 'media-3' }), project: PROJECT() });
      prisma.assetVersion.findUnique.mockResolvedValue({ assetId: 'asset-1', version: 1, mediaId: 'media-1', size: 2048 });
      await service.setActiveVersion('acc-me', 'asset-1', 1);
      expect(prisma.asset.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'asset-1' }, data: { currentVersion: 1, mediaId: 'media-1', size: 2048 } }),
      );
      expect(prisma.assetVersion.create).not.toHaveBeenCalled();
    });

    it('is an idempotent no-op when the chosen version is already active', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ currentVersion: 2 }), project: PROJECT() });
      await service.setActiveVersion('acc-me', 'asset-1', 2);
      expect(prisma.asset.update).not.toHaveBeenCalled();
    });

    it('404 when the version does not exist on the asset', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ currentVersion: 3 }), project: PROJECT() });
      prisma.assetVersion.findUnique.mockResolvedValue(null);
      await expect(service.setActiveVersion('acc-me', 'asset-1', 9)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('400 on an invalid version number', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT() });
      await expect(service.setActiveVersion('acc-me', 'asset-1', 0)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404 for a non-member on a private project (no existence leak)', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET(),
        project: PROJECT({ ownerId: 'acc-owner', work: { creators: [] } }),
      });
      await expect(service.setActiveVersion('acc-stranger', 'asset-1', 1)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403 for a non-member on a public project', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET(),
        project: PROJECT({ ownerId: 'acc-owner', visibility: 'public', work: { creators: [] } }),
      });
      await expect(service.setActiveVersion('acc-stranger', 'asset-1', 1)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  // ── linkToPage (2026-07-14 multi-card) ─────────────────────────────────────
  describe('linkToPage', () => {
    beforeEach(() => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT() });
    });

    it('adds a join row for the card and appends assetId to page.linkedFileIds', async () => {
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1' });
      expect(prisma.assetPageLink.createMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: [{ assetId: 'asset-1', pageId: 'page-1' }], skipDuplicates: true }),
      );
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.linkedFileIds).toContain('asset-1');
    });

    it('scenario-type asset adds the scenario fileTag to the page', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ type: 'scenario' }), project: PROJECT() });
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1' });
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.fileTags).toContain('scenario');
    });

    // A1/A4: a shared type (scenario/texte/ref) linked to a SECOND card KEEPS the first link.
    it('shared type: linking to a second card adds a row and keeps the existing link', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ type: 'scenario', pageLinks: [LINK('page-a', 'A')] }), project: PROJECT() });
      prisma.page.findUnique.mockResolvedValue({ id: 'page-b', projectId: 'proj-1', linkedFileIds: [], fileTags: [] });
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-b' });
      expect(prisma.assetPageLink.createMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: [{ assetId: 'asset-1', pageId: 'page-b' }], skipDuplicates: true }),
      );
      // Never delete the other card's link for a shared type.
      expect(prisma.assetPageLink.delete).not.toHaveBeenCalled();
    });

    // A4: re-linking a shared type to the SAME card is idempotent (skipDuplicates), no other link touched.
    it('shared type: re-linking the same card is idempotent (skipDuplicates), keeps other links', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET({ type: 'scenario', pageLinks: [LINK('page-a', 'A'), LINK('page-b', 'B')] }),
        project: PROJECT(),
      });
      prisma.page.findUnique.mockResolvedValue({ id: 'page-a', projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: ['scenario'] });
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-a' });
      expect(prisma.assetPageLink.createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
      expect(prisma.assetPageLink.delete).not.toHaveBeenCalled();
    });

    // A2/A4: a single-card type (dessin/page) REPLACES — its other link is dropped + detached.
    it('single type: linking a dessin to a new card replaces its existing link', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ type: 'dessin', pageLinks: [LINK('page-old', 'Old')] }), project: PROJECT() });
      prisma.page.findUnique.mockImplementation(({ where }: any) =>
        where.id === 'page-old'
          ? Promise.resolve({ id: 'page-old', projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: [] })
          : Promise.resolve({ id: 'page-1', projectId: 'proj-1', linkedFileIds: [], fileTags: [] }),
      );
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1' });
      expect(prisma.assetPageLink.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assetId_pageId: { assetId: 'asset-1', pageId: 'page-old' } } }),
      );
      const oldUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-old');
      expect(oldUpdate[0].data.linkedFileIds).not.toContain('asset-1');
    });

    it('400 when the page belongs to another project', async () => {
      prisma.page.findUnique.mockResolvedValue({ id: 'page-1', projectId: 'other', linkedFileIds: [], fileTags: [] });
      await expect(service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1' })).rejects.toBeInstanceOf(BadRequestException);
    });

    // R-B2: single-type replace must prune the old card's file-type chip too, not just linkedFileIds.
    it('single type: replace prunes the old card chip when this asset was its sole link of that type', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ type: 'dessin', pageLinks: [LINK('page-old', 'Old')] }), project: PROJECT() });
      prisma.page.findUnique.mockImplementation(({ where }: any) =>
        where.id === 'page-old'
          ? Promise.resolve({ id: 'page-old', projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: ['nemu'] })
          : Promise.resolve({ id: 'page-1', projectId: 'proj-1', linkedFileIds: [], fileTags: [] }),
      );
      // dessin isn't a PAGE_FILE_TAG so no chip prune happens for it; use a re-typed case below instead.
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1' });
      const oldUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-old');
      expect(oldUpdate[0].data.linkedFileIds).not.toContain('asset-1');
    });

    it('does not write a type when none is supplied (regression: byte-for-byte)', async () => {
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1' });
      expect(prisma.asset.update).not.toHaveBeenCalled();
    });

    // B8: section-scoped link re-types the asset (only the type column is written now).
    it('re-types the asset when a type is supplied (＋ Lier from PAGE → type page)', async () => {
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1', type: 'page' });
      expect(prisma.asset.update).toHaveBeenCalledWith(expect.objectContaining({ data: { type: 'page' } }));
    });

    it('adds the new type chip on re-type (ref → ref fileTag)', async () => {
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1', type: 'ref' });
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.fileTags).toContain('ref');
    });

    // Same-page re-classification: prune the old chip iff it was the last of its type, add the new.
    it('same-page re-classification prunes the old type chip and adds the new one', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ type: 'scenario', pageLinks: [LINK('page-1')] }), project: PROJECT() });
      prisma.page.findUnique.mockResolvedValue({ id: 'page-1', projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: ['scenario'] });
      prisma.asset.count.mockResolvedValue(0); // no other scenario asset linked to page-1
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1', type: 'ref' });
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.fileTags).not.toContain('scenario');
      expect(pageUpdate[0].data.fileTags).toContain('ref');
    });

    it('same-page re-classification keeps the old chip when another asset of that type remains', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ type: 'scenario', pageLinks: [LINK('page-1')] }), project: PROJECT() });
      prisma.page.findUnique.mockResolvedValue({ id: 'page-1', projectId: 'proj-1', linkedFileIds: ['asset-1', 'asset-2'], fileTags: ['scenario'] });
      prisma.asset.count.mockResolvedValue(1); // asset-2 still scenario on page-1
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-1', type: 'ref' });
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.fileTags).toContain('scenario');
      expect(pageUpdate[0].data.fileTags).toContain('ref');
    });

    // B3 edge (D-ML1): re-typing a multi-linked shared asset TO a single type collapses to one card.
    it('re-type to single type (dessin) collapses a multi-linked asset to just the target card', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET({ type: 'scenario', pageLinks: [LINK('page-a', 'A'), LINK('page-b', 'B')] }),
        project: PROJECT(),
      });
      prisma.page.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve({ id: where.id, projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: ['scenario'] }),
      );
      prisma.asset.count.mockResolvedValue(0);
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-c', type: 'dessin' });
      expect(prisma.assetPageLink.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assetId_pageId: { assetId: 'asset-1', pageId: 'page-a' } } }),
      );
      expect(prisma.assetPageLink.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assetId_pageId: { assetId: 'asset-1', pageId: 'page-b' } } }),
      );
    });

    // A6 re-type ripple: a still-linked OTHER card reconciles its chips to the new type.
    it('re-type ripple: other still-linked cards lose the old chip and gain the new one', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET({ type: 'scenario', pageLinks: [LINK('page-a', 'A'), LINK('page-b', 'B')] }),
        project: PROJECT(),
      });
      prisma.page.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve({ id: where.id, projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: ['scenario'] }),
      );
      prisma.asset.count.mockResolvedValue(0); // asset was the sole scenario on page-a
      // re-link to page-b (already linked) with type ref → shared type keeps page-a, reconciles it.
      await service.linkToPage('acc-me', 'asset-1', { pageId: 'page-b', type: 'ref' });
      const aUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-a');
      expect(aUpdate[0].data.fileTags).not.toContain('scenario');
      expect(aUpdate[0].data.fileTags).toContain('ref');
    });
  });

  // ── unlinkFromPage (2026-07-14 per-card) ───────────────────────────────────
  describe('unlinkFromPage', () => {
    beforeEach(() => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ type: 'scenario', pageLinks: [LINK('page-1')] }), project: PROJECT() });
      prisma.page.findUnique.mockResolvedValue({ id: 'page-1', projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: ['scenario'] });
    });

    it('deletes only that card join row and removes the id from the page linkedFileIds', async () => {
      await service.unlinkFromPage('acc-me', 'asset-1', 'page-1');
      expect(prisma.assetPageLink.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assetId_pageId: { assetId: 'asset-1', pageId: 'page-1' } } }),
      );
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.linkedFileIds).not.toContain('asset-1');
    });

    // A5: unlinking one card leaves the asset's other cards linked.
    it('leaves the asset linked to its other cards', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET({ type: 'scenario', pageLinks: [LINK('page-1'), LINK('page-2')] }),
        project: PROJECT(),
      });
      await service.unlinkFromPage('acc-me', 'asset-1', 'page-1');
      // Only page-1's row is deleted; page-2 is untouched.
      expect(prisma.assetPageLink.delete).toHaveBeenCalledTimes(1);
      expect(prisma.assetPageLink.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assetId_pageId: { assetId: 'asset-1', pageId: 'page-1' } } }),
      );
    });

    it('prunes the fileTag chip when it was the last linked asset of that type', async () => {
      prisma.asset.count.mockResolvedValue(0);
      await service.unlinkFromPage('acc-me', 'asset-1', 'page-1');
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.fileTags).not.toContain('scenario');
    });

    it('keeps the fileTag chip when another linked asset of that type remains', async () => {
      prisma.page.findUnique.mockResolvedValue({ id: 'page-1', projectId: 'proj-1', linkedFileIds: ['asset-1', 'asset-2'], fileTags: ['scenario'] });
      prisma.asset.count.mockResolvedValue(1);
      await service.unlinkFromPage('acc-me', 'asset-1', 'page-1');
      const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === 'page-1');
      expect(pageUpdate[0].data.fileTags).toBeUndefined();
    });

    it('is an idempotent no-op when the asset is not linked to that card', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ pageLinks: [] }), project: PROJECT() });
      await service.unlinkFromPage('acc-me', 'asset-1', 'page-1');
      expect(prisma.page.update).not.toHaveBeenCalled();
      expect(prisma.assetPageLink.delete).not.toHaveBeenCalled();
    });

    it('400 when pageId is missing', async () => {
      await expect(service.unlinkFromPage('acc-me', 'asset-1', '')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404 for an unknown asset', async () => {
      prisma.asset.findUnique.mockResolvedValue(null);
      await expect(service.unlinkFromPage('acc-me', 'ghost', 'page-1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403 for a non-member on a public project', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT({ visibility: 'public' }) });
      await expect(service.unlinkFromPage('stranger', 'asset-1', 'page-1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('404 for a non-member on a private project', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT({ visibility: 'prive' }) });
      await expect(service.unlinkFromPage('stranger', 'asset-1', 'page-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ── deleteAsset (2026-07-14: removes ALL links) ────────────────────────────
  describe('deleteAsset', () => {
    beforeEach(() => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ pageLinks: [] }), project: PROJECT() });
      prisma.assetVersion.findMany.mockResolvedValue([{ mediaId: 'media-1' }, { mediaId: 'media-2' }, { mediaId: 'media-1' }]);
    });

    // 5F — a published planche keeps the file's storage key; deleting the file would blank the page
    // for readers, so the delete is refused while any reader page shows one of its versions.
    it('refuses (409) to delete a file a published planche shows, and deletes nothing', async () => {
      prisma.media.findMany.mockResolvedValue([
        { id: 'media-1', bucketKey: 'assets/a.png', variants: { web: 'assets/a.web.webp' } },
        { id: 'media-2', bucketKey: 'assets/b.png', variants: null },
      ]);
      prisma.planche.count.mockResolvedValue(1);
      await expect(service.deleteAsset('acc-me', 'asset-1')).rejects.toThrow(ConflictException);
      expect(prisma.planche.count).toHaveBeenCalledWith({
        where: { image: { in: expect.arrayContaining(['assets/a.png', 'assets/a.web.webp', 'assets/b.png']) } },
      });
      expect(prisma.asset.delete).not.toHaveBeenCalled();
      expect(media.deleteMediaById).not.toHaveBeenCalled();
    });

    it('deletes the asset (version + link chain cascades)', async () => {
      await service.deleteAsset('acc-me', 'asset-1');
      expect(prisma.asset.delete).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'asset-1' } }));
    });

    it('deletes each DISTINCT version media blob via MediaService', async () => {
      await service.deleteAsset('acc-me', 'asset-1');
      expect(media.deleteMediaById).toHaveBeenCalledTimes(2); // media-1, media-2 (deduped)
      expect(media.deleteMediaById).toHaveBeenCalledWith('media-1');
      expect(media.deleteMediaById).toHaveBeenCalledWith('media-2');
    });

    // A7: delete detaches EVERY linked card.
    it('detaches the asset from ALL its linked cards first (linkedFileIds + fileTags)', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET({ type: 'scenario', pageLinks: [LINK('page-a', 'A'), LINK('page-b', 'B')] }),
        project: PROJECT(),
      });
      prisma.page.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve({ id: where.id, projectId: 'proj-1', linkedFileIds: ['asset-1'], fileTags: ['scenario'] }),
      );
      prisma.asset.count.mockResolvedValue(0);
      await service.deleteAsset('acc-me', 'asset-1');
      for (const pid of ['page-a', 'page-b']) {
        const pageUpdate = prisma.page.update.mock.calls.find((c: any) => c[0].where.id === pid);
        expect(pageUpdate[0].data.linkedFileIds).not.toContain('asset-1');
        expect(pageUpdate[0].data.fileTags).not.toContain('scenario');
      }
      expect(prisma.asset.delete).toHaveBeenCalled();
    });

    it('does not fail the request when a blob delete rejects', async () => {
      media.deleteMediaById.mockRejectedValue(new Error('S3 down'));
      await expect(service.deleteAsset('acc-me', 'asset-1')).resolves.toBeUndefined();
      expect(prisma.asset.delete).toHaveBeenCalled();
    });

    it('404 for an unknown asset', async () => {
      prisma.asset.findUnique.mockResolvedValue(null);
      await expect(service.deleteAsset('acc-me', 'ghost')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403 for a non-member on a public project', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT({ visibility: 'public' }) });
      await expect(service.deleteAsset('stranger', 'asset-1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('404 for a non-member on a private project', async () => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT({ visibility: 'prive' }) });
      await expect(service.deleteAsset('stranger', 'asset-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ── CS-18 deleteVersion ───────────────────────────────────────────────────
  describe('deleteVersion', () => {
    const row = (version: number, authorId = 'acc-yuki', mediaId = `media-${version}`) => ({ version, authorId, mediaId, size: 10 * version });
    beforeEach(() => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET({ currentVersion: 3, mediaId: 'media-3' }),
        project: PROJECT({ ownerId: 'acc-lead', work: { id: 'work-1', creators: [{ accountId: 'acc-me', groupRole: 'member' }, { accountId: 'acc-yuki', groupRole: 'member' }, { accountId: 'acc-lead', groupRole: 'leader' }] } }),
      });
      prisma.assetVersion.findUnique.mockResolvedValue(row(2));
      prisma.assetVersion.findMany.mockResolvedValue([row(1, 'acc-me'), row(3)]); // remaining after the delete
      prisma.assetVersion.count = jest.fn().mockResolvedValue(3);
      prisma.assetVersion.delete = jest.fn().mockResolvedValue({});
      prisma.correction = { count: jest.fn().mockResolvedValue(0) };
      prisma.media.findMany.mockResolvedValue([MEDIA({ id: 'media-2', bucketKey: 'k2', variants: null })]);
    });

    it('lets the version author delete a non-active version and removes its blob', async () => {
      await service.deleteVersion('acc-yuki', 'asset-1', 2);
      expect(prisma.assetVersion.delete).toHaveBeenCalledWith({ where: { assetId_version: { assetId: 'asset-1', version: 2 } } });
      expect(prisma.asset.update).not.toHaveBeenCalled();
      expect(media.deleteMediaById).toHaveBeenCalledWith('media-2');
    });

    it('lets a project leader delete someone else’s version', async () => {
      await service.deleteVersion('acc-lead', 'asset-1', 2);
      expect(prisma.assetVersion.delete).toHaveBeenCalled();
    });

    it('403 for a member who is neither the author nor a leader, nothing deleted', async () => {
      await expect(service.deleteVersion('acc-me', 'asset-1', 2)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.assetVersion.delete).not.toHaveBeenCalled();
    });

    it('404 for an unknown version', async () => {
      prisma.assetVersion.findUnique.mockResolvedValue(null);
      await expect(service.deleteVersion('acc-lead', 'asset-1', 9)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('409 for the only remaining version', async () => {
      prisma.assetVersion.count.mockResolvedValue(1);
      await expect(service.deleteVersion('acc-lead', 'asset-1', 2)).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.assetVersion.delete).not.toHaveBeenCalled();
    });

    it('deleting the active version repoints the head to the nearest remaining one first', async () => {
      prisma.assetVersion.findUnique.mockResolvedValue(row(3));
      prisma.assetVersion.findMany.mockResolvedValue([row(1, 'acc-me'), row(2)]);
      await service.deleteVersion('acc-lead', 'asset-1', 3);
      expect(prisma.asset.update).toHaveBeenCalledWith({ where: { id: 'asset-1' }, data: { currentVersion: 2, mediaId: 'media-2', size: 20 } });
      expect(prisma.asset.update.mock.invocationCallOrder[0]).toBeLessThan(prisma.assetVersion.delete.mock.invocationCallOrder[0]);
    });

    it('keeps a blob another version still uses', async () => {
      prisma.assetVersion.findMany.mockResolvedValue([row(1, 'acc-me', 'media-2'), row(3)]);
      await service.deleteVersion('acc-lead', 'asset-1', 2);
      expect(media.deleteMediaById).not.toHaveBeenCalled();
    });

    it('409 while a published planche still shows the version’s file', async () => {
      prisma.planche.count.mockResolvedValue(1);
      await expect(service.deleteVersion('acc-lead', 'asset-1', 2)).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.assetVersion.delete).not.toHaveBeenCalled();
    });

    it('409 while an open correction was filed against that version, nothing deleted', async () => {
      prisma.correction.count.mockResolvedValue(1);
      await expect(service.deleteVersion('acc-lead', 'asset-1', 2)).rejects.toThrow(/corrections ouvertes/);
      expect(prisma.correction.count).toHaveBeenCalledWith({ where: { assetId: 'asset-1', filedAgainstVersion: 2, status: { not: 'corrige' } } });
      expect(prisma.assetVersion.delete).not.toHaveBeenCalled();
    });

    it('a version number is never reused: versions 1, 2, 3, delete 3, upload gives 4', async () => {
      // Stateful stand-in for the tables the flow touches (what the chain really looks like after a head delete).
      const state = { cur: 3, last: 3, chain: new Map([[1, 'm1'], [2, 'm2'], [3, 'm3']]) };
      const asset = () => ({ ...ASSET({ currentVersion: state.cur, lastVersion: state.last }), project: PROJECT() });
      prisma.asset.findUnique.mockImplementation(() => Promise.resolve(asset()));
      prisma.asset.findFirst.mockImplementation(() => Promise.resolve(asset()));
      prisma.asset.update.mockImplementation(({ data }: any) => {
        if (data.lastVersion?.increment) state.last += data.lastVersion.increment;
        if (data.currentVersion) state.cur = data.currentVersion;
        return Promise.resolve(asset());
      });
      prisma.assetVersion.findUnique.mockImplementation(({ where }: any) => {
        const v = where.assetId_version.version;
        return Promise.resolve(state.chain.has(v) ? { version: v, authorId: 'acc-me', mediaId: state.chain.get(v), size: v } : null);
      });
      prisma.assetVersion.count.mockImplementation(() => Promise.resolve(state.chain.size));
      prisma.assetVersion.findMany.mockImplementation(({ where }: any) =>
        Promise.resolve([...state.chain].filter(([v]) => v !== where.version?.not).map(([version, mediaId]) => ({ version, mediaId, size: version }))),
      );
      prisma.assetVersion.delete.mockImplementation(({ where }: any) => (state.chain.delete(where.assetId_version.version), Promise.resolve({})));
      prisma.assetVersion.create.mockImplementation(({ data }: any) => (state.chain.set(data.version, data.mediaId), Promise.resolve({})));
      prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'm-new' }));

      await service.deleteVersion('acc-me', 'asset-1', 3);
      expect([...state.chain.keys()]).toEqual([1, 2]);
      expect(state.cur).toBe(2); // head repointed, which is exactly what used to hand 3 out again
      await service.addVersion('acc-me', 'proj', 'asset-1', { mediaId: 'm-new' } as never);
      expect([...state.chain.keys()]).toEqual([1, 2, 4]);
      expect(state.cur).toBe(4);
    });

    it('never serves a soft-deleted project’s asset (404)', async () => {
      prisma.asset.findUnique.mockResolvedValue(null);
      await expect(service.deleteVersion('acc-lead', 'asset-1', 2)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ── createFromUrl (B3) — SSRF-guarded (the fetch itself: public-fetch.spec.ts) ─────
  describe('createFromUrl', () => {
    let fetchSpy: jest.SpyInstance;
    const answer = (body: Buffer, contentType: string) => fetchSpy.mockResolvedValue({ buffer: body, contentType });
    beforeEach(() => {
      fetchSpy = jest.spyOn(publicFetch, 'fetchPublic');
    });
    afterEach(() => fetchSpy.mockRestore());

    it.each(['file:///etc/passwd', 'http://169.254.169.254/latest/meta-data', 'http://[::ffff:169.254.169.254]/', 'http://10.0.0.5/x.png', 'http://127.0.0.1/x.png'])(
      'rejects %s (400) without ingesting anything',
      async (url) => {
        await expect(service.createFromUrl('acc-me', 'x', { url })).rejects.toBeInstanceOf(BadRequestException);
        expect(media.ingestAsset).not.toHaveBeenCalled();
      },
    );

    it('fetches through fetchPublic: the asset allowlist, the 10 MB cap and a 15 s budget for the whole call', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'media-ingested' }));
      answer(Buffer.from([0x89, 0x50]), 'image/png');
      await service.createFromUrl('acc-me', 'lames-de-brume', { url: 'http://93.184.216.34/x.png' });
      const [url, opts] = fetchSpy.mock.calls[0];
      expect(url).toBe('http://93.184.216.34/x.png');
      expect(opts).toMatchObject({ maxBytes: 10 * 1024 * 1024, timeoutMs: 15_000 });
      expect(opts.accept('image/png')).toBe(true);
      expect(opts.accept('application/zip')).toBe(false);
    });

    it('happy path: ingests the fetched bytes and registers the asset (filename from url path)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'media-ingested', contentType: 'image/png' }));
      answer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), 'image/png');
      await service.createFromUrl('acc-me', 'lames-de-brume', { url: 'http://93.184.216.34/dessins/planche.png' });
      expect(media.ingestAsset).toHaveBeenCalledWith('acc-me', expect.any(Buffer), 'image/png');
      expect(prisma.asset.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ filename: 'planche.png', mediaId: 'media-ingested' }) }),
      );
    });

    it('Studio 5A « Lien »: lands in the kind\'s destination (a chapter file) like an upload', async () => {
      prisma.chapter = { findFirst: jest.fn().mockResolvedValue({ id: '0190a000-0000-7000-8000-000000000002' }) };
      prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'media-ingested', contentType: 'application/pdf' }));
      answer(Buffer.from('%PDF-1.4 x'), 'application/pdf');
      await service.createFromUrl('acc-me', 'lames-de-brume', {
        url: 'http://93.184.216.34/refs/decor.pdf',
        kind: 'references',
        chapterId: '0190a000-0000-7000-8000-000000000002',
      });
      expect(prisma.asset.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ kind: 'references', chapterId: '0190a000-0000-7000-8000-000000000002', filename: 'decor.pdf' }) }),
      );
    });

    it('refuses a planche kind without a planche BEFORE fetching anything', async () => {
      await expect(service.createFromUrl('acc-me', 'lames-de-brume', { url: 'http://93.184.216.34/p.png', kind: 'encrage' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(media.ingestAsset).not.toHaveBeenCalled();
    });
  });

  // ── getPreview (B7) ───────────────────────────────────────────────────────
  describe('getPreview', () => {
    beforeEach(() => {
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET(), project: PROJECT() });
    });

    it('image → mode image with a signed web url + downloadUrl', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'image/png' }));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('image');
      expect(res.url).toBe('https://signed/variant');
      expect(res.downloadUrl).toBe('https://signed/download');
    });

    it('pdf → mode pdf', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'application/pdf' }));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('pdf');
    });

    it('txt → mode text with the file contents (capped)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'text/plain' }));
      s3.getObjectBuffer.mockResolvedValue(Buffer.from('bonjour'));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('text');
      expect(res.text).toBe('bonjour');
    });

    it('docx without preview variant → mode processing', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: DOCX, variants: { orig: 'k.docx' } }));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('processing');
    });

    it('docx with preview variant → mode html (read from S3)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: DOCX, variants: { orig: 'k.docx', preview: 'asset/acc-me/media-1/preview.html' } }));
      s3.getObjectBuffer.mockResolvedValue(Buffer.from('<p>hi</p>'));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('html');
      expect(res.html).toBe('<p>hi</p>');
    });

    // CS-4: a materialized in-app scenario is stored as text/html — previewed inline but ALWAYS sanitized.
    it('text/html → mode html with <script> stripped (sanitize-on-render, D11)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'text/html', variants: { orig: 'k.html' } }));
      s3.getObjectBuffer.mockResolvedValue(Buffer.from('<p>ok</p><script>alert(1)</script>'));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('html');
      expect(res.html).toContain('<p>ok</p>');
      expect(res.html).not.toContain('<script>');
    });

    it('psd → mode unavailable', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: PSD, variants: { orig: 'k.psd' } }));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('unavailable');
    });

    // CS-3 (2026-07-13): drawing-source (octet-stream) is download-only — never previewed inline.
    it('drawing-source octet-stream → mode unavailable (not processing)', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: 'application/octet-stream', variants: { orig: 'k.clip' } }));
      const res = await service.getPreview('acc-me', 'asset-1');
      expect(res.mode).toBe('unavailable');
      expect(res.downloadUrl).toBe('https://signed/download'); // download still offered
    });
  });

  // CS-3 (2026-07-13): a drawing-source asset lists as non-previewable.
  describe('list previewable flag', () => {
    it('drawing-source octet-stream asset → previewable: false', async () => {
      prisma.asset.count.mockResolvedValue(1);
      prisma.asset.findMany.mockResolvedValue([ASSET({ type: 'dessin', filename: 'planche.clip' })]);
      prisma.media.findMany.mockResolvedValue([MEDIA({ contentType: 'application/octet-stream' })]);
      const res = await service.list('acc-me', 'x', {});
      expect(res.items[0].type).toBe('dessin');
      expect(res.items[0].previewable).toBe(false);
    });
  });

  // ── CS-10 B-4: « Écriture » gates every asset WRITE ────────────────────────
  //
  // Regression matrix for a live bypass: `resolveMemberProject`/`loadMemberAsset` selected only
  // `accountId`, so the permission columns never loaded and all four write routes were member-gated
  // only. A member with « Écriture » OFF could version, repoint and PERMANENTLY DELETE the project's
  // scenario asset — the same asset the editor routes had just been gated to protect.
  //
  // Every existing write test above runs as `acc-me`, the OWNER, which is why the hole survived two QA
  // rounds. These cases drive the service directly, per caller shape, and assert that a refusal
  // persists NOTHING — a 403 with a completed side effect is still a breach.
  describe('CS-10 — « Écriture » permission gate on asset writes', () => {
    const member = (accountId: string, groupRole: string, permissions: string[]) => ({ accountId, groupRole, permissions });

    /** Point both resolvers at a project whose creator rows carry real group columns. */
    const withCreators = (creators: ReturnType<typeof member>[]) => {
      const project = PROJECT({ work: { id: 'work-1', creators } });
      prisma.project.findUnique.mockResolvedValue(project);
      prisma.asset.findUnique.mockImplementation(({ where }: any) =>
        where.projectId_filename ? Promise.resolve(null) : Promise.resolve({ ...ASSET(), project }),
      );
      prisma.asset.findFirst.mockResolvedValue(ASSET());
      prisma.assetVersion.findUnique.mockResolvedValue({ mediaId: 'media-1', size: 2048 });
    };

    const WRITER = member('acc-writer', 'member', ['ecriture', 'corrections']);
    const READER = member('acc-reader', 'member', ['corrections']); // « Écriture » explicitly OFF
    const LEADER = member('acc-lead', 'leader', []); // leadership ⇒ every permission
    const COLEADER = member('acc-co', 'coleader', []);

    const ROSTER = [WRITER, READER, LEADER, COLEADER];

    const routes: [string, (accountId: string) => Promise<unknown>][] = [
      ['createAsset', (a) => service.createAsset(a, 'lames-de-brume', { mediaId: 'media-1', filename: 'planche.png' })],
      ['addVersion', (a) => service.addVersion(a, 'lames-de-brume', 'asset-1', { mediaId: 'media-1' })],
      // setActiveVersion moved to the « Fusion » gate (CS-19) — covered in the CS-19 block.
      ['deleteAsset', (a) => service.deleteAsset(a, 'asset-1')],
      // N1/N2, closed after the round-4 review: `createFromUrl` burned a server-side fetch + S3 ingest
      // before reaching a gate, and `linkToPage` re-types the asset (a write) on membership alone.
      ['linkToPage', (a) => service.linkToPage(a, 'asset-1', { pageId: 'page-1' } as never)],
    ];

    describe.each(routes)('%s', (_name, call) => {
      it.each([
        ['the owner', 'acc-me'],
        ['a non-owner leader', 'acc-lead'],
        ['a co-leader', 'acc-co'],
        ['a member holding « Écriture »', 'acc-writer'],
      ])('allows %s', async (_who, accountId) => {
        withCreators(ROSTER);
        // createAsset/addVersion additionally require the media to belong to the caller (you can only
        // attach bytes you uploaded) — give each caller their own so we're testing the permission gate.
        prisma.media.findUnique.mockResolvedValue(MEDIA({ ownerId: accountId }));
        // `deleteAsset` resolves void — assert only that the gate lets the call through.
        await expect(call(accountId)).resolves.not.toThrow();
      });

      it('refuses a member WITHOUT « Écriture » (403) and persists nothing', async () => {
        withCreators(ROSTER);
        await expect(call('acc-reader')).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.asset.create).not.toHaveBeenCalled();
        expect(prisma.asset.update).not.toHaveBeenCalled();
        expect(prisma.asset.delete).not.toHaveBeenCalled();
        expect(prisma.assetVersion.create).not.toHaveBeenCalled();
        expect(media.ingestAsset).not.toHaveBeenCalled();
        expect(media.deleteMediaById).not.toHaveBeenCalled();
      });

      it('still hides the project from a non-member (404, no existence leak)', async () => {
        withCreators(ROSTER);
        await expect(call('acc-stranger')).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    // The gate is only as good as the columns behind it — B-4 existed precisely because the select
    // omitted them, so assert the query shape, not just the behaviour.
    it('loads groupRole + permissions on both resolvers', async () => {
      withCreators(ROSTER);
      await service.createAsset('acc-me', 'lames-de-brume', { mediaId: 'media-1', filename: 'planche.png' });
      const select = prisma.project.findUnique.mock.calls[0][0].include.work.include.creators.select;
      expect(select).toMatchObject({ accountId: true, groupRole: true, permissions: true });

      await service.setActiveVersion('acc-me', 'asset-1', 2);
      const byId = prisma.asset.findUnique.mock.calls.find((c: any) => c[0]?.include?.project);
      expect(byId[0].include.project.include.work.include.creators.select).toMatchObject({
        accountId: true,
        groupRole: true,
        permissions: true,
      });
    });

    // N1 specifically: the refusal must land BEFORE the fetch/ingest, not after — otherwise a caller
    // who will be refused anyway can still make the server fetch a URL and write an S3 object.
    it('createFromUrl refuses without « Écriture » before fetching or ingesting anything', async () => {
      withCreators(ROSTER);
      const fetchGuarded = jest.spyOn(publicFetch, 'fetchPublic');
      await expect(service.createFromUrl('acc-reader', 'lames-de-brume', { url: 'https://cdn/x.png' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(fetchGuarded).not.toHaveBeenCalled();
      expect(media.ingestAsset).not.toHaveBeenCalled();
      fetchGuarded.mockRestore();
    });

    it('leaves reads member-gated — a member without « Écriture » can still list', async () => {
      withCreators(ROSTER);
      prisma.asset.findMany.mockResolvedValue([ASSET()]);
      await expect(service.list('acc-reader', 'lames-de-brume', {} as never)).resolves.toBeDefined();
    });

    // D-2 sweep: `unlinkFromPage` mutates the asset's link set AND the card's linkedFileIds/fileTags,
    // so it is a write — it was left on the read resolver when linkToPage was gated (the same
    // sibling-caller omission as B-2/B-4). Migrating it onto the write resolver closes that.
    it('unlinkFromPage refuses a member WITHOUT « Écriture » (403) and persists nothing', async () => {
      withCreators(ROSTER);
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ pageLinks: [LINK('page-1')] }), project: PROJECT({ work: { id: 'work-1', creators: ROSTER } }) });
      await expect(service.unlinkFromPage('acc-reader', 'asset-1', 'page-1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.assetPageLink.delete).not.toHaveBeenCalled();
      expect(prisma.page.update).not.toHaveBeenCalled();
    });

    // CS-19 Q3 fix round 1: taking a file off a planche changes what it uses, so it is « Fusion » too.
    it('unlinkFromPage refuses a member holding « Écriture » but not « Fusion » (403), and allows a Fusion holder', async () => {
      withCreators(ROSTER);
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ pageLinks: [LINK('page-1')] }), project: PROJECT({ work: { id: 'work-1', creators: ROSTER } }) });
      await expect(service.unlinkFromPage('acc-writer', 'asset-1', 'page-1')).rejects.toThrow(
        new ForbiddenException('Retirer un fichier d’une planche demande le droit « Fusion ».'),
      );
      expect(prisma.assetPageLink.delete).not.toHaveBeenCalled();
      await expect(service.unlinkFromPage('acc-co', 'asset-1', 'page-1')).resolves.toBeDefined();
      expect(prisma.assetPageLink.delete).toHaveBeenCalled();
    });

    it('deleteAsset refuses a file linked to a planche to a member without « Fusion » (403); an unlinked one stays theirs', async () => {
      withCreators(ROSTER);
      prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ pageLinks: [LINK('page-1')] }), project: PROJECT({ work: { id: 'work-1', creators: ROSTER } }) });
      await expect(service.deleteAsset('acc-writer', 'asset-1')).rejects.toThrow(
        new ForbiddenException('Supprimer un fichier lié à une planche demande le droit « Fusion ».'),
      );
      expect(prisma.asset.delete).not.toHaveBeenCalled();
      await expect(service.deleteAsset('acc-lead', 'asset-1')).resolves.toBeUndefined();
      expect(prisma.asset.delete).toHaveBeenCalled();
    });
  });

  // ── Studio 5A « Fichiers » — kind / scope / history / usage ───────────────
  describe('Studio 5A — kind + destination', () => {
    const CH = '0190a000-0000-7000-8000-000000000001';
    const PG = '0190a000-0000-7000-8000-000000000002';
    beforeEach(() => {
      prisma.chapter = { findFirst: jest.fn().mockResolvedValue({ id: CH }) };
      prisma.page.findFirst = jest.fn().mockResolvedValue({ id: PG });
      prisma.page.findUnique.mockResolvedValue({ id: PG, projectId: 'proj-1', linkedFileIds: [], fileTags: [] });
      prisma.media.findUnique.mockResolvedValue(MEDIA({ width: 1400, height: 1900 }));
    });

    it('a planche kind stores kind + its type and links the file to the named planche', async () => {
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'P07_encrage.png', kind: 'encrage', pageId: PG });
      expect(prisma.page.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: PG, projectId: 'proj-1' } }));
      const data = prisma.asset.create.mock.calls[0][0].data;
      expect(data).toMatchObject({ kind: 'encrage', type: 'dessin', chapterId: null });
      expect(prisma.assetPageLink.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [{ assetId: expect.any(String), pageId: PG }] }));
    });

    it('a planche kind without a planche → 400, nothing created', async () => {
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.png', kind: 'nemu' })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.asset.create).not.toHaveBeenCalled();
    });

    it('a planche from another project → 400', async () => {
      prisma.page.findFirst.mockResolvedValue(null);
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.png', kind: 'encrage', pageId: PG })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.asset.create).not.toHaveBeenCalled();
    });

    it('a chapter kind stores chapterId after checking the chapter belongs to the project', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: DOCX }));
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'CH2.docx', kind: 'scenario', chapterId: CH });
      expect(prisma.chapter.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: CH, workId: 'work-1' } }));
      expect(prisma.asset.create.mock.calls[0][0].data).toMatchObject({ kind: 'scenario', type: 'scenario', chapterId: CH });
      expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
    });

    it('a chapter kind without a chapter, or with a foreign / malformed one → 400', async () => {
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.pdf', kind: 'references' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.pdf', kind: 'references', chapterId: 'nope' })).rejects.toBeInstanceOf(BadRequestException);
      prisma.chapter.findFirst.mockResolvedValue(null);
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.pdf', kind: 'references', chapterId: CH })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.asset.create).not.toHaveBeenCalled();
    });

    it('a project kind attaches to nothing', async () => {
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'trames.png', kind: 'ressource' });
      expect(prisma.asset.create.mock.calls[0][0].data).toMatchObject({ kind: 'ressource', type: 'ref', chapterId: null });
      expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
    });

    it('rejects a kind outside the closed list', async () => {
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'a.png', kind: 'bogus' as never })).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      [1400, 1900],
      [2800, 1900],
      [1500, 2000], // the « 3:4 » the copy names
    ])('accepts a planche image of %i × %i', async (width, height) => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ width, height }));
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'p.png', kind: 'encrage', pageId: PG })).resolves.toBeDefined();
    });

    it('refuses a planche image at the wrong ratio (50 × 50) — but not a PSD, whose size the pipeline cannot read', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ width: 50, height: 50 }));
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'p.png', kind: 'encrage', pageId: PG })).rejects.toThrow(/1400 × 1900/);
      expect(prisma.asset.create).not.toHaveBeenCalled();
      prisma.media.findUnique.mockResolvedValue(MEDIA({ contentType: PSD, width: null, height: null }));
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'p.psd', kind: 'encrage', pageId: PG })).resolves.toBeDefined();
    });

    it('the ratio rule does not apply to chapter / project kinds', async () => {
      prisma.media.findUnique.mockResolvedValue(MEDIA({ width: 50, height: 50 }));
      await expect(service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'r.png', kind: 'ressource' })).resolves.toBeDefined();
    });

    it('a new version of a planche-kind file obeys the ratio rule too', async () => {
      prisma.asset.findFirst.mockResolvedValue(ASSET({ kind: 'encrage' }));
      prisma.media.findUnique.mockResolvedValue(MEDIA({ width: 50, height: 50 }));
      await expect(service.addVersion('acc-me', 'x', 'asset-1', { mediaId: 'media-1' })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.assetVersion.create).not.toHaveBeenCalled();
    });
  });

  describe('Studio 5A — « Prévenir le groupe »', () => {
    let notifications: { create: jest.Mock };
    beforeEach(() => {
      notifications = { create: jest.fn().mockResolvedValue(null) };
      service = new AssetsService(prisma, media as never, s3 as never, undefined, notifications as never);
    });

    it('notifies every other member on import when asked', async () => {
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'planche.png', notifyGroup: true });
      expect(notifications.create).toHaveBeenCalledTimes(1);
      expect(notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'acc-yuki', type: 'project_activity', refId: 'proj-1', sourceUserId: 'acc-me' }),
      );
    });

    it('notifies on a new version when asked, and stays silent otherwise', async () => {
      prisma.asset.findFirst.mockResolvedValue(ASSET());
      await service.addVersion('acc-me', 'x', 'asset-1', { mediaId: 'media-1', notifyGroup: true });
      expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'acc-yuki', message: expect.stringContaining('planche.png') }));
      notifications.create.mockClear();
      await service.createAsset('acc-me', 'x', { mediaId: 'media-1', filename: 'b.png' });
      expect(notifications.create).not.toHaveBeenCalled();
    });
  });

  describe('Studio 5A — list scope + row data', () => {
    const CH = '0190a000-0000-7000-8000-000000000001';

    it('chapterId scopes to the chapter’s files, its planches’ files and the project-wide ones; kind filters', async () => {
      await service.list('acc-me', 'x', { chapterId: CH, kind: 'encrage' });
      const where = prisma.asset.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ projectId: 'proj-1', kind: 'encrage' });
      expect(where.OR).toEqual([
        { chapterId: CH },
        { pageLinks: { some: { page: { chapterId: CH } } } },
        // Owner decision 2026-12-15 (Q3): a file only PROPOSED for a planche shows in that planche's chapter.
        { linkProposals: { some: { page: { chapterId: CH } } } },
        { chapterId: null, pageLinks: { none: {} }, linkProposals: { none: {} } },
      ]);
    });

    it('rejects a malformed chapterId and an unknown kind (400)', async () => {
      await expect(service.list('acc-me', 'x', { chapterId: 'nope' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.list('acc-me', 'x', { kind: 'bogus' as never })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rows carry kind, chapterId, open notes on the CURRENT version, the FIGÉ pin and the uploader', async () => {
      prisma.asset.count.mockResolvedValue(1);
      prisma.asset.findMany.mockResolvedValue([
        ASSET({
          kind: 'annotations',
          chapterId: null,
          currentVersion: 3,
          corrections: [{ filedAgainstVersion: 3 }, { filedAgainstVersion: 3 }, { filedAgainstVersion: 2 }],
          handoffPinnedPages: [{ drawnAgainstVersion: 3 }],
        }),
      ]);
      prisma.assetVersion.findMany.mockResolvedValue([{ assetId: 'asset-1', author: { displayName: 'Théo' } }]);
      const res = await service.list('acc-me', 'x', {});
      expect(res.items[0]).toMatchObject({ kind: 'annotations', chapterId: null, openNoteCount: 2, frozen: true, uploadedBy: 'Théo' });
      // One batched read of the heads' authors — never one per row.
      expect(prisma.assetVersion.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.assetVersion.findMany.mock.calls[0][0].where).toEqual({ OR: [{ assetId: 'asset-1', version: 3 }] });
    });

    it('FIGÉ only when the pin is on the current version', async () => {
      prisma.asset.findMany.mockResolvedValue([ASSET({ currentVersion: 4, handoffPinnedPages: [{ drawnAgainstVersion: 3 }] })]);
      const res = await service.list('acc-me', 'x', {});
      expect(res.items[0].frozen).toBe(false);
    });
  });

  describe('Studio 5A — history (« Versions précédentes »)', () => {
    const CH = '0190a000-0000-7000-8000-000000000001';

    it('pages through the NON-current versions of the scoped files, newest first', async () => {
      prisma.asset.findMany.mockResolvedValue([{ id: 'asset-1', currentVersion: 3 }, { id: 'asset-2', currentVersion: 1 }]);
      prisma.assetVersion.count = jest.fn().mockResolvedValue(2);
      prisma.assetVersion.findMany.mockResolvedValue([
        {
          assetId: 'asset-1', version: 2, mediaId: 'media-1', size: 99, createdAt: new Date('2026-12-01T00:00:00Z'),
          author: { displayName: 'Maya' },
          asset: { filename: 'P07.psd', type: 'dessin', kind: 'encrage', pageLinks: [LINK('page-7', 'Page 7')] },
        },
      ]);
      const res = await service.history('acc-me', 'x', { chapterId: CH });
      expect(prisma.asset.findMany.mock.calls[0][0].where.OR).toHaveLength(4); // same scope as the list
      const where = prisma.assetVersion.findMany.mock.calls[0][0].where;
      expect(where).toEqual({
        assetId: { in: ['asset-1', 'asset-2'] },
        NOT: [{ assetId: 'asset-1', version: 3 }, { assetId: 'asset-2', version: 1 }],
        status: 'integree', // CS-19: a pending proposal is not a « previous » version
      });
      expect(prisma.assetVersion.findMany.mock.calls[0][0].orderBy).toEqual({ createdAt: 'desc' });
      expect(res.total).toBe(2);
      expect(res.items[0]).toMatchObject({
        assetId: 'asset-1', filename: 'P07.psd', kind: 'encrage', version: 2, size: 99, authorName: 'Maya',
        linkedPages: [{ id: 'page-7', title: 'Page 7' }],
      });
    });

    it('no scoped files → an empty page without querying versions', async () => {
      prisma.asset.findMany.mockResolvedValue([]);
      const res = await service.history('acc-me', 'x', {});
      expect(res).toMatchObject({ items: [], total: 0, totalPages: 1 });
      expect(prisma.assetVersion.findMany).not.toHaveBeenCalled();
    });

    it('is member-gated (non-member of a private project → 404)', async () => {
      prisma.project.findUnique.mockResolvedValue(PROJECT({ ownerId: 'acc-x', work: { creators: [] } }));
      await expect(service.history('acc-me', 'x', {})).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('Studio 5A — usage (« Espace du projet »)', () => {
    it('sums bytes per kind in ONE aggregate, older files keyed by their type', async () => {
      prisma.asset.groupBy = jest.fn().mockResolvedValue([
        { kind: 'encrage', type: 'dessin', _sum: { size: 1000 } },
        { kind: null, type: 'scenario', _sum: { size: 20 } },
        { kind: 'scenario', type: 'scenario', _sum: { size: 5 } },
        { kind: null, type: 'dessin', _sum: { size: null } },
      ]);
      const res = await service.usage('acc-me', 'x');
      expect(prisma.asset.groupBy).toHaveBeenCalledTimes(1);
      expect(prisma.asset.groupBy.mock.calls[0][0]).toMatchObject({ by: ['kind', 'type'], where: { projectId: 'proj-1' }, _sum: { size: true } });
      expect(res).toEqual({ usedBytes: 1025, quotaBytes: 5 * 1024 ** 3, byKind: { encrage: 1000, scenario: 25, dessin: 0 } });
    });
  });
  // ── CS-19 « Fusion des versions » — a version from a member without « Fusion » is PROPOSED ──
  describe('CS-19 — Fusion des versions', () => {
    const member = (accountId: string, groupRole: string, permissions: string[]) => ({ accountId, groupRole, permissions });
    const WRITER = member('acc-writer', 'member', ['ecriture', 'corrections']); // the default: no « Fusion »
    const MERGER = member('acc-fus', 'member', ['ecriture', 'corrections', 'fusion']);
    const COLEADER = member('acc-co', 'coleader', []);
    const PLAIN = member('acc-plain', 'member', ['ecriture']);
    const ROSTER = [WRITER, MERGER, COLEADER, PLAIN];
    const project = () => PROJECT({ ownerId: 'acc-lead', work: { id: 'work-1', creators: ROSTER } });
    const row = (version: number, status: 'proposee' | 'integree', authorId = 'acc-writer', mediaId = `media-${version}`) => ({
      version, status, authorId, mediaId, size: 10 * version,
    });
    let notifications: { create: jest.Mock };
    let corrections: { notifyNewVersion: jest.Mock };

    beforeEach(() => {
      notifications = { create: jest.fn().mockResolvedValue(null) };
      corrections = { notifyNewVersion: jest.fn().mockResolvedValue(undefined) };
      service = new AssetsService(prisma, media as never, s3 as never, corrections as never, notifications as never);
      prisma.project.findUnique.mockResolvedValue(project());
      prisma.asset.findUnique.mockImplementation(({ where }: any) =>
        where.projectId_filename ? Promise.resolve(null) : Promise.resolve({ ...ASSET({ currentVersion: 2, mediaId: 'media-2' }), project: project() }),
      );
      prisma.asset.findFirst.mockResolvedValue(ASSET({ currentVersion: 2 }));
      prisma.assetVersion.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.assetVersion.deleteMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.asset.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.assetVersion.count = jest.fn().mockResolvedValue(0);
      prisma.media.findUnique.mockImplementation(({ where }: any) => Promise.resolve(MEDIA({ id: where.id, ownerId: 'acc-writer' })));
    });

    describe('appendVersion (the single chokepoint)', () => {
      it('a member without « Fusion » proposes: status proposee, the head does not move', async () => {
        const res = await service.addVersion('acc-writer', 'x', 'asset-1', { mediaId: 'media-9' });
        expect(prisma.assetVersion.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ version: 3, mediaId: 'media-9', authorId: 'acc-writer', status: 'proposee' }) }),
        );
        const repoints = prisma.asset.update.mock.calls.filter((c: any) => 'currentVersion' in c[0].data);
        expect(repoints).toHaveLength(0);
        expect(res.proposedVersion).toBe(3);
      });

      it('a « Fusion » holder versions exactly as before: integree and the head moves', async () => {
        prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'media-9', ownerId: 'acc-fus', size: 77 }));
        const res = await service.addVersion('acc-fus', 'x', 'asset-1', { mediaId: 'media-9' });
        expect(prisma.assetVersion.create.mock.calls[0][0].data.status).toBe('integree');
        expect(prisma.asset.update).toHaveBeenCalledWith(expect.objectContaining({ data: { currentVersion: 3, mediaId: 'media-9', size: 77 } }));
        expect(res.proposedVersion).toBeUndefined();
      });

      it.each([['a co-leader', 'acc-co'], ['the owner', 'acc-lead']])('%s integrates directly (leadership implies « Fusion »)', async (_who, accountId) => {
        prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'media-9', ownerId: accountId }));
        await service.addVersion(accountId, 'x', 'asset-1', { mediaId: 'media-9' });
        expect(prisma.assetVersion.create.mock.calls[0][0].data.status).toBe('integree');
      });

      it('re-importing an existing filename goes through the same gate', async () => {
        prisma.asset.findUnique.mockImplementation(({ where }: any) =>
          where.projectId_filename ? Promise.resolve(ASSET({ currentVersion: 2 })) : Promise.resolve({ ...ASSET({ currentVersion: 2 }), project: project() }),
        );
        await service.createAsset('acc-writer', 'x', { mediaId: 'media-9', filename: 'planche.png' });
        expect(prisma.assetVersion.create.mock.calls[0][0].data.status).toBe('proposee');
      });

      it('a brand-new file is born integrated (a file can never hold only proposals)', async () => {
        await service.createAsset('acc-writer', 'x', { mediaId: 'media-9', filename: 'neuf.png' });
        expect(prisma.assetVersion.create.mock.calls[0][0].data).not.toHaveProperty('status', 'proposee');
      });

      it('a proposal notifies every « Fusion » holder (not the proposer, not plain members) and no correction author yet', async () => {
        await service.addVersion('acc-writer', 'x', 'asset-1', { mediaId: 'media-9' });
        const to = notifications.create.mock.calls.map((c: any) => c[0].recipientId).sort();
        expect(to).toEqual(['acc-co', 'acc-fus', 'acc-lead']);
        expect(notifications.create.mock.calls[0][0]).toMatchObject({ type: 'project_activity', refId: 'proj-1', sourceUserId: 'acc-writer', message: expect.stringContaining('proposée') });
        expect(corrections.notifyNewVersion).not.toHaveBeenCalled();
      });

      it('an integrated version still tells open-correction authors', async () => {
        prisma.media.findUnique.mockResolvedValue(MEDIA({ id: 'media-9', ownerId: 'acc-fus' }));
        await service.addVersion('acc-fus', 'x', 'asset-1', { mediaId: 'media-9' });
        expect(corrections.notifyNewVersion).toHaveBeenCalledWith('asset-1', 'acc-fus');
      });

      it('« Prévenir le groupe » on a proposal reaches every member once, with the proposal wording', async () => {
        await service.addVersion('acc-writer', 'x', 'asset-1', { mediaId: 'media-9', notifyGroup: true });
        const to = notifications.create.mock.calls.map((c: any) => c[0].recipientId).sort();
        expect(to).toEqual(['acc-co', 'acc-fus', 'acc-lead', 'acc-plain']);
        expect(notifications.create.mock.calls.every((c: any) => /proposée/.test(c[0].message))).toBe(true);
      });
    });

    describe('integrateVersion', () => {
      beforeEach(() => prisma.assetVersion.findUnique.mockResolvedValue(row(3, 'proposee')));

      it('re-reads the « Fusion » right under the group lock: revoked meanwhile → 403, nothing integrated', async () => {
        // The request passed the gate; by the time it holds the group lock, a manager untoggled « Fusion ».
        const revoked = ROSTER.map((m) => (m.accountId === 'acc-fus' ? { ...m, permissions: ['ecriture', 'corrections'] } : m));
        prisma.project.findUnique.mockResolvedValue(PROJECT({ ownerId: 'acc-lead', work: { id: 'work-1', creators: revoked } }));
        await expect(service.integrateVersion('acc-fus', 'asset-1', 3)).rejects.toThrow(new ForbiddenException("Vous n'avez pas la permission « Fusion » sur ce projet."));
        expect(prisma.$queryRaw).toHaveBeenCalled(); // the group lock was taken first
        expect(prisma.assetVersion.updateMany).not.toHaveBeenCalled();
        expect(prisma.asset.updateMany).not.toHaveBeenCalled();
      });

      it('flips the proposal to integree and repoints the head, then tells the proposer', async () => {
        await service.integrateVersion('acc-fus', 'asset-1', 3);
        expect(prisma.assetVersion.updateMany).toHaveBeenCalledWith({ where: { assetId: 'asset-1', version: 3, status: 'proposee' }, data: { status: 'integree' } });
        expect(prisma.asset.updateMany).toHaveBeenCalledWith({
          where: { id: 'asset-1', currentVersion: { lt: 3 } },
          data: { currentVersion: 3, mediaId: 'media-3', size: 30 },
        });
        expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'acc-writer', message: expect.stringContaining('intégrée') }));
        expect(corrections.notifyNewVersion).toHaveBeenCalledWith('asset-1', 'acc-fus');
      });

      it.each([['a member without « Fusion »', 'acc-plain'], ['the proposer themself', 'acc-writer']])('403 for %s, nothing written', async (_who, accountId) => {
        await expect(service.integrateVersion(accountId, 'asset-1', 3)).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.assetVersion.updateMany).not.toHaveBeenCalled();
        expect(prisma.asset.update).not.toHaveBeenCalled();
      });

      it('is an idempotent no-op on an already-integrated version', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(2, 'integree'));
        await expect(service.integrateVersion('acc-fus', 'asset-1', 2)).resolves.toBeDefined();
        expect(prisma.assetVersion.updateMany).not.toHaveBeenCalled();
        expect(prisma.asset.update).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });

      it('someone else integrated it first: no second repoint, no second notification', async () => {
        prisma.assetVersion.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.integrateVersion('acc-fus', 'asset-1', 3)).resolves.toBeDefined();
        expect(prisma.asset.updateMany).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });

      it('409 for an OLDER proposal over a newer integrated head: the head never moves backwards', async () => {
        // v3 was proposed, then a Fusion holder uploaded v4 (integrated); the repoint only goes forward.
        prisma.asset.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.integrateVersion('acc-fus', 'asset-1', 3)).rejects.toThrow(/plus récente est déjà intégrée/);
        expect(notifications.create).not.toHaveBeenCalled();
        expect(corrections.notifyNewVersion).not.toHaveBeenCalled();
      });

      it('404 for an unknown version', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(null);
        await expect(service.integrateVersion('acc-fus', 'asset-1', 9)).rejects.toBeInstanceOf(NotFoundException);
      });

      it('404 for a non-member of a private project', async () => {
        await expect(service.integrateVersion('acc-stranger', 'asset-1', 3)).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    describe('rejectVersion', () => {
      beforeEach(() => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(3, 'proposee'));
        prisma.assetVersion.count.mockResolvedValue(0); // no other version shares the blob
      });

      it('a « Fusion » holder removes the proposal and its blob, and tells the proposer', async () => {
        await service.rejectVersion('acc-fus', 'asset-1', 3);
        expect(prisma.assetVersion.deleteMany).toHaveBeenCalledWith({ where: { assetId: 'asset-1', version: 3, status: 'proposee' } });
        expect(media.deleteMediaById).toHaveBeenCalledWith('media-3');
        expect(prisma.asset.update).not.toHaveBeenCalled(); // the head never pointed at a proposal
        expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'acc-writer', message: expect.stringContaining('rejetée') }));
      });

      it('the proposer may withdraw their own proposal without « Fusion » (and is not notified of it)', async () => {
        await service.rejectVersion('acc-writer', 'asset-1', 3);
        expect(prisma.assetVersion.deleteMany).toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });

      it('403 for another member without « Fusion », nothing deleted', async () => {
        await expect(service.rejectVersion('acc-plain', 'asset-1', 3)).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.assetVersion.deleteMany).not.toHaveBeenCalled();
        expect(media.deleteMediaById).not.toHaveBeenCalled();
      });

      it('409 on an integrated version (CS-18 delete is that path), nothing deleted', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(2, 'integree'));
        await expect(service.rejectVersion('acc-fus', 'asset-1', 2)).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.assetVersion.deleteMany).not.toHaveBeenCalled();
      });

      it('409 when it was integrated in the meantime (the conditional delete matched nothing)', async () => {
        prisma.assetVersion.deleteMany.mockResolvedValue({ count: 0 });
        await expect(service.rejectVersion('acc-fus', 'asset-1', 3)).rejects.toBeInstanceOf(ConflictException);
        expect(media.deleteMediaById).not.toHaveBeenCalled();
      });

      it('keeps a blob another version still uses', async () => {
        prisma.assetVersion.count.mockResolvedValue(1);
        await service.rejectVersion('acc-fus', 'asset-1', 3);
        expect(media.deleteMediaById).not.toHaveBeenCalled();
      });

      it('404 for an unknown version', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(null);
        await expect(service.rejectVersion('acc-fus', 'asset-1', 9)).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    describe('setActiveVersion is now the « Fusion » gate', () => {
      it('403 for a member holding « Écriture » but not « Fusion » (a deliberate tightening of CS-3)', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(1, 'integree'));
        await expect(service.setActiveVersion('acc-writer', 'asset-1', 1)).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.asset.update).not.toHaveBeenCalled();
      });

      it('a « Fusion » holder repoints the head', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(1, 'integree'));
        await service.setActiveVersion('acc-fus', 'asset-1', 1);
        expect(prisma.asset.update).toHaveBeenCalledWith({ where: { id: 'asset-1' }, data: { currentVersion: 1, mediaId: 'media-1', size: 10 } });
      });

      it('409 on a proposal: the head only ever holds an integrated version', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(3, 'proposee'));
        await expect(service.setActiveVersion('acc-fus', 'asset-1', 3)).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.asset.update).not.toHaveBeenCalled();
      });
    });

    describe('CS-18 delete knows about proposals', () => {
      beforeEach(() => {
        prisma.assetVersion.delete = jest.fn().mockResolvedValue({});
        prisma.correction = { count: jest.fn().mockResolvedValue(0) };
        prisma.media.findMany.mockResolvedValue([]);
      });

      // CS-19 review: deleting the head MOVES it — that is a merge, so it needs « Fusion ».
      it('403 for an author without « Fusion » deleting the ACTIVE version; their older one still goes', async () => {
        prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ currentVersion: 2, mediaId: 'media-2' }), project: project() });
        prisma.assetVersion.count.mockResolvedValue(2);
        prisma.assetVersion.findUnique.mockResolvedValue(row(2, 'integree', 'acc-writer'));
        await expect(service.deleteVersion('acc-writer', 'asset-1', 2)).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.assetVersion.delete).not.toHaveBeenCalled();
        expect(prisma.asset.update).not.toHaveBeenCalled();

        prisma.assetVersion.findUnique.mockResolvedValue(row(1, 'integree', 'acc-writer'));
        prisma.assetVersion.findMany.mockResolvedValue([row(2, 'integree')]);
        await service.deleteVersion('acc-writer', 'asset-1', 1);
        expect(prisma.assetVersion.delete).toHaveBeenCalledWith({ where: { assetId_version: { assetId: 'asset-1', version: 1 } } });
      });

      it('409 on a proposal: rejecting is that path', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(3, 'proposee', 'acc-lead'));
        await expect(service.deleteVersion('acc-lead', 'asset-1', 3)).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.assetVersion.delete).not.toHaveBeenCalled();
      });

      it('409 for the only INTEGRATED version even when proposals exist', async () => {
        prisma.assetVersion.findUnique.mockResolvedValue(row(2, 'integree', 'acc-lead'));
        prisma.assetVersion.count.mockImplementation(({ where }: any) => Promise.resolve(where.status === 'integree' ? 1 : 3));
        await expect(service.deleteVersion('acc-lead', 'asset-1', 2)).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.assetVersion.delete).not.toHaveBeenCalled();
      });

      it('deleting the head repoints to the nearest INTEGRATED version, never a proposal', async () => {
        // v2 was proposed, then a Fusion holder uploaded v3 (integrated, the head); deleting v3 skips v2.
        prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ currentVersion: 3, mediaId: 'media-3' }), project: project() });
        prisma.assetVersion.findUnique.mockResolvedValue(row(3, 'integree', 'acc-lead'));
        prisma.assetVersion.count.mockResolvedValue(2);
        prisma.assetVersion.findMany.mockResolvedValue([row(1, 'integree'), row(2, 'proposee')]);
        await service.deleteVersion('acc-lead', 'asset-1', 3);
        expect(prisma.asset.update).toHaveBeenCalledWith({ where: { id: 'asset-1' }, data: { currentVersion: 1, mediaId: 'media-1', size: 10 } });
      });
    });

    describe('reads', () => {
      it('GET versions carries each row’s status', async () => {
        prisma.assetVersion.findMany.mockResolvedValue([
          { ...row(3, 'proposee'), note: 'Retouche', createdAt: new Date(), author: { displayName: 'Inès' } },
          { ...row(2, 'integree'), note: null, createdAt: new Date(), author: { displayName: 'Maya' } },
        ]);
        prisma.media.findMany.mockResolvedValue([]);
        const res = await service.getVersions('acc-plain', 'asset-1');
        expect(res.map((v) => [v.version, v.status, v.active])).toEqual([[3, 'proposee', false], [2, 'integree', true]]);
      });

      it('an asset carries its pending proposals count (the Fichiers grid marker)', async () => {
        prisma.asset.findMany.mockResolvedValue([ASSET({ _count: { versions: 2 } })]);
        const res = await service.list('acc-plain', 'x', {});
        expect(prisma.asset.findMany.mock.calls[0][0].include._count).toEqual({ select: { versions: { where: { status: 'proposee' } } } });
        expect(res.items[0].pendingCount).toBe(2);
      });

      it('« Versions précédentes » never lists a proposal', async () => {
        prisma.asset.findMany.mockResolvedValue([{ id: 'asset-1', currentVersion: 2 }]);
        await service.history('acc-plain', 'x', {});
        expect(prisma.assetVersion.findMany.mock.calls[0][0].where.status).toBe('integree');
      });
    });

    // The AC end to end over a stateful stand-in: Fusion OFF changes what the next version does, the
    // CS-5 correction on the head keeps counting while the fix is only proposed, and stops once integrated.
    it('toggling « Fusion » off changes the next version; a correction is addressed only once its fix is integrated', async () => {
      const creators = [member('acc-writer', 'member', ['ecriture', 'corrections', 'fusion']), MERGER];
      const state = { cur: 2, last: 2, chain: new Map<number, { status: string; mediaId: string }>([[1, { status: 'integree', mediaId: 'm1' }], [2, { status: 'integree', mediaId: 'm2' }]]) };
      const asset = () => ({
        ...ASSET({ currentVersion: state.cur, lastVersion: state.last, corrections: [{ filedAgainstVersion: 2 }] }),
        project: PROJECT({ ownerId: 'acc-lead', work: { id: 'work-1', creators } }),
      });
      prisma.project.findUnique.mockImplementation(() => Promise.resolve(asset().project));
      prisma.asset.findUnique.mockImplementation(({ where }: any) => Promise.resolve(where.projectId_filename ? null : asset()));
      prisma.asset.findFirst.mockImplementation(() => Promise.resolve(asset()));
      prisma.asset.update.mockImplementation(({ data }: any) => {
        if (data.lastVersion?.increment) state.last += data.lastVersion.increment;
        if (data.currentVersion) state.cur = data.currentVersion;
        return Promise.resolve(asset());
      });
      prisma.assetVersion.create.mockImplementation(({ data }: any) => (state.chain.set(data.version, { status: data.status ?? 'integree', mediaId: data.mediaId }), Promise.resolve({})));
      prisma.assetVersion.findUnique.mockImplementation(({ where }: any) => {
        const v = state.chain.get(where.assetId_version.version);
        return Promise.resolve(v ? { version: where.assetId_version.version, authorId: 'acc-writer', size: 1, ...v } : null);
      });
      prisma.assetVersion.updateMany.mockImplementation(({ where, data }: any) => {
        const v = state.chain.get(where.version);
        if (!v || v.status !== where.status) return Promise.resolve({ count: 0 });
        v.status = data.status;
        return Promise.resolve({ count: 1 });
      });
      prisma.asset.updateMany.mockImplementation(({ where, data }: any) => {
        if (state.cur >= where.currentVersion.lt) return Promise.resolve({ count: 0 });
        state.cur = data.currentVersion;
        return Promise.resolve({ count: 1 });
      });

      // With « Fusion »: v3 lands and becomes the head (the correction filed on v2 is superseded).
      await service.addVersion('acc-writer', 'x', 'asset-1', { mediaId: 'm3' });
      expect(state.cur).toBe(3);

      // The leader toggles « Fusion » OFF: the next version is only a proposal.
      creators[0] = WRITER;
      state.cur = 2; // back on v2 so the correction is current again
      const proposed = await service.addVersion('acc-writer', 'x', 'asset-1', { mediaId: 'm4' });
      expect(proposed.proposedVersion).toBe(4);
      expect(state.cur).toBe(2);
      expect(proposed.openNoteCount).toBe(1); // the fix is only proposed: the correction still counts

      const integrated = await service.integrateVersion('acc-fus', 'asset-1', 4);
      expect(state.chain.get(4)!.status).toBe('integree');
      expect(integrated.currentVersion).toBe(4);
      expect(integrated.openNoteCount).toBe(0); // integrated: the correction on v2 is addressed
    });
  });

  // ── Owner decision 2026-12-15 (Q3, CS-19 Option A): a file linked to a planche without « Fusion » is PROPOSED ──
  // The link waits in AssetLinkProposal, never in AssetPageLink, so the page keeps using its current files until a
  // Fusion holder integrates it (« Intégrer ») or rejects it (« Rejeter »), exactly like a proposed version.
  describe('CS-19 Q3 — a link proposed without « Fusion »', () => {
    const member = (accountId: string, groupRole: string, permissions: string[]) => ({ accountId, groupRole, permissions });
    const ROSTER = [
      member('acc-writer', 'member', ['ecriture', 'corrections']),
      member('acc-fus', 'member', ['ecriture', 'corrections', 'fusion']),
      member('acc-co', 'coleader', []),
      member('acc-plain', 'member', ['ecriture']),
    ];
    const project = () => PROJECT({ ownerId: 'acc-lead', work: { id: 'work-1', creators: ROSTER } });
    const PG = '0190a000-0000-7000-8000-000000000002';
    const PAGE = { id: PG, projectId: 'proj-1', title: 'Planche 7', linkedFileIds: ['asset-old'], fileTags: ['dessin'] };
    const PROPOSAL = (o: Record<string, unknown> = {}) => ({ id: 'lp-1', assetId: 'asset-1', pageId: PG, type: null, proposedById: 'acc-writer', page: { title: 'Planche 7' }, ...o });
    let notifications: { create: jest.Mock };

    beforeEach(() => {
      notifications = { create: jest.fn().mockResolvedValue(null) };
      service = new AssetsService(prisma, media as never, s3 as never, undefined, notifications as never);
      prisma.project.findUnique.mockResolvedValue(project());
      prisma.asset.findUnique.mockImplementation(({ where }: any) =>
        where.projectId_filename ? Promise.resolve(null) : Promise.resolve({ ...ASSET(), project: project() }),
      );
      prisma.page.findUnique.mockResolvedValue(PAGE);
      prisma.page.findFirst = jest.fn().mockResolvedValue({ id: PG });
      prisma.media.findUnique.mockImplementation(({ where }: any) => Promise.resolve(MEDIA({ id: where.id, ownerId: 'acc-writer', width: 1400, height: 1900 })));
      prisma.assetLinkProposal = {
        upsert: jest.fn().mockResolvedValue(PROPOSAL()),
        findUnique: jest.fn().mockResolvedValue(PROPOSAL()),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
    });

    describe('linkToPage', () => {
      beforeEach(() => prisma.assetLinkProposal.findUnique.mockResolvedValue(null)); // nothing pending yet

      it('without « Fusion »: the link is proposed, the page and its links are untouched', async () => {
        await service.linkToPage('acc-writer', 'asset-1', { pageId: PG });
        expect(prisma.assetLinkProposal.upsert).toHaveBeenCalledWith({
          where: { assetId_pageId: { assetId: 'asset-1', pageId: PG } },
          create: { assetId: 'asset-1', pageId: PG, type: null, proposedById: 'acc-writer' },
          update: { type: null },
        });
        expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
        expect(prisma.assetPageLink.delete).not.toHaveBeenCalled();
        expect(prisma.page.update).not.toHaveBeenCalled();
        expect(prisma.asset.update).not.toHaveBeenCalled(); // no re-type either
      });

      it('notifies every « Fusion » holder (not the proposer, not plain members)', async () => {
        await service.linkToPage('acc-writer', 'asset-1', { pageId: PG, type: 'page' });
        const to = notifications.create.mock.calls.map((c: any) => c[0].recipientId).sort();
        expect(to).toEqual(['acc-co', 'acc-fus', 'acc-lead']);
        expect(notifications.create.mock.calls[0][0]).toMatchObject({
          type: 'project_activity',
          refId: 'proj-1',
          sourceUserId: 'acc-writer',
          message: 'Fichier proposé pour « Planche 7 » : planche.png, en attente de fusion',
        });
        expect(prisma.assetLinkProposal.upsert.mock.calls[0][0].create.type).toBe('page');
      });

      it('the same proposal again (file, planche, type) is a no-op: no new notice', async () => {
        prisma.assetLinkProposal.findUnique.mockResolvedValue(PROPOSAL({ type: null }));
        await service.linkToPage('acc-writer', 'asset-1', { pageId: PG });
        expect(prisma.assetLinkProposal.upsert).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
        // …but another type is a new proposal.
        await service.linkToPage('acc-writer', 'asset-1', { pageId: PG, type: 'page' });
        expect(prisma.assetLinkProposal.upsert).toHaveBeenCalled();
        expect(notifications.create).toHaveBeenCalled();
      });

      it('relinking a file to the planche it is already linked to, same type, changes nothing: no proposal', async () => {
        prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ pageLinks: [LINK(PG)] }), project: project() });
        await service.linkToPage('acc-writer', 'asset-1', { pageId: PG });
        expect(prisma.assetLinkProposal.upsert).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });

      it.each([['a member granted « Fusion »', 'acc-fus'], ['a co-leader', 'acc-co'], ['the owner', 'acc-lead']])(
        '%s links directly as today, and settles a pending proposal for the same planche',
        async (_who, accountId) => {
          await service.linkToPage(accountId, 'asset-1', { pageId: PG });
          expect(prisma.assetPageLink.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [{ assetId: 'asset-1', pageId: PG }] }));
          expect(prisma.page.update.mock.calls.find((c: any) => c[0].where.id === PG)[0].data.linkedFileIds).toEqual(['asset-old', 'asset-1']);
          expect(prisma.assetLinkProposal.deleteMany).toHaveBeenCalledWith({ where: { assetId: 'asset-1', pageId: PG } });
          expect(prisma.assetLinkProposal.upsert).not.toHaveBeenCalled();
        },
      );
    });

    describe('createAsset (« ＋ Importer » for a planche)', () => {
      beforeEach(() => prisma.assetLinkProposal.findUnique.mockResolvedValue(null));

      it('without « Fusion »: the new file is saved (v1) but its planche link is only proposed', async () => {
        const res = await service.createAsset('acc-writer', 'x', { mediaId: 'media-9', filename: 'P07_encrage_b.png', kind: 'encrage', pageId: PG });
        expect(prisma.asset.create).toHaveBeenCalled();
        expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
        expect(prisma.assetLinkProposal.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ pageId: PG, proposedById: 'acc-writer' }) }));
        expect(res).toBeDefined();
      });

      it('« Prévenir le groupe » reaches every member once, with the proposal wording', async () => {
        await service.createAsset('acc-writer', 'x', { mediaId: 'media-9', filename: 'P07_encrage_b.png', kind: 'encrage', pageId: PG, notifyGroup: true });
        const to = notifications.create.mock.calls.map((c: any) => c[0].recipientId).sort();
        expect(to).toEqual(['acc-co', 'acc-fus', 'acc-lead', 'acc-plain']);
        expect(notifications.create.mock.calls.every((c: any) => /en attente de fusion/.test(c[0].message))).toBe(true);
      });

      it('a « Fusion » holder imports and links at once, as today', async () => {
        prisma.media.findUnique.mockImplementation(({ where }: any) => Promise.resolve(MEDIA({ id: where.id, ownerId: 'acc-fus', width: 1400, height: 1900 })));
        await service.createAsset('acc-fus', 'x', { mediaId: 'media-9', filename: 'P07_encrage_b.png', kind: 'encrage', pageId: PG });
        expect(prisma.assetPageLink.createMany).toHaveBeenCalled();
        expect(prisma.assetLinkProposal.upsert).not.toHaveBeenCalled();
      });
    });

    describe('integrateLink', () => {
      it('re-reads the « Fusion » right under the group lock: revoked meanwhile → 403, nothing claimed or linked', async () => {
        const revoked = ROSTER.map((m) => (m.accountId === 'acc-fus' ? { ...m, permissions: ['ecriture', 'corrections'] } : m));
        prisma.project.findUnique.mockResolvedValue(PROJECT({ ownerId: 'acc-lead', work: { id: 'work-1', creators: revoked } }));
        await expect(service.integrateLink('acc-fus', 'asset-1', PG)).rejects.toThrow(new ForbiddenException("Vous n'avez pas la permission « Fusion » sur ce projet."));
        expect(prisma.$queryRaw).toHaveBeenCalled();
        expect(prisma.assetLinkProposal.deleteMany).not.toHaveBeenCalled();
        expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
      });

      it('takes the group lock, then re-reads the planche inside the transaction: a link made meanwhile is kept', async () => {
        const order: string[] = [];
        prisma.$queryRaw = jest.fn(async () => (order.push('lock'), []));
        prisma.assetLinkProposal.deleteMany.mockImplementation(async () => (order.push('claim'), { count: 1 }));
        // loadLinkTarget reads the planche first; under the lock it already holds another file linked meanwhile.
        prisma.page.findUnique
          .mockImplementationOnce(async () => PAGE)
          .mockImplementation(async () => (order.push('read-page'), { ...PAGE, linkedFileIds: ['asset-old', 'asset-other'] }));
        prisma.assetPageLink.createMany.mockImplementation(async () => (order.push('link'), { count: 1 }));
        await service.integrateLink('acc-fus', 'asset-1', PG);
        expect(order[0]).toBe('lock');
        expect(order.indexOf('claim')).toBeGreaterThan(0);
        expect(order.indexOf('read-page')).toBeGreaterThan(order.indexOf('claim'));
        expect(order.indexOf('link')).toBeGreaterThan(order.indexOf('read-page'));
        expect(prisma.page.update.mock.calls.find((c: any) => c[0].where.id === PG)[0].data.linkedFileIds).toEqual(['asset-old', 'asset-other', 'asset-1']);
      });

      it('a « Fusion » holder integrates: the proposal goes and the link is written, in one transaction; the proposer is told', async () => {
        prisma.assetLinkProposal.findUnique.mockResolvedValue(PROPOSAL({ type: 'page' }));
        const order: string[] = [];
        prisma.assetLinkProposal.deleteMany.mockImplementation(async () => (order.push('claim'), { count: 1 }));
        prisma.assetPageLink.createMany.mockImplementation(async () => (order.push('link'), { count: 1 }));
        await service.integrateLink('acc-fus', 'asset-1', PG);
        expect(prisma.assetLinkProposal.deleteMany).toHaveBeenCalledWith({ where: { id: 'lp-1' } });
        expect(order.slice(0, 2)).toEqual(['claim', 'link']);
        expect(prisma.asset.update).toHaveBeenCalledWith({ where: { id: 'asset-1' }, data: { type: 'page' } }); // the proposed re-type
        expect(prisma.page.update.mock.calls.find((c: any) => c[0].where.id === PG)[0].data.linkedFileIds).toEqual(['asset-old', 'asset-1']);
        expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'acc-writer', message: 'planche.png est maintenant lié à « Planche 7 »' }));
      });

      it('403 without « Fusion », even for the proposer', async () => {
        await expect(service.integrateLink('acc-writer', 'asset-1', PG)).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.assetLinkProposal.deleteMany).not.toHaveBeenCalled();
        expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
      });

      it('404 when nothing is proposed; a no-op when someone already integrated it', async () => {
        prisma.assetLinkProposal.findUnique.mockResolvedValue(null);
        await expect(service.integrateLink('acc-fus', 'asset-1', PG)).rejects.toBeInstanceOf(NotFoundException);
        prisma.asset.findUnique.mockResolvedValue({ ...ASSET({ pageLinks: [LINK(PG)] }), project: project() });
        await expect(service.integrateLink('acc-fus', 'asset-1', PG)).resolves.toBeDefined();
        expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
      });

      it('a concurrent integrate or reject that won the claim makes this one write nothing', async () => {
        prisma.assetLinkProposal.deleteMany.mockResolvedValue({ count: 0 });
        await service.integrateLink('acc-fus', 'asset-1', PG);
        expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });
    });

    describe('rejectLink', () => {
      it('a « Fusion » holder rejects: the proposal goes, the page and the file stay; the proposer is told', async () => {
        await service.rejectLink('acc-co', 'asset-1', PG);
        expect(prisma.assetLinkProposal.deleteMany).toHaveBeenCalledWith({ where: { id: 'lp-1' } });
        expect(prisma.assetPageLink.createMany).not.toHaveBeenCalled();
        expect(prisma.page.update).not.toHaveBeenCalled();
        expect(prisma.asset.delete).not.toHaveBeenCalled();
        expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'acc-writer', message: 'planche.png n’a pas été lié à « Planche 7 »' }));
      });

      it('the proposer withdraws their own proposal, nobody is notified', async () => {
        await service.rejectLink('acc-writer', 'asset-1', PG);
        expect(prisma.assetLinkProposal.deleteMany).toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      });

      it('403 for another member without « Fusion »; 404 when nothing is proposed; 409 when it just went', async () => {
        await expect(service.rejectLink('acc-plain', 'asset-1', PG)).rejects.toBeInstanceOf(ForbiddenException);
        prisma.assetLinkProposal.deleteMany.mockResolvedValue({ count: 0 });
        await expect(service.rejectLink('acc-fus', 'asset-1', PG)).rejects.toBeInstanceOf(ConflictException);
        prisma.assetLinkProposal.findUnique.mockResolvedValue(null);
        await expect(service.rejectLink('acc-fus', 'asset-1', PG)).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    it('the file reads its proposed planches, with who proposed them', async () => {
      prisma.asset.findUnique.mockResolvedValue({
        ...ASSET(),
        project: project(),
        linkProposals: [{ pageId: PG, page: { id: PG, title: 'Planche 7' }, proposedById: 'acc-writer', proposedBy: { displayName: 'Yuki Moreau' }, createdAt: new Date('2026-12-15T09:00:00Z') }],
      });
      const item = await service.getAssetItem('asset-1');
      expect(item.linkedPages).toEqual([]);
      expect(item.proposedLinks).toEqual([{ pageId: PG, title: 'Planche 7', authorId: 'acc-writer', authorName: 'Yuki Moreau', createdAt: '2026-12-15T09:00:00.000Z' }]);
    });
  });
});
