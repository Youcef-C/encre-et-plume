import { OVERSIGHT_MOTIVES, type OversightMotive } from '@encre-et-plume/shared';

/**
 * AD-11: a URL's ?motif= as a known motive, else undefined. A plain module on purpose: the server pages call it, and a
 * server component cannot call a function exported by a 'use client' module (Next throws, the page errors).
 */
export const asMotive = (v: unknown): OversightMotive | undefined => (OVERSIGHT_MOTIVES.includes(v as OversightMotive) ? (v as OversightMotive) : undefined);
