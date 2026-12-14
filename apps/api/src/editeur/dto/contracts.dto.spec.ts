import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { CreateContractDto, UpdateContractStatusDto } from './contracts.dto';

// The app's global pipe (main.ts): whitelist, no transform. Nested terms must still be validated.
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false });
const create = (body: unknown) => pipe.transform(body, { type: 'body', metatype: CreateContractDto });
const terms = (over = {}) => ({ scope: 'Les Marées', contractType: 'edition', amountCents: 300000, royaltyPct: 8.5, message: null, ...over });
const TALENT = '0193b3c4-0000-7000-8000-000000000001';

describe('CreateContractDto (PE-4)', () => {
  it('accepts a complete offer, with the optional terms null or absent', async () => {
    await expect(create({ talentId: TALENT, terms: terms() })).resolves.toBeDefined();
    await expect(create({ talentId: TALENT, terms: { scope: 'X', contractType: 'commande', amountCents: 50000 } })).resolves.toBeDefined();
  });

  it('validates the nested terms against the allowed values', async () => {
    for (const bad of [
      terms({ contractType: 'cdi' }),
      terms({ scope: '   ' }),
      terms({ scope: 'x'.repeat(201) }),
      terms({ royaltyPct: 8.555 }),
      terms({ royaltyPct: 101 }),
      terms({ amountCents: -1 }),
      terms({ amountCents: 12.5 }),
      terms({ message: 'x'.repeat(2001) }),
    ]) {
      await expect(create({ talentId: TALENT, terms: bad })).rejects.toThrow();
    }
  });

  it('requires a talent id and the terms object', async () => {
    await expect(create({ talentId: 'nope', terms: terms() })).rejects.toThrow();
    await expect(create({ talentId: TALENT })).rejects.toThrow();
  });

  it('the status body only takes a known status', async () => {
    const status = (body: unknown) => pipe.transform(body, { type: 'body', metatype: UpdateContractStatusDto });
    await expect(status({ status: 'signed' })).resolves.toBeDefined();
    await expect(status({ status: 'withdrawn' })).rejects.toThrow();
  });
});
