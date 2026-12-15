import { NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { resolveGenre, normalizeGenres } from '@encre-et-plume/shared';
import { ProfilesService } from './profiles.service';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { PUBLIC_CONTENT } from '../moderation/visibility';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const BASE_ACCOUNT = {
  id: 'acc-1',
  displayName: 'Yuki Moreau',
  email: 'yuki@test.com',
  passwordHash: 'hash',
  role: 'utilisateur' as const,
  verified: false,
  profileSlug: 'yuki-moreau',
  avatar: null,
  createdAt: new Date('2026-01-01'),
};

const BASE_PROFILE = {
  id: 'prof-1',
  accountId: 'acc-1',
  coverImage: null,
  specialty: 'encre & screentone',
  city: 'Lyon, FR',
  bio: 'Ma bio',
  seekingActive: false,
  seekingTargetRole: null,
  seekingGenres: [] as string[],
  seekingProjectLength: null,
  tags: ['Seinen', 'Thriller'] as string[],
  createdAt: new Date('2026-01-01'),
};

const PORTFOLIO_ITEM = {
  id: 'item-1',
  profileId: 'prof-1',
  image: 'https://example.com/img.jpg',
  caption: 'My art',
  order: 0,
  createdAt: new Date('2026-01-01'),
};

// ─── Genre vocabulary (@encre-et-plume/shared) tests (T-S1) ───────────────────

describe('genre vocabulary (@encre-et-plume/shared)', () => {
  it('resolveGenre matches a canonical fr label case-insensitively', () => {
    expect(resolveGenre('seinen')).toBe('Seinen');
  });

  it('resolveGenre matches diacritics-insensitively (via en field)', () => {
    expect(resolveGenre('Shonen')).toBe('Shōnen');
  });

  it('resolveGenre matches a multi-word genre', () => {
    expect(resolveGenre('Dark Fantasy')).toBe('Dark Fantasy');
  });

  it('resolveGenre returns null for an unknown genre', () => {
    expect(resolveGenre('Not A Genre')).toBeNull();
  });

  it('resolveGenre matches via the en field when fr differs', () => {
    expect(resolveGenre('Crime')).toBe('Policier');
  });

  it('normalizeGenres canonicalizes, dedupes, and drops unknowns (order preserved)', () => {
    expect(normalizeGenres(['seinen', 'SEINEN', 'xyz'])).toEqual(['Seinen']);
  });
});

// ─── ProfilesService tests ─────────────────────────────────────────────────────

describe('ProfilesService (AD-6)', () => {
  const make = () => {
    const prisma = { account: { findUnique: jest.fn() } };
    return { prisma, svc: new ProfilesService(prisma as never, {} as never, {} as never, {} as never) };
  };
  it('a banned profile and its collections answer the same 404 as an unknown one', async () => {
    const { prisma, svc } = make();
    prisma.account.findUnique.mockResolvedValue({ id: 'u2', bannedAt: new Date(), profile: null });
    await expect(svc.getBySlug('aya')).rejects.toThrow('Not Found');
    await expect(svc.getCollections('aya')).rejects.toThrow('Not Found');
  });
});

describe('ProfilesService', () => {
  let service: ProfilesService;
  let prisma: {
    account: { findUnique: jest.Mock };
    profile: { upsert: jest.Mock; findUnique: jest.Mock };
    work: { findMany: jest.Mock };
    illustration: { findMany: jest.Mock };
  };
  let blocks: { pairFlags: jest.Mock; isBlockedPair: jest.Mock };
  let connections: { stateBetween: jest.Mock };
  let follows: { countFollowers: jest.Mock; isFollowing: jest.Mock };

  beforeEach(() => {
    prisma = {
      account: { findUnique: jest.fn() },
      profile: { upsert: jest.fn(), findUnique: jest.fn() },
      work: { findMany: jest.fn().mockResolvedValue([]) },
      illustration: { findMany: jest.fn().mockResolvedValue([]) },
    };
    blocks = {
      pairFlags: jest.fn().mockResolvedValue({ viewerHasBlocked: false, blockedByTarget: false }),
      isBlockedPair: jest.fn().mockResolvedValue(false),
    };
    connections = { stateBetween: jest.fn().mockResolvedValue('none') };
    follows = { countFollowers: jest.fn().mockResolvedValue(3), isFollowing: jest.fn().mockResolvedValue(true) };
    service = new ProfilesService(
      prisma as unknown as PrismaService,
      blocks as unknown as never,
      connections as unknown as never,
      follows as unknown as never,
    );
  });

  // ── getBySlug ────────────────────────────────────────────────────────────────

  describe('getBySlug', () => {
    it('returns composed ProfileResponse when profile row exists', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.slug).toBe('yuki-moreau');
      expect(res.displayName).toBe('Yuki Moreau');
      expect(res.tags).toEqual(['Seinen', 'Thriller']);
      expect(res.specialty).toBe('encre & screentone');
      expect(res.city).toBe('Lyon, FR');
      // roleLine no longer includes the city (location shows as "Région, Pays" instead).
      expect(res.roleLine).toBe('encre & screentone');
      expect(res.counters).toEqual({ followers: 3, likes: 0, works: 0, supporters: 0 });
      expect(res.viewerIsFollowing).toBe(false); // visitor
    });

    it('flags viewerIsFollowing for a signed-in non-owner viewer', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      const res = await service.getBySlug('yuki-moreau', 'viewer-1');
      expect(follows.isFollowing).toHaveBeenCalledWith('viewer-1', BASE_ACCOUNT.id);
      expect(res.viewerIsFollowing).toBe(true);
    });

    it('returns default nulls/empty arrays when no Profile row exists (D6)', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: null });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.slug).toBe('yuki-moreau');
      expect(res.coverImage).toBeNull();
      expect(res.roleLine).toBeNull();
      expect(res.tags).toEqual([]);
      expect(res.bio).toBeNull();
      expect(res.seeking.active).toBe(false);
      expect(res.seeking.text).toBeNull();
    });

    it('throws NotFoundException for unknown slug', async () => {
      prisma.account.findUnique.mockResolvedValue(null);

      await expect(service.getBySlug('no-such-slug')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ── getCollections (DR-12 / BE-5) ──────────────────────────────────────────────

  describe('getCollections', () => {
    it("returns the account's collections + only standalone (uncollected) illustrations", async () => {
      prisma.account.findUnique.mockResolvedValue({ id: 'acc-1' });
      prisma.work.findMany.mockResolvedValue([
        { id: 'w1', slug: 'carnet-d-encre', title: "Carnet d'Encre", coverImage: null, _count: { collectionItems: 3 } },
      ]);
      prisma.illustration.findMany.mockResolvedValue([
        { id: 'i9', title: 'Solo', artistName: 'Yuki', artist: { profileSlug: 'yuki-moreau' }, category: 'personnages', genres: [], likeCount: 4, image: null },
      ]);

      const res = await service.getCollections('yuki-moreau');

      // collections scoped to owned, published Illustration(s) works
      const workWhere = prisma.work.findMany.mock.calls[0][0].where;
      expect(workWhere.format).toBe('Illustration(s)');
      expect(workWhere.creators).toEqual({ some: { accountId: 'acc-1' } });
      expect(workWhere).toMatchObject(PUBLIC_CONTENT); // AD-4: a revoked collection leaves the public profile
      expect(res.collections).toEqual([{ id: 'w1', slug: 'carnet-d-encre', title: "Carnet d'Encre", cover: null, count: 3 }]);

      // standalone = published illustrations with no collection membership
      const illuWhere = prisma.illustration.findMany.mock.calls[0][0].where;
      expect(illuWhere).toEqual({ artistId: 'acc-1', ...PUBLIC_CONTENT, collections: { none: {} } });
      expect(res.illustrations.map((c) => c.id)).toEqual(['i9']);
    });

    it('throws NotFoundException for an unknown slug', async () => {
      prisma.account.findUnique.mockResolvedValue(null);
      await expect(service.getCollections('nope')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('composes roleLine from specialty only when city is absent', async () => {
      const profile = { ...BASE_PROFILE, city: null };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.roleLine).toBe('encre & screentone');
    });

    it('returns null roleLine when both specialty and city are absent', async () => {
      const profile = { ...BASE_PROFILE, specialty: null, city: null };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.roleLine).toBeNull();
    });

    it('composes seeking.text when seeking is active (D3)', async () => {
      const profile = {
        ...BASE_PROFILE,
        seekingActive: true,
        seekingTargetRole: 'scénariste',
        seekingGenres: ['Seinen', 'Thriller'],
        seekingProjectLength: 'projet long',
      };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.seeking.active).toBe(true);
      expect(res.seeking.text).toBe(
        'Cherche actuellement une personne au scénario : Seinen / Thriller, projet long',
      );
    });

    it('returns null seeking.text when seeking is inactive', async () => {
      const profile = { ...BASE_PROFILE, seekingActive: false, seekingTargetRole: 'scénariste' };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.seeking.active).toBe(false);
      expect(res.seeking.text).toBeNull();
    });

    it('words the dessin banner neutrally and drops it for a legacy unlabelled value', async () => {
      const dessin = { ...BASE_PROFILE, seekingActive: true, seekingTargetRole: 'dessinateur·rice' };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: dessin });
      expect((await service.getBySlug('yuki-moreau')).seeking.text).toBe('Cherche actuellement une personne au dessin');

      const legacy = { ...BASE_PROFILE, seekingActive: true, seekingTargetRole: 'dessinateur' };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: legacy });
      expect((await service.getBySlug('yuki-moreau')).seeking.text).toBeNull();
    });

    it('returns legacy free-text tags stored before the vocabulary rule verbatim (BE3, no read-path migration)', async () => {
      const profile = { ...BASE_PROFILE, tags: ['Encre dense'] };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.tags).toEqual(['Encre dense']);
    });

    it('exposes the profile creatorRoles (MC-1 §9 — creator type shown on the profile)', async () => {
      const profile = { ...BASE_PROFILE, creatorRoles: ['scenariste', 'dessinateur'] };
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.creatorRoles).toEqual(['scenariste', 'dessinateur']);
    });

    it('defaults creatorRoles to an empty array when the profile row is absent', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: null });

      const res = await service.getBySlug('yuki-moreau');

      expect(res.creatorRoles).toEqual([]);
    });

    // ── MC-10 round 2 (B10): directional block flags ──
    it('both block flags false for an anonymous viewer (no pairFlags call)', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      const res = await service.getBySlug('yuki-moreau');
      expect(res.viewerHasBlocked).toBe(false);
      expect(res.blockedByTarget).toBe(false);
      expect(blocks.pairFlags).not.toHaveBeenCalled();
    });

    it('both block flags false when the owner views their own profile (no pairFlags call)', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      const res = await service.getBySlug('yuki-moreau', 'acc-1');
      expect(res.viewerHasBlocked).toBe(false);
      expect(res.blockedByTarget).toBe(false);
      expect(blocks.pairFlags).not.toHaveBeenCalled();
    });

    it('viewerHasBlocked when the signed-in viewer has blocked this account', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      blocks.pairFlags.mockResolvedValue({ viewerHasBlocked: true, blockedByTarget: false });
      const res = await service.getBySlug('yuki-moreau', 'viewer');
      expect(blocks.pairFlags).toHaveBeenCalledWith('viewer', 'acc-1');
      expect(res.viewerHasBlocked).toBe(true);
      expect(res.blockedByTarget).toBe(false);
    });

    it('blockedByTarget when this account has blocked the signed-in viewer', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      blocks.pairFlags.mockResolvedValue({ viewerHasBlocked: false, blockedByTarget: true });
      const res = await service.getBySlug('yuki-moreau', 'viewer');
      expect(res.blockedByTarget).toBe(true);
    });

    // ── MC-8: viewer-derived connection state ──
    it("connectionState is 'none' for an anonymous viewer (no stateBetween call)", async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      const res = await service.getBySlug('yuki-moreau');
      expect(res.connectionState).toBe('none');
      expect(connections.stateBetween).not.toHaveBeenCalled();
    });

    it("connectionState is 'none' when the owner views their own profile (no stateBetween call)", async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      const res = await service.getBySlug('yuki-moreau', 'acc-1');
      expect(res.connectionState).toBe('none');
      expect(connections.stateBetween).not.toHaveBeenCalled();
    });

    it("connectionState reflects a pending_out request from the signed-in viewer to the owner", async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: BASE_PROFILE });
      connections.stateBetween.mockResolvedValue('pending_out');
      const res = await service.getBySlug('yuki-moreau', 'viewer');
      expect(connections.stateBetween).toHaveBeenCalledWith('viewer', 'acc-1');
      expect(res.connectionState).toBe('pending_out');
    });
  });

  // ── updateMine ───────────────────────────────────────────────────────────────

  describe('updateMine', () => {
    beforeEach(() => {
      // findUnique called after upsert to compose response
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: null });
    });

    it('upserts profile when none exists (D6)', async () => {
      const upserted = { ...BASE_PROFILE, specialty: 'manga noir' };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      const res = await service.updateMine('acc-1', { specialty: 'manga noir' } as UpdateProfileDto);

      expect(prisma.profile.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { accountId: 'acc-1' } }),
      );
      expect(res.specialty).toBe('manga noir');
    });

    it('updates only provided fields (partial update)', async () => {
      const upserted = { ...BASE_PROFILE, bio: 'Updated bio' };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      const res = await service.updateMine('acc-1', { bio: 'Updated bio' } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update).toHaveProperty('bio', 'Updated bio');
      expect(call.update).not.toHaveProperty('specialty');
      expect(res.bio).toBe('Updated bio');
    });

    it('de-duplicates and strips empty tags (D6 normalization)', async () => {
      const upserted = { ...BASE_PROFILE, tags: ['Seinen', 'Thriller'] };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', {
        tags: ['Seinen', '  ', 'Thriller', 'seinen'],
      } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.tags).toEqual(['Seinen', 'Thriller']);
    });

    it('canonicalizes tags to the vocabulary fr label, case-insensitively, and drops unknown entries (BE1, BE2)', async () => {
      const upserted = { ...BASE_PROFILE, tags: ['Seinen'] };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', {
        tags: ['seinen', 'SEINEN', 'pas-un-genre'],
      } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.tags).toEqual(['Seinen']);
    });

    it('canonicalizes tags diacritics-insensitively (BE1)', async () => {
      const upserted = { ...BASE_PROFILE, tags: ['Shōnen'] };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', { tags: ['shonen'] } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.tags).toEqual(['Shōnen']);
    });

    it('persists creatorRoles verbatim (MC-1 §9 — user defines their creator type)', async () => {
      const upserted = { ...BASE_PROFILE, creatorRoles: ['scenariste', 'dessinateur'] };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', {
        creatorRoles: ['scenariste', 'dessinateur'],
      } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.creatorRoles).toEqual(['scenariste', 'dessinateur']);
    });

    // MC-1 round 2 QA regression: plan.md §5 + backend-notes.md both document "region is forced
    // null whenever the effective country ≠ FR" as a trust-boundary rule. Live probing (curl PATCH
    // /profiles/me with {country:'JP', region:'Bretagne'} in the SAME request) shows the incoherent
    // pair persists verbatim (200, region unchanged) — updateMine copies dto.country/dto.region
    // straight into `data` with no coherence check between them.
    it('forces region to null when country and region are patched together and country !== FR (MC-1 §5)', async () => {
      const upserted = { ...BASE_PROFILE, country: 'JP', region: null };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', {
        country: 'JP',
        region: 'Bretagne',
      } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.region).toBeNull();
    });

    it('forces the stored région null when only country is patched to a non-FR value (MC-1 §5)', async () => {
      // dto changes country → JP but leaves region; stored row still has région Bretagne.
      prisma.profile.findUnique.mockResolvedValue({ country: 'FR', region: 'Bretagne' });
      const upserted = { ...BASE_PROFILE, country: 'JP', region: null };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', { country: 'JP' } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.region).toBeNull();
    });

    it('forces a patched région null when the stored country is non-FR and country is not patched (MC-1 §5)', async () => {
      // dto sets région Bretagne but the stored (unchanged) country is JP → incoherent, drop the région.
      prisma.profile.findUnique.mockResolvedValue({ country: 'JP', region: null });
      const upserted = { ...BASE_PROFILE, country: 'JP', region: null };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', { region: 'Bretagne' } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.region).toBeNull();
    });

    it('keeps a patched région when the effective country is FR (MC-1 §5)', async () => {
      const upserted = { ...BASE_PROFILE, country: 'FR', region: 'Bretagne' };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', { country: 'FR', region: 'Bretagne' } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.region).toBe('Bretagne');
    });

    it('canonicalizes seeking.genres to the vocabulary, dropping unknown entries (BE1, multi-word)', async () => {
      const upserted = { ...BASE_PROFILE, seekingGenres: ['Dark Fantasy', 'Thriller'] };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      await service.updateMine('acc-1', {
        seeking: { genres: ['dark fantasy', 'thriller', 'zzz'] },
      } as UpdateProfileDto);

      const call = prisma.profile.upsert.mock.calls[0][0];
      expect(call.update.seekingGenres).toEqual(['Dark Fantasy', 'Thriller']);
    });

    it('persists seeking fields and recomposes seeking object', async () => {
      const upserted = {
        ...BASE_PROFILE,
        seekingActive: true,
        seekingTargetRole: 'scénariste',
        seekingGenres: ['Seinen'],
        seekingProjectLength: 'court',
      };
      prisma.profile.upsert.mockResolvedValue(upserted);
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: upserted });

      const res = await service.updateMine('acc-1', {
        seeking: { active: true, targetRole: 'scénariste', genres: ['Seinen'], projectLength: 'court' },
      } as UpdateProfileDto);

      expect(res.seeking.active).toBe(true);
      expect(res.seeking.targetRole).toBe('scénariste');
      expect(res.seeking.text).toBe('Cherche actuellement une personne au scénario : Seinen, court');
    });
  });

  // ── getPortfolio ─────────────────────────────────────────────────────────────

  describe('getPortfolio', () => {
    it('returns ordered portfolio items', async () => {
      const item2 = { ...PORTFOLIO_ITEM, id: 'item-2', order: 1 };
      prisma.account.findUnique.mockResolvedValue({
        ...BASE_ACCOUNT,
        profile: { ...BASE_PROFILE, portfolio: [PORTFOLIO_ITEM, item2] },
      });

      const res = await service.getPortfolio('yuki-moreau');

      expect(res).toHaveLength(2);
      expect(res[0]).toEqual({ id: 'item-1', image: PORTFOLIO_ITEM.image, caption: 'My art', order: 0 });
    });

    it('returns empty array when no profile or no items', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...BASE_ACCOUNT, profile: null });

      const res = await service.getPortfolio('yuki-moreau');

      expect(res).toEqual([]);
    });

    // ── MC-10 round 2 (B10): portfolio hidden for a blocked pair (either direction) ──
    it('returns [] for a blocked-pair viewer even when items exist', async () => {
      prisma.account.findUnique.mockResolvedValue({
        ...BASE_ACCOUNT,
        profile: { ...BASE_PROFILE, portfolio: [PORTFOLIO_ITEM] },
      });
      blocks.isBlockedPair.mockResolvedValue(true);
      const res = await service.getPortfolio('yuki-moreau', 'viewer');
      expect(blocks.isBlockedPair).toHaveBeenCalledWith('viewer', 'acc-1');
      expect(res).toEqual([]);
    });

    it('returns the full portfolio for a third-party (non-blocked) viewer', async () => {
      prisma.account.findUnique.mockResolvedValue({
        ...BASE_ACCOUNT,
        profile: { ...BASE_PROFILE, portfolio: [PORTFOLIO_ITEM] },
      });
      blocks.isBlockedPair.mockResolvedValue(false);
      const res = await service.getPortfolio('yuki-moreau', 'viewer');
      expect(res).toHaveLength(1);
    });

    it('throws NotFoundException for unknown slug', async () => {
      prisma.account.findUnique.mockResolvedValue(null);

      await expect(service.getPortfolio('no-such')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

// ─── UpdateProfileDto validation tests (B6) ───────────────────────────────────

describe('UpdateProfileDto validation', () => {
  it('rejects invalid seeking.targetRole', async () => {
    const dto = plainToInstance(UpdateProfileDto, { seeking: { targetRole: 'invalid-role' } }) as UpdateProfileDto;
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    const seekingErrors = errors.find((e) => e.property === 'seeking');
    expect(seekingErrors?.children?.length).toBeGreaterThan(0);
  });

  it('accepts null seeking.targetRole', async () => {
    const dto = plainToInstance(UpdateProfileDto, { seeking: { targetRole: null } }) as UpdateProfileDto;
    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('accepts a well-formed body with all fields', async () => {
    const dto = plainToInstance(UpdateProfileDto, {
      tags: ['Seinen', 'Thriller'],
      bio: 'Ma bio',
      city: 'Paris',
      specialty: 'encre',
      seeking: {
        active: true,
        targetRole: 'scénariste',
        genres: ['Seinen'],
        projectLength: 'long',
      },
    }) as UpdateProfileDto;
    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('accepts empty body (all fields optional)', async () => {
    const dto = plainToInstance(UpdateProfileDto, {}) as UpdateProfileDto;
    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });
});
