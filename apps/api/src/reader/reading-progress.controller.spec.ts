import { Test, TestingModule } from '@nestjs/testing';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ReadingProgressController } from './reading-progress.controller';
import { ReadingProgressService } from './reading-progress.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { ReadingProgressDto } from './dto/reading-progress.dto';

describe('ReadingProgressController', () => {
  let controller: ReadingProgressController;
  let service: { save: jest.Mock; markRead: jest.Mock; getDirection: jest.Mock; setDirection: jest.Mock };

  beforeEach(async () => {
    service = {
      save: jest.fn().mockResolvedValue(undefined),
      markRead: jest.fn().mockResolvedValue(undefined),
      getDirection: jest.fn().mockResolvedValue({ direction: 'rtl' }),
      setDirection: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ReadingProgressController],
      providers: [
        { provide: ReadingProgressService, useValue: service },
        { provide: SessionGuard, useValue: { canActivate: () => true } },
      ],
    })
      .overrideGuard(SessionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<ReadingProgressController>(ReadingProgressController);
  });

  it('is guarded by SessionGuard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ReadingProgressController) as unknown[] | undefined;
    expect(guards).toEqual([SessionGuard]);
  });

  it('PUT /me/reading-progress delegates to save with req.accountId + body', async () => {
    const dto: ReadingProgressDto = { workSlug: 'lames-de-brume', chapterNumber: 1, page: 12 };
    await controller.save({ accountId: 'acc-1' } as never, dto);
    expect(service.save).toHaveBeenCalledWith('acc-1', dto);
  });

  it('PUT /me/reading-progress/:workSlug/read marks the work read for req.accountId (DR-3)', async () => {
    await controller.markRead({ accountId: 'acc-1' } as never, 'lames-de-brume');
    expect(service.markRead).toHaveBeenCalledWith('acc-1', 'lames-de-brume');
  });

  it('GET/PUT /me/reading-progress/:workSlug/direction read and store the session reader’s choice (DR-4)', async () => {
    await expect(controller.getDirection({ accountId: 'acc-1' } as never, 'lames-de-brume')).resolves.toEqual({ direction: 'rtl' });
    await controller.setDirection({ accountId: 'acc-1' } as never, 'lames-de-brume', { direction: 'ltr' });
    expect(service.setDirection).toHaveBeenCalledWith('acc-1', 'lames-de-brume', 'ltr');
  });
});
