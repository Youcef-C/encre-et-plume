import { Logger } from '@nestjs/common';
import { apiOrigin, assertMailOrigins } from './origins';

describe('F-16: the public origins the e-mails link to', () => {
  const PROD = { NODE_ENV: 'production', WEB_ORIGIN: 'https://encre-et-plume.fr', NEXT_PUBLIC_API_URL: 'https://api.encre-et-plume.fr/' };
  let error: jest.SpyInstance;
  beforeEach(() => (error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)));
  afterEach(() => error.mockRestore());

  it('apiOrigin: NEXT_PUBLIC_API_URL without its trailing slash', () => {
    expect(apiOrigin(PROD)).toBe('https://api.encre-et-plume.fr');
    expect(apiOrigin({})).toBe('http://localhost:3001');
  });

  it('production with two public https origins boots', () => {
    expect(() => assertMailOrigins(PROD)).not.toThrow();
    expect(() => assertMailOrigins({ ...PROD, WEB_ORIGIN: 'https://encre-et-plume.fr,https://www.encre-et-plume.fr' })).not.toThrow();
  });

  it.each([
    ['NEXT_PUBLIC_API_URL', undefined],
    ['NEXT_PUBLIC_API_URL', 'http://api.encre-et-plume.fr'],
    ['NEXT_PUBLIC_API_URL', 'https://localhost:3001'],
    ['WEB_ORIGIN', undefined],
    ['WEB_ORIGIN', 'http://encre-et-plume.fr'],
    ['WEB_ORIGIN', 'https://127.0.0.1'],
    ['WEB_ORIGIN', 'https://app.localhost'],
    ['WEB_ORIGIN', 'pas une url'],
  ])('production refuses to boot when %s is %s, with one clear log line', (name, value) => {
    const env: Record<string, string | undefined> = { ...PROD, [name]: value };
    expect(() => assertMailOrigins(env)).toThrow(new RegExp(name));
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toMatch(new RegExp(`${name}.*https`));
  });

  it('outside production (dev, CI, e2e) localhost is fine', () => {
    expect(() => assertMailOrigins({})).not.toThrow();
    expect(() => assertMailOrigins({ NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:3000' })).not.toThrow();
  });
});
