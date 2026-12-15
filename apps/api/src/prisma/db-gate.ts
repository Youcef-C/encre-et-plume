/**
 * The gate of every *.integration.spec.ts, called from its beforeAll when the database is unreachable. Locally the
 * suite then skips; CI sets REQUIRE_DB=1 on the step that runs them, so there it fails instead of passing unrun.
 */
export function dbUnreachable(spec: string): void {
  if (process.env['REQUIRE_DB'] === '1') throw new Error(`${spec}: database unreachable and REQUIRE_DB=1`);
  console.warn(`${spec}: database unreachable, skipping`);
}
