import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ReadingDirectionDto, ReadingProgressDto } from './reading-progress.dto';

describe('ReadingProgressDto', () => {
  it('accepts a valid payload', async () => {
    const dto = plainToInstance(ReadingProgressDto, { workSlug: 'lames-de-brume', chapterNumber: 1, page: 12 });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('rejects page < 1', async () => {
    const dto = plainToInstance(ReadingProgressDto, { workSlug: 'lames-de-brume', chapterNumber: 1, page: 0 });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'page')).toBe(true);
  });

  it('rejects a non-integer chapterNumber', async () => {
    const dto = plainToInstance(ReadingProgressDto, { workSlug: 'lames-de-brume', chapterNumber: 1.5, page: 1 });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'chapterNumber')).toBe(true);
  });

  it('rejects an empty workSlug', async () => {
    const dto = plainToInstance(ReadingProgressDto, { workSlug: '', chapterNumber: 1, page: 1 });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'workSlug')).toBe(true);
  });
});

describe('ReadingDirectionDto (DR-4)', () => {
  it('accepts ltr and rtl only', async () => {
    expect(await validate(plainToInstance(ReadingDirectionDto, { direction: 'rtl' }))).toHaveLength(0);
    expect(await validate(plainToInstance(ReadingDirectionDto, { direction: 'ttb' }))).not.toHaveLength(0);
  });
});
