import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AddEditorAccountDto } from './editor-account-admin.dto';

const errs = async (o: object) => (await validate(plainToInstance(AddEditorAccountDto, o))).map((e) => e.property);
const ID = '0190aaaa-0000-7000-8000-000000000001';

describe('AddEditorAccountDto (Task 26)', () => {
  it('needs an account id and a house name of at most 120 characters', async () => {
    expect(await errs({ houseName: 'Maison K' })).toContain('accountId');
    expect(await errs({ accountId: 'nope', houseName: 'Maison K' })).toContain('accountId');
    expect(await errs({ accountId: ID, houseName: '  ' })).toContain('houseName');
    expect(await errs({ accountId: ID, houseName: 'x'.repeat(121) })).toContain('houseName');
  });
  it('accepts the optional site (http/https only) and note (500 max)', async () => {
    expect(await errs({ accountId: ID, houseName: 'Maison K', website: 'https://k.fr', note: 'Rencontrée au salon' })).toEqual([]);
    expect(await errs({ accountId: ID, houseName: 'K', website: 'javascript:alert(1)' })).toContain('website');
    expect(await errs({ accountId: ID, houseName: 'K', note: 'x'.repeat(501) })).toContain('note');
  });
});
