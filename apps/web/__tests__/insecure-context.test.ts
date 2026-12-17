// The owner tests the dev build from other devices over plain HTTP (http://192.168.x.x:3100). That is not a secure
// context, so `crypto.randomUUID` is undefined there and any direct call crashes the page (the Studio « Importer »
// dialog did). Browser code gets its UUIDs from lib/idempotency.ts, which falls back to crypto.getRandomValues.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { newIdempotencyKey } from '../lib/idempotency';

const ROOT = join(__dirname, '..');
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [p] : [];
  });
}

describe('insecure context (plain HTTP on a LAN address)', () => {
  it('no browser code calls crypto.randomUUID directly, except the helper', () => {
    const offenders = ['app', 'components', 'lib']
      .flatMap((d) => sources(join(ROOT, d)))
      .filter((f) => !f.endsWith(join('lib', 'idempotency.ts')))
      .filter((f) => /crypto\.randomUUID\s*\(/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1));
    expect(offenders).toEqual([]);
  });

  it('the helper still returns a v4 UUID when crypto.randomUUID is missing', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (b: Uint8Array) => real.getRandomValues(b) });
    try {
      expect(newIdempotencyKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
