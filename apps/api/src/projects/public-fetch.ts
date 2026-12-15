// CS-3 « Lien · URL » — the ONE server-side fetch of a URL a member typed (SSRF boundary). Every address it may
// connect to goes through one BlockList: the literal host before any request, and every resolved address at
// CONNECT time (the lookup handed to http(s).request), so a name that resolves public at check time and private at
// connect time (DNS rebinding) is still refused. Redirects are followed by hand, each hop through the same checks,
// and the whole call (all hops, the body included) shares one time budget.
import { BadRequestException } from '@nestjs/common';
import dns, { type LookupAddress } from 'node:dns';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // « this » network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT (Alibaba metadata 100.100.100.200)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (cloud metadata 169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) BLOCKED.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:10::', 28], // ORCHID
  ['2001:db8::', 32], // documentation
  ['64:ff9b:1::', 48], // local-use NAT64
  // (::ffff:0:0:0/96 SIIT, like ::ffff:0:0/96, is checked through the IPv4 it carries: embeddedV4)
  ['fc00::', 7], // unique-local (AWS metadata fd00:ec2::254)
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) BLOCKED.addSubnet(net, prefix, 'ipv6');

/** 16 bytes of an IPv6 address (zone id dropped, a trailing dotted quad folded in), or null. */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]!;
  const quad = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (quad) {
    const [a, b, c, d] = quad.slice(2).map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((n) => n > 255)) return null;
    s = `${quad[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : null;
  const groups = tail === null ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => {
    const n = parseInt(g, 16);
    return [n >> 8, n & 255];
  });
}

/** The IPv4 address an IPv6 one carries (mapped ::ffff:0:0/96, SIIT-translated ::ffff:0:0:0/96, compatible,
 *  NAT64 64:ff9b::/96, 6to4 2002::/16), if any. */
function embeddedV4(b: number[]): string | null {
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 10) && ((b[10] === 0xff && b[11] === 0xff) || (b[10] === 0 && b[11] === 0))) return b.slice(12).join('.');
  if (zero(0, 8) && b[8] === 0xff && b[9] === 0xff && zero(10, 12)) return b.slice(12).join('.');
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12)) return b.slice(12).join('.');
  if (b[0] === 0x20 && b[1] === 0x02) return b.slice(2, 6).join('.');
  return null;
}

/** True for every address the server must never connect to on a member's behalf (and for anything not an IP). */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip.split('%')[0]!);
  if (family === 4) return BLOCKED.check(ip, 'ipv4');
  if (family !== 6) return true;
  const bytes = v6Bytes(ip);
  if (!bytes) return true;
  const bare = ip.split('%')[0]!;
  if (BLOCKED.check(bare, 'ipv6')) return true;
  const v4 = embeddedV4(bytes);
  return v4 !== null && BLOCKED.check(v4, 'ipv4');
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void;
type LookupFn = (hostname: string, options: dns.LookupOptions, callback: LookupCallback) => void;

/** A `lookup` for http(s).request that resolves every address of the host and refuses the host if ANY is blocked. */
export function guardedLookup(resolve: typeof dns.lookup = dns.lookup): LookupFn {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = addresses as unknown as LookupAddress[];
      if (list.length === 0 || list.some((a) => isBlockedAddress(a.address))) {
        return callback(Object.assign(new Error(`blocked address for ${hostname}`), { code: 'EBLOCKED' }));
      }
      if (options.all) return callback(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

const LOOKUP = guardedLookup();

function parseHttpUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BadRequestException('URL invalide');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BadRequestException('URL non autorisée');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) throw new BadRequestException('URL non autorisée');
  return u;
}

function get(u: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', lookup: LOOKUP as never, signal, headers: { 'user-agent': 'EncreEtPlume-Import/1.0' } }, resolve);
    req.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        e.code === 'EBLOCKED'
          ? new BadRequestException('URL non autorisée')
          : signal.aborted
            ? new BadRequestException('Le lien a mis trop de temps à répondre.')
            : new BadRequestException('Lien inaccessible'),
      ),
    );
    req.end();
  });
}

async function readCapped(res: IncomingMessage, cap: number, signal: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of res) {
      total += (chunk as Buffer).length;
      if (total > cap) {
        res.destroy();
        throw new BadRequestException(`Fichier trop volumineux (max ${Math.round(cap / 1_048_576)} Mo)`);
      }
      chunks.push(chunk as Buffer);
    }
  } catch (e) {
    if (e instanceof BadRequestException) throw e;
    throw new BadRequestException(signal.aborted ? 'Le lien a mis trop de temps à répondre.' : 'Lien inaccessible');
  }
  return Buffer.concat(chunks);
}

/**
 * GET a public http(s) URL: ≤ `maxRedirects` hops, a `timeoutMs` budget for the whole call, a hard byte cap, and
 * an allowlist on the content type. Any refusal is a 400 with a French message.
 */
export async function fetchPublic(
  url: string,
  opts: { maxBytes: number; accept: (contentType: string) => boolean; timeoutMs?: number; maxRedirects?: number },
): Promise<{ buffer: Buffer; contentType: string }> {
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  let current = url;
  for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
    const u = parseHttpUrl(current);
    const res = await get(u, signal);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      res.resume();
      const location = res.headers.location;
      if (!location) throw new BadRequestException('Redirection invalide');
      current = new URL(location, current).toString();
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new BadRequestException('Lien inaccessible');
    }
    const contentType = (res.headers['content-type'] ?? '').split(';')[0]!.trim();
    if (!opts.accept(contentType)) {
      res.destroy();
      throw new BadRequestException('Format non pris en charge');
    }
    return { buffer: await readCapped(res, opts.maxBytes, signal), contentType };
  }
  throw new BadRequestException('Trop de redirections');
}
