// Studio 2C — the 12 statuses of the Relais legend are DERIVED (studio.md D4) from stage + linked files +
// open corrections + holder. One pure function, so every Studio screen reads the same value.
import { describe, it, expect } from 'vitest';
import type { PageLinkedFileRef, WorkspacePage } from '@encre-et-plume/shared';
import { relayStatus, RELAY_STATUSES } from '../components/studio/relayStatus';

const file = (type: PageLinkedFileRef['type']): PageLinkedFileRef => ({ assetId: type, type, filename: `${type}.png`, version: 1 });
const HOLDER = [{ accountId: 'x', displayName: 'X', avatar: null }];
const p = (o: Partial<WorkspacePage>) =>
  ({ stage: 'scenario', linkedFiles: [], openCorrectionCount: 0, assignees: HOLDER, ...o }) as WorkspacePage;

const key = (o: Partial<WorkspacePage>, roles: string[] = []) => relayStatus(p(o), roles).key;

describe('relayStatus (2C legend, derived)', () => {
  it('legend lists the twelve values in the redesign order', () => {
    expect(RELAY_STATUSES.map((s) => s.label)).toEqual([
      'Scénario à écrire',
      'Scénario à figer',
      'Nemu à commencer',
      'Nemu en cours',
      'Nemu en relecture',
      'Corrections à traiter',
      'Propre à faire',
      'Encrage à commencer',
      'Encrage en cours',
      'Prête à valider',
      'Validée',
      'Sans main',
    ]);
  });

  it('Scénario: empty text → à écrire; a linked scenario → à figer', () => {
    expect(key({ stage: 'scenario' })).toBe('scenario_a_ecrire');
    expect(key({ stage: 'scenario', linkedFiles: [file('ref')] })).toBe('scenario_a_ecrire');
    expect(key({ stage: 'scenario', linkedFiles: [file('scenario')] })).toBe('scenario_a_figer');
  });

  it('Nemu: no drawing → à commencer; a drawing → en cours, or en relecture when a scénariste holds it', () => {
    expect(key({ stage: 'nemu', linkedFiles: [file('scenario')] }, ['dessinateur'])).toBe('nemu_a_commencer');
    expect(key({ stage: 'nemu', linkedFiles: [file('dessin')] }, ['dessinateur'])).toBe('nemu_en_cours');
    expect(key({ stage: 'nemu', linkedFiles: [file('page')] })).toBe('nemu_en_cours'); // role unknown → working state
    expect(key({ stage: 'nemu', linkedFiles: [file('dessin')] }, ['scenariste'])).toBe('nemu_en_relecture');
  });

  it('Corrections carries the open count beside its label (red tone)', () => {
    const s = relayStatus(p({ stage: 'corrections', openCorrectionCount: 3 }));
    expect(s).toMatchObject({ key: 'corrections', label: 'Corrections à traiter', count: 3, alert: true });
    expect(relayStatus(p({ stage: 'corrections' }))).toMatchObject({ label: 'Corrections à traiter', count: undefined });
  });

  it('Propre → à faire', () => {
    expect(key({ stage: 'propre', linkedFiles: [file('dessin')] })).toBe('propre_a_faire');
  });

  it('Encrage: no drawing → à commencer; reworked → en cours; deposited, zero corrections, back with a reviewer → prête', () => {
    expect(key({ stage: 'encrage' }, ['dessinateur'])).toBe('encrage_a_commencer');
    expect(key({ stage: 'encrage', linkedFiles: [file('dessin')] }, ['dessinateur'])).toBe('encrage_en_cours');
    expect(key({ stage: 'encrage', linkedFiles: [file('dessin')] }, ['scenariste'])).toBe('prete_a_valider');
    expect(key({ stage: 'encrage', linkedFiles: [file('dessin')], openCorrectionCount: 1 }, ['scenariste'])).toBe('encrage_en_cours');
  });

  it('with file kinds (5A imports), a nemu file does not count as ink at Encrage', () => {
    const nemu = { ...file('dessin'), kind: 'nemu' };
    const encrage = { ...file('dessin'), kind: 'encrage' };
    expect(key({ stage: 'encrage', linkedFiles: [nemu] })).toBe('encrage_a_commencer');
    expect(key({ stage: 'encrage', linkedFiles: [nemu, encrage] })).toBe('encrage_en_cours');
    expect(key({ stage: 'nemu', linkedFiles: [nemu] })).toBe('nemu_en_cours');
  });

  it('Validée wins over everything; otherwise no holder → Sans main whatever the stage', () => {
    expect(key({ stage: 'valide', assignees: [] })).toBe('validee');
    expect(key({ stage: 'encrage', linkedFiles: [file('dessin')], assignees: [] })).toBe('sans_main');
    expect(key({ stage: 'corrections', openCorrectionCount: 2, assignees: [] })).toBe('sans_main');
  });

  it('every derived key exists in the legend with its stage and meaning', () => {
    for (const s of RELAY_STATUSES) {
      expect(s.meaning.length).toBeGreaterThan(10);
      expect(s.key === 'sans_main' ? s.stage === null : typeof s.stage === 'string').toBe(true);
    }
  });
});
