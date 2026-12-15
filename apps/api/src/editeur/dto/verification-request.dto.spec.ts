import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { VerificationRequestDto } from './verification-request.dto';

const errs = async (o: object) => (await validate(plainToInstance(VerificationRequestDto, o))).map((e) => e.property);

describe('VerificationRequestDto', () => {
  it('rejects empty and whitespace-only house names', async () => {
    expect(await errs({ houseName: '' })).toContain('houseName');
    expect(await errs({ houseName: '   \n\t ' })).toContain('houseName');
  });
  it('accepts a name, with optional site and message', async () => {
    expect(await errs({ houseName: ' Maison K ', website: 'https://k.fr', message: '  ' })).toEqual([]);
  });
  it('rejects a whitespace-only or non-http website', async () => {
    expect(await errs({ houseName: 'K', website: '  ' })).toContain('website');
    expect(await errs({ houseName: 'K', website: 'javascript:alert(1)' })).toContain('website');
  });
});
