import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { trendPeriod } from '@encre-et-plume/shared';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { AdminStatsController } from './admin-stats.controller';

describe('AdminStatsController', () => {
  it('stays admin only (AD-7)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminStatsController)).toEqual(['admin']);
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminStatsController)).toEqual([SessionGuard, RolesGuard]);
  });

  it('Task 36: takes the Tendances query (period, filters; 30 days by default), 400 in French otherwise', () => {
    const service = { stats: jest.fn().mockResolvedValue({}) };
    const c = new AdminStatsController(service as never);
    void c.stats({});
    void c.stats({ window: '90' });
    void c.stats({ from: '2026-01-01', to: '2026-01-10', genre: 'seinen', format: 'manga' });
    const qs = service.stats.mock.calls.map(([q]) => q);
    expect(qs.map((q) => q.period)).toEqual([trendPeriod({}), trendPeriod({ window: '90' }), trendPeriod({ from: '2026-01-01', to: '2026-01-10' })]);
    expect(qs[2]).toMatchObject({ genres: ['Seinen'], format: 'manga' });
    expect(qs.every((q) => q.scope === 'admin')).toBe(true); // Task 36 fix 2: the server's call
    expect(() => c.stats({ scope: 'publisher' })).toThrow('Paramètre inconnu : scope.');
    expect(() => c.stats({ window: '14' })).toThrow(new BadRequestException('Période inconnue.'));
    expect(() => c.stats({ sort: 'x' })).toThrow('Paramètre inconnu : sort.');
    expect(() => c.stats({ from: ['2026-01-01'], to: '2026-01-10' })).toThrow('Paramètre invalide : from.');
    expect(service.stats).toHaveBeenCalledTimes(3);
  });
});
