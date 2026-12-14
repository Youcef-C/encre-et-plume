import { PUBLIC_CONTENT } from '../moderation/visibility';
import { findCommentTarget } from './comment-target';

/** AD-4: a revoked work or illustration is no comment, review, heart or report target (the shared visibility rule). */
describe('findCommentTarget visibility', () => {
  const prisma = {
    work: { findFirst: jest.fn().mockResolvedValue(null) },
    chapter: { findFirst: jest.fn().mockResolvedValue(null) },
    illustration: { findFirst: jest.fn().mockResolvedValue(null) },
  };

  it('works, chapters (through their work) and illustrations go through PUBLIC_CONTENT', async () => {
    expect(await findCommentTarget(prisma as never, 'work', 'w1')).toBeNull();
    expect(prisma.work.findFirst.mock.calls[0][0].where).toEqual({ id: 'w1', ...PUBLIC_CONTENT });
    await findCommentTarget(prisma as never, 'chapter', 'c1');
    expect(prisma.chapter.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'c1', work: PUBLIC_CONTENT });
    await findCommentTarget(prisma as never, 'illustration', 'i1');
    expect(prisma.illustration.findFirst.mock.calls[0][0].where).toEqual({ id: 'i1', ...PUBLIC_CONTENT });
  });
});
