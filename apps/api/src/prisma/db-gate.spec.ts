import { dbUnreachable } from './db-gate';

// The *.integration.spec.ts gate: CI (REQUIRE_DB=1) fails a suite whose database is unreachable; locally it skips.
describe('dbUnreachable', () => {
  const old = process.env['REQUIRE_DB'];
  afterEach(() => (old === undefined ? delete process.env['REQUIRE_DB'] : (process.env['REQUIRE_DB'] = old)));

  it('REQUIRE_DB=1 throws, so the suite fails instead of passing without running', () => {
    process.env['REQUIRE_DB'] = '1';
    expect(() => dbUnreachable('demo.integration')).toThrow('demo.integration: database unreachable and REQUIRE_DB=1');
  });

  it('without it, warns and lets the suite skip', () => {
    delete process.env['REQUIRE_DB'];
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => dbUnreachable('demo.integration')).not.toThrow();
    expect(warn).toHaveBeenCalledWith('demo.integration: database unreachable, skipping');
    warn.mockRestore();
  });
});
