import { NewsController } from './news.controller';
import type { NewsService } from './news.service';

describe('NewsController', () => {
  it('truncates a fractional limit to an integer before it reaches Prisma', async () => {
    const service = { list: jest.fn().mockResolvedValue({ items: [], nextCursor: null }) };
    await new NewsController(service as unknown as NewsService).list(undefined, undefined, '2.5');
    expect(service.list).toHaveBeenCalledWith({ category: undefined, cursor: undefined, limit: 2 });
  });
});
