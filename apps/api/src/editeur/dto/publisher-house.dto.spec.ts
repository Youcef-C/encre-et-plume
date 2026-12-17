import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { HouseNameChangeDto, HouseNameDecisionDto, UpdatePublisherHouseDto } from './publisher-house.dto';

const errs = async (cls: new () => object, o: object) => (await validate(plainToInstance(cls, o), { whitelist: true })).map((e) => e.property);
const ID = '0190aaaa-0000-7000-8000-000000000001';

describe('UpdatePublisherHouseDto (Task 35)', () => {
  it('every field is optional, and null clears', async () => {
    expect(await errs(UpdatePublisherHouseDto, {})).toEqual([]);
    expect(await errs(UpdatePublisherHouseDto, { website: null, description: null, logoMediaId: null })).toEqual([]);
  });

  it('the site is an https URL of at most 300 characters', async () => {
    expect(await errs(UpdatePublisherHouseDto, { website: 'https://kodama.fr' })).toEqual([]);
    for (const website of ['http://kodama.fr', 'kodama.fr', 'javascript:alert(1)', `https://${'k'.repeat(300)}.fr`]) {
      expect(await errs(UpdatePublisherHouseDto, { website })).toContain('website');
    }
  });

  it('the presentation holds 600 characters; the logo is a media id', async () => {
    expect(await errs(UpdatePublisherHouseDto, { description: 'x'.repeat(600) })).toEqual([]);
    expect(await errs(UpdatePublisherHouseDto, { description: 'x'.repeat(601) })).toContain('description');
    expect(await errs(UpdatePublisherHouseDto, { logoMediaId: ID })).toEqual([]);
    expect(await errs(UpdatePublisherHouseDto, { logoMediaId: 'nope' })).toContain('logoMediaId');
  });
});

describe('HouseNameChangeDto (Task 35)', () => {
  it('a name, not blank, of at most 120 characters', async () => {
    expect(await errs(HouseNameChangeDto, { name: 'Kodama Manga' })).toEqual([]);
    expect(await errs(HouseNameChangeDto, { name: '  ' })).toContain('name');
    expect(await errs(HouseNameChangeDto, { name: 'x'.repeat(121) })).toContain('name');
    expect(await errs(HouseNameChangeDto, {})).toContain('name');
  });
});

describe('HouseNameDecisionDto (Task 35)', () => {
  it('approve or refuse the name the admin saw, with an optional reason of at most 500 characters', async () => {
    expect(await errs(HouseNameDecisionDto, { decision: 'approve', name: 'Kodama Manga' })).toEqual([]);
    expect(await errs(HouseNameDecisionDto, { decision: 'refuse', name: 'Kodama Manga', reason: 'Nom déjà pris' })).toEqual([]);
    expect(await errs(HouseNameDecisionDto, { decision: 'verify', name: 'K' })).toContain('decision');
    expect(await errs(HouseNameDecisionDto, { decision: 'approve' })).toContain('name');
    expect(await errs(HouseNameDecisionDto, { decision: 'refuse', name: 'K', reason: 'x'.repeat(501) })).toContain('reason');
  });
});
