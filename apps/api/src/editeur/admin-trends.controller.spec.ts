import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { CSV_EXPORT_MAX_ROWS, trendPeriod } from '@encre-et-plume/shared';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { AdminTrendsController } from './admin-trends.controller';

function setup() {
  const trends = {
    daily: jest.fn().mockResolvedValue([
      { day: '2026-12-15', reads: 1200, previous: 3 },
      { day: '2026-12-16', reads: 0, previous: 40 },
    ]),
    lists: jest.fn().mockResolvedValue({
      risingGenres: [{ genre: 'Seinen', momentum: 24, reads: 1200, isNew: false }, { genre: 'Josei', momentum: 90, reads: 40, isNew: true }],
      acceleratingTitles: [{ workId: 'w1', slug: 'x', title: '=HYPERLINK("http://evil")', genre: 'Seinen', acceleration: 58, reads: 340, isNew: false }],
    }),
    newTalents: jest.fn().mockResolvedValue([{ creatorId: 'c1', slug: 'nadia', name: 'Nadia Benali', avatar: null, role: 'dessinateur', city: null, followersGained: 3 }]),
    topRated: jest.fn().mockResolvedValue([{ workId: 'w9', slug: 'brume', title: 'Brume', genre: 'Josei', average: 4.125, reviews: 4 }]),
    regions: jest.fn().mockResolvedValue([{ region: 'Bretagne', creators: 12 }]),
  };
  const actionLog = { recordOrFail: jest.fn() };
  const redis = { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() };
  const out: string[] = [];
  const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
  const c = new AdminTrendsController(trends as never, redis as never, actionLog as never);
  const req = { accountId: 'admin-1', headers: {} } as never;
  const run = (q: Record<string, unknown>) => c.export(req, res as never, q);
  return { trends, actionLog, redis, out, res, run };
}

describe('AdminTrendsController (Task 36)', () => {
  it('is admin-only, like GET /admin/stats', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminTrendsController)).toEqual(['admin']);
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminTrendsController)).toEqual([SessionGuard, RolesGuard]);
  });

  it('Task 36 fix 2: GET /admin/stats/trends and every export count in the admin scope, never one from the query', async () => {
    const trends = { trends: jest.fn().mockResolvedValue({}) };
    const c = new AdminTrendsController(trends as never, {} as never, {} as never);
    await c.trendsDashboard({ accountId: 'admin-1' } as never, { window: '7', genre: 'seinen' });
    expect(trends.trends).toHaveBeenCalledWith(expect.objectContaining({ scope: 'admin', genres: ['Seinen'] }), 'admin-1');
    expect(() => c.trendsDashboard({ accountId: 'admin-1' } as never, { scope: 'publisher' })).toThrow('Paramètre inconnu : scope.');
    const t = setup();
    await t.run({ list: 'daily' });
    expect(t.trends.daily).toHaveBeenCalledWith(expect.objectContaining({ scope: 'admin' }));
    await expect(setup().run({ list: 'daily', scope: 'publisher' })).rejects.toThrow('Paramètre inconnu : scope.');
  });

  it('daily series: one line per day of the period with the previous period beside it, logged before the first byte', async () => {
    const t = setup();
    await t.run({ list: 'daily', from: '2026-12-15', to: '2026-12-16', genre: 'seinen', format: 'manga' });
    expect(t.trends.daily).toHaveBeenCalledWith(expect.objectContaining({ period: trendPeriod({ from: '2026-12-15', to: '2026-12-16' }), genres: ['Seinen'], format: 'manga' }));
    expect(t.out).toEqual(['﻿Jour;Lectures;Lectures sur la période précédente\r\n', '15/12/2026;1200;3\r\n', '16/12/2026;0;40\r\n']);
    expect(t.actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'admin-1',
      action: 'admin_export',
      metadata: { list: 'trends_daily', filters: { from: '2026-12-15', to: '2026-12-16', genre: ['seinen'], format: 'manga' }, rows: 2 },
    }));
    expect(t.res.setHeader).toHaveBeenCalledWith('Content-Disposition', expect.stringMatching(/filename="tendances-lectures-par-jour-\d{4}-\d\d-\d\d\.csv"/));
  });

  it('each ranked list: the whole ranking (not the screen rows), French headers, the formula guard on text cells', async () => {
    const t = setup();
    await t.run({ list: 'titles', window: '7' });
    expect(t.trends.lists).toHaveBeenCalledWith(expect.objectContaining({ limit: CSV_EXPORT_MAX_ROWS + 1 }));
    expect(t.out).toEqual(['﻿Titre;Genre;Lectures;Accélération (%);Nouveau\r\n', `"'=HYPERLINK(""http://evil"")";Seinen;340;58;Non\r\n`]);

    const g = setup();
    await g.run({ list: 'genres' });
    expect(g.out.slice(1)).toEqual(['Seinen;1200;24;Non\r\n', 'Josei;40;;Oui\r\n']); // a new genre has no percentage

    const k = setup();
    await k.run({ list: 'talents' });
    expect(k.trends.newTalents).toHaveBeenCalledWith(expect.anything(), 'admin-1');
    expect(k.out).toEqual(['﻿Artiste;Profil;Rôle;Ville;Nouveaux abonnements\r\n', 'Nadia Benali;/nadia;Dessin;;3\r\n']);

    const r = setup();
    await r.run({ list: 'rated' });
    expect(r.out).toEqual(['﻿Œuvre;Genre;Note moyenne;Avis\r\n', 'Brume;Josei;4,1;4\r\n']);

    const p = setup();
    await p.run({ list: 'regions' });
    expect(p.out).toEqual(['﻿Région;Artistes\r\n', 'Bretagne;12\r\n']);
    expect(p.actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ metadata: { list: 'trends_regions', filters: { from: expect.any(String), to: expect.any(String) }, rows: 1 } }));
  });

  it('a rate-limited export reads nothing (the limit is checked before the ranking query)', async () => {
    const t = setup();
    t.redis.incrOrThrow.mockResolvedValue(11);
    await expect(t.run({ list: 'titles' })).rejects.toMatchObject({ status: 429 });
    expect(t.trends.lists).not.toHaveBeenCalled();
    expect(t.actionLog.recordOrFail).not.toHaveBeenCalled();
  });

  it('400 for a missing or unknown list and for a bad query, before anything is read or logged', async () => {
    const t = setup();
    await expect(t.run({})).rejects.toThrow(new BadRequestException('Liste inconnue.'));
    await expect(t.run({ list: 'users' })).rejects.toThrow('Liste inconnue.');
    await expect(t.run({ list: 'daily', format: 'roman' })).rejects.toThrow('Format inconnu.');
    expect(t.trends.daily).not.toHaveBeenCalled();
    expect(t.actionLog.recordOrFail).not.toHaveBeenCalled();
  });
});
