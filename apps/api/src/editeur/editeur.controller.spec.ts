import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { EditeurController } from './editeur.controller';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';

describe('EditeurController guard stack', () => {
  const r = new Reflector();
  const proto = EditeurController.prototype;

  it('defaults to verified editors for any route', () => {
    expect(r.get(ROLES_KEY, EditeurController)).toEqual(['editor']);
  });

  it('opts out only the two verification routes, explicitly', () => {
    expect(r.getAllAndOverride(ROLES_KEY, [proto.access, EditeurController])).toEqual([]);
    expect(r.getAllAndOverride(ROLES_KEY, [proto.request, EditeurController])).toEqual([]);
  });

  it('the talent radar keeps the verified-editor default (no opt-out)', () => {
    expect(r.getAllAndOverride(ROLES_KEY, [proto.talentRadar, EditeurController])).toEqual(['editor']);
  });

  it('the shortlist routes keep the verified-editor default (no opt-out)', () => {
    for (const h of [proto.shortlist, proto.addShortlist, proto.removeShortlist]) {
      expect(r.getAllAndOverride(ROLES_KEY, [h, EditeurController])).toEqual(['editor']);
    }
  });
});
