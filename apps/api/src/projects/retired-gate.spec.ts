import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * « A membership change affects the FUTURE » (CLAUDE.md): removing / leaving RETIRES a WorkCreator, it
 * is never deleted. A gate that loads the creators relation without `retiredAt: null` therefore hands a
 * removed member their access back — the B-2 / B-4 failure mode (one sibling loader left open).
 *
 * This sweep fails on any `creators: { select: GROUP_GATE_SELECT | { accountId… } }` or
 * `creators: { some: { accountId… } }` that does not filter `retiredAt: null`. Gates use
 * `GROUP_GATE_CREATORS` (members.service). Credit readers — a retired creator keeps their credit — are
 * listed below with the reason they may see retired rows.
 */
const CREDIT_READERS: Record<string, string> = {
  // Illustration collections are owned via an order-0 WorkCreator; a collection has no group and is
  // never retired.
  'collections/collections.service.ts': 'collection ownership',
  // An artist's published illustration works — a credit listing.
  'profiles/profiles.service.ts': 'credit listing',
  // F-14: a never-published Work is dropped only when NO credit but the erased person's exists, retired ones included.
  'projects/project-purge.ts': 'sole-credit check at erasure',
  // CS-11: a former co-author keeps the RIGHTS of a credited contribution (CPI L113-3): they see and co-sign the
  // publisher contracts that bind the title. Rights, not Studio access.
  'editeur/contracts.service.ts': 'rights-holder (contract co-signature)',
  // CS-12 « Dupliquer »: the copy carries every credit as it is (a retired member stays retired AND credited).
  // A copy, not a gate: who may duplicate is checked on the current group (`canManageProject`).
  'projects/project-duplicate.ts': 'credit copy',
};

const GATE = /creators:\s*\{\s*(?:select|some):\s*(?:GROUP_GATE_SELECT|\{\s*accountId)[^\n]*/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

describe('retired creators never pass a membership gate', () => {
  it('every creators gate filters retiredAt: null (or is a listed credit reader)', () => {
    const root = join(__dirname, '..');
    const open: string[] = [];
    for (const file of sources(root)) {
      const rel = relative(root, file);
      if (CREDIT_READERS[rel]) continue;
      for (const m of readFileSync(file, 'utf8').matchAll(GATE)) {
        if (!m[0].includes('retiredAt: null')) open.push(`${rel}: ${m[0].trim()}`);
      }
    }
    expect(open).toEqual([]);
  });
});
