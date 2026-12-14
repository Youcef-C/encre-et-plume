/**
 * PE-7: GET /redaction/overview, the desk of the editorial staff (maintainer). The scope of the story is
 * still « à définir » by the designers, so it is a read-only landing: what waits for the staff and the
 * state of the public catalogue, with the existing consoles one click away. Public counts follow the AD-4
 * visibility rule (published and not revoked).
 */
export interface RedactionOverview {
  /** Reports still queued (AD-2): « à traiter ». */
  reportsQueued: number;
  /** Works publicly visible now. */
  worksPublic: number;
  /** Of those, first published within the last 7 days. */
  worksNewThisWeek: number;
  /** Published works the staff has taken offline (AD-4). */
  worksRevoked: number;
}
