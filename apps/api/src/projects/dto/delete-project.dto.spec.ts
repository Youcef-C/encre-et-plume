import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { DeleteProjectDto } from './delete-project.dto';

/** CS-16: the DELETE body through the app's own global pipe (main.ts: whitelist, no transform). */
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false });
const run = (body: unknown) => pipe.transform(body, { type: 'body', metatype: DeleteProjectDto });

describe('DeleteProjectDto (CS-16)', () => {
  it('lets a bodiless DELETE through (the service answers the French 400, after the 404/403)', async () => {
    await expect(run(undefined)).resolves.toBeUndefined();
    await expect(run({})).resolves.toEqual({});
  });

  it('keeps the title and the acknowledgement', async () => {
    await expect(run({ title: 'Brume', acknowledge: true })).resolves.toEqual({ title: 'Brume', acknowledge: true });
  });

  it.each([
    [{ title: 42 }, 'Le titre saisi est invalide.'],
    [{ title: 'Brume', acknowledge: 'oui' }, 'La confirmation du lectorat est invalide.'],
  ])('a wrongly typed field is a 400 in French (%o)', async (body, message) => {
    const err = await run(body).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({ message: [message] });
  });
});
