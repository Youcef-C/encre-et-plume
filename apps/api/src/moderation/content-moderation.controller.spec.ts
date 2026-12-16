import { GUARDS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ContentModerationController } from './content-moderation.controller';
import { BulkContentDto, ContentParamsDto, ContentStatusDto } from './dto/content-moderation.dto';

const errors = (cls: new () => object, plain: object) => validateSync(plainToInstance(cls, plain) as object).map((e) => e.property);

describe('ContentModerationController (AD-4)', () => {
  it('is open to maintainer and admin only, enforced by RolesGuard', () => {
    expect(Reflect.getMetadata(ROLES_KEY, ContentModerationController)).toEqual(['admin', 'maintainer']);
    expect(Reflect.getMetadata(GUARDS_METADATA, ContentModerationController)).toContain(RolesGuard);
  });

  it('validates the type, the action and the filter enums', () => {
    expect(errors(ContentParamsDto, { type: 'comment', id: '01937b2e-8c1a-7d3e-9f00-123456789abc' })).toEqual(['type']);
    expect(errors(ContentParamsDto, { type: 'illustration', id: 'nope' })).toEqual(['id']);
    expect(errors(ContentStatusDto, { action: 'delete' })).toEqual(['action']);
    expect(errors(ContentStatusDto, { action: 'revoke', motif: 'x'.repeat(1001) })).toEqual(['motif']);
    expect(errors(ContentStatusDto, { action: 'restore' })).toEqual([]);
    const id = '01937b2e-8c1a-7d3e-9f00-123456789abc';
    expect(errors(BulkContentDto, { status: 'gone', reason: 'x', ids: [{ type: 'work', id }] })).toEqual(['status']);
    expect(errors(BulkContentDto, { status: 'hidden', reason: 'x', ids: [] })).toEqual(['ids']);
    expect(errors(BulkContentDto, { status: 'hidden', reason: 'x', ids: [{ type: 'work', id }] })).toEqual([]);
  });

  it('passes the caller as the actor', async () => {
    const service = { setStatus: jest.fn().mockResolvedValue({}), list: jest.fn().mockResolvedValue({}), bulk: jest.fn().mockResolvedValue({ done: 1, failed: [] }) };
    const ctrl = new ContentModerationController(service as never, {} as never, {} as never);
    await ctrl.setStatus({ accountId: 'staff' } as never, { type: 'work', id: 'w1' }, { action: 'revoke', motif: 'Plagiat' });
    expect(service.setStatus).toHaveBeenCalledWith('staff', 'work', 'w1', { action: 'revoke', motif: 'Plagiat' });
    await ctrl.list({ type: 'illustration', visibility: 'masque', page: '2' });
    expect(service.list).toHaveBeenCalledWith(expect.objectContaining({ page: 2, filters: { type: ['illustration'], visibility: ['masque'] } }));
    expect(() => ctrl.list({ foo: 'x' })).toThrow('Paramètre inconnu : foo');
    await ctrl.bulk({ accountId: 'staff' } as never, { status: 'hidden', reason: 'Spam', ids: [{ type: 'work', id: 'w1' }] });
    expect(service.bulk).toHaveBeenCalledWith('staff', 'hidden', 'Spam', [{ type: 'work', id: 'w1' }]);
  });
});
