import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SetEditorialLineDto } from './editorial-line.dto';

const messages = async (o: object) => (await validate(plainToInstance(SetEditorialLineDto, o))).flatMap((e) => Object.values(e.constraints ?? {}));

describe('SetEditorialLineDto (Task 33)', () => {
  it('accepts up to 20 values, and an empty line', async () => {
    expect(await messages({ tags: Array.from({ length: 20 }, () => 'Seinen') })).toEqual([]);
    expect(await messages({ tags: [] })).toEqual([]);
  });
  it('refuses more than 20 values, in French', async () => {
    expect(await messages({ tags: Array.from({ length: 21 }, () => 'Seinen') })).toEqual(['20 genres ou étiquettes au maximum.']);
  });
  it('refuses a missing list or non-string values, in French', async () => {
    expect(await messages({})).toContain('La ligne éditoriale est une liste de genres et étiquettes.');
    expect(await messages({ tags: ['Seinen', 3] })).toEqual(['La ligne éditoriale est une liste de genres et étiquettes.']);
  });
});
