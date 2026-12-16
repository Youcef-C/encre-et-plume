import { describe, it, expect } from 'vitest';
import { apiOriginFor } from '../lib/api-origin';

describe('apiOriginFor (dev: a local API follows the page address)', () => {
  it('swaps a LAN API host for localhost when the page is on localhost', () => {
    expect(apiOriginFor('http://192.168.1.129:3001', 'localhost')).toBe('http://localhost:3001');
  });

  it('swaps a localhost API host for the LAN IP the page was opened on', () => {
    expect(apiOriginFor('http://localhost:3001', '192.168.1.129')).toBe('http://192.168.1.129:3001');
  });

  it('follows a .local machine name', () => {
    expect(apiOriginFor('http://192.168.1.129:3001', 'MacBook-Pro.local')).toBe('http://macbook-pro.local:3001');
  });

  it('keeps a path on the configured URL', () => {
    expect(apiOriginFor('http://localhost:3001/api', '10.0.0.5')).toBe('http://10.0.0.5:3001/api');
  });

  it('never touches a public API host', () => {
    expect(apiOriginFor('https://api.encre-et-plume.fr', 'localhost')).toBe('https://api.encre-et-plume.fr');
  });

  it('never moves a local API onto a public page host', () => {
    expect(apiOriginFor('http://localhost:3001', 'encre-et-plume.fr')).toBe('http://localhost:3001');
  });

  it('returns the configured URL as-is without a page host (server side, production)', () => {
    expect(apiOriginFor('http://192.168.1.129:3001', undefined)).toBe('http://192.168.1.129:3001');
  });
});
