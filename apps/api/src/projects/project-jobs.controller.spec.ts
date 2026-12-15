import { ParseUUIDPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateProjectExportDto, ImportProjectDto } from './project-jobs.controller';

describe('project jobs: ids are uuids at the boundary', () => {
  it('an export chapter must be a uuid', async () => {
    expect(await validate(plainToInstance(CreateProjectExportDto, { format: 'chapter-pdf', chapterId: 'ch-1' }))).toHaveLength(1);
    expect(await validate(plainToInstance(CreateProjectExportDto, { format: 'chapter-pdf', chapterId: '01a277b1-6e2b-7512-8933-6a0ddcc0903d' }))).toHaveLength(0);
  });

  it('an import names uploaded media by uuid', async () => {
    const errors = await validate(plainToInstance(ImportProjectDto, { title: 'x', files: [{ mediaId: 'nope', filename: 'P1.png' }], idempotencyKey: 'again' }));
    expect(errors.map((e) => e.property).sort()).toEqual(['files', 'idempotencyKey']); // the key is a uuid too
  });

  it('GET /project-jobs/:id goes through ParseUUIDPipe (uuidv7 accepted, anything else 400)', async () => {
    const pipe = new ParseUUIDPipe();
    await expect(pipe.transform('01a277b1-6e2b-7512-8933-6a0ddcc0903d', { type: 'param' })).resolves.toBeDefined();
    await expect(pipe.transform('../../etc', { type: 'param' })).rejects.toThrow();
    const params = Reflect.getMetadata('__routeArguments__', (await import('./project-jobs.controller')).ProjectJobsController, 'get') as Record<string, { pipes: unknown[] }>;
    expect(Object.values(params).some((p) => p.pipes.some((x) => x instanceof ParseUUIDPipe))).toBe(true);
  });
});
