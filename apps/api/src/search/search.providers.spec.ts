import { PrismaService } from '../prisma/prisma.service';
import { CreatorsSearchProvider } from './search.providers';
import { IllustrationsSearchProvider, WorksSearchProvider } from './search.providers';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const CTX = { accountId: 'acc-viewer', limit: 8 };

// ─── WorksSearchProvider (DR-3 corpus — the group F-7 declared and never built) ────────────────

describe('WorksSearchProvider', () => {
  function make(rows: unknown[] = []) {
    const prisma = { work: { findMany: jest.fn().mockResolvedValue(rows) } };
    return { provider: new WorksSearchProvider(prisma as unknown as PrismaService), findMany: prisma.work.findMany };
  }

  it('declares the "works" group', () => {
    expect(make().provider.type).toBe('works');
  });

  it('matches on the title OR the author name — the capability the dropped meta column used to carry', async () => {
    const { provider, findMany } = make();

    await provider.search('brume', CTX);

    const arg = findMany.mock.calls[0][0];
    expect(arg.where).toMatchObject(PUBLIC_CONTENT);
    expect(arg.where.OR).toEqual([
      { title: { contains: 'brume', mode: 'insensitive' } },
      { creators: { some: { account: { displayName: { contains: 'brume', mode: 'insensitive' } } } } },
    ]);
    expect(arg.take).toBe(8);
  });

  it('maps a work row to a SearchResultItem routed at /oeuvre/:slug', async () => {
    const { provider } = make([
      { id: 'w1', slug: 'lames-de-brume', title: 'Lames de Brume', coverImage: 'https://cdn/lames.jpg' },
    ]);

    expect(await provider.search('brume', CTX)).toEqual([
      { id: 'w1', type: 'works', title: 'Lames de Brume', thumbnail: 'https://cdn/lames.jpg', route: '/oeuvre/lames-de-brume' },
    ]);
  });

  it('never leaks an unpublished work', async () => {
    const { provider, findMany } = make();
    await provider.search('brume', CTX);
    expect(findMany.mock.calls[0][0].where).toMatchObject(PUBLIC_CONTENT);
  });
});

// ─── IllustrationsSearchProvider (DR-5 corpus) ─────────────────────────────────────────────────

describe('IllustrationsSearchProvider', () => {
  function make(rows: unknown[] = []) {
    const prisma = { illustration: { findMany: jest.fn().mockResolvedValue(rows) } };
    return {
      provider: new IllustrationsSearchProvider(prisma as unknown as PrismaService),
      findMany: prisma.illustration.findMany,
    };
  }

  it('declares the "illustrations" group', () => {
    expect(make().provider.type).toBe('illustrations');
  });

  it('matches on the title OR the artist name, published only', async () => {
    const { provider, findMany } = make();

    await provider.search('néons', CTX);

    const arg = findMany.mock.calls[0][0];
    expect(arg.where).toMatchObject(PUBLIC_CONTENT);
    expect(arg.where.OR).toEqual([
      { title: { contains: 'néons', mode: 'insensitive' } },
      { artistName: { contains: 'néons', mode: 'insensitive' } },
    ]);
    expect(arg.take).toBe(8);
  });

  it('maps an illustration row to a SearchResultItem routed at /illustration/:id', async () => {
    const { provider } = make([{ id: 'i1', title: 'Pluie de Néons', image: 'https://cdn/i1.jpg' }]);

    expect(await provider.search('néons', CTX)).toEqual([
      { id: 'i1', type: 'illustrations', title: 'Pluie de Néons', thumbnail: 'https://cdn/i1.jpg', route: '/illustration/i1' },
    ]);
  });
});

// F-1 — the handle (`profileSlug`) is the public "@" chosen at signup: unique, never editable, and the
// only reliable way to find a specific person when several share a display name (user, 2026-08-02).
describe('CreatorsSearchProvider — recherche par « @ »', () => {
  function setup() {
    const prisma = { account: { findMany: jest.fn().mockResolvedValue([]) } };
    return { provider: new CreatorsSearchProvider(prisma as unknown as PrismaService), findMany: prisma.account.findMany };
  }
  const orOf = (findMany: jest.Mock) => findMany.mock.calls[0][0].where.OR;

  it('matches the handle as well as the display name', async () => {
    const { provider, findMany } = setup();
    await provider.search('yuki', { accountId: 'me', limit: 10 });
    expect(orOf(findMany)).toContainEqual({ profileSlug: { contains: 'yuki', mode: 'insensitive' } });
  });

  it('strips a leading "@" — searching "@yuki" and "yuki" find the same person', async () => {
    const { provider, findMany } = setup();
    await provider.search('@yuki', { accountId: 'me', limit: 10 });
    expect(orOf(findMany)).toContainEqual({ profileSlug: { contains: 'yuki', mode: 'insensitive' } });
  });

  it('keeps the raw query for the other fields, so "@" never leaks into a name match', async () => {
    const { provider, findMany } = setup();
    await provider.search('@yuki', { accountId: 'me', limit: 10 });
    expect(orOf(findMany)).toContainEqual({ displayName: { contains: '@yuki', mode: 'insensitive' } });
  });
});
