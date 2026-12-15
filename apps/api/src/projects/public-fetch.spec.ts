import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { BadRequestException } from '@nestjs/common';
import { fetchPublic, guardedLookup, isBlockedAddress } from './public-fetch';

describe('isBlockedAddress (one BlockList, IPv4 and IPv6)', () => {
  const blocked = [
    // IPv4: this network, private, CGNAT (incl. Alibaba metadata), loopback, link-local (cloud metadata),
    // IETF protocol, docs, benchmarking, multicast, reserved, broadcast
    '0.0.0.0', '10.0.0.5', '100.64.0.1', '100.100.100.200', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.0.0.1', '192.0.2.1', '192.168.1.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1',
    '239.255.255.250', '240.0.0.1', '255.255.255.255',
    // IPv6: unspecified, loopback, unique-local (incl. AWS metadata fd00:ec2::254), link-local, site-local, multicast,
    // Teredo, documentation, discard
    '::', '::1', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'fe80::1%en0', 'febf::1', 'fec0::1', 'ff02::1', '2001::1', '2001:db8::1', '100::1',
    // IPv4 embedded in IPv6: mapped (both spellings), compatible, NAT64, 6to4
    '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '::ffff:127.0.0.1', '::ffff:7f00:1', '::169.254.169.254', '::a9fe:a9fe',
    '::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b::10.0.0.1', '2002:a9fe:a9fe::1', '2002:7f00:1::',
    // SIIT IPv4-translated ::ffff:0:0:0/96 (RFC 2765): its embedded IPv4 is checked too
    '::ffff:0:7f00:1', '::ffff:0:a9fe:a9fe', '::ffff:0:127.0.0.1',
    // not an address at all
    'localhost', '',
  ];
  it.each(blocked)('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));

  const allowed = ['93.184.216.34', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:5db8:d822', '::ffff:0:5db8:d822', '64:ff9b::5db8:d822', '2002:5db8:d822::1'];
  it.each(allowed)('allows the public address %s', (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe('guardedLookup (checked at connect time: no DNS rebinding)', () => {
  const resolveTo = (...addresses: string[]) =>
    jest.fn((_h: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) =>
      cb(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))),
    );

  it('refuses a host when ANY of its addresses is blocked', (done) => {
    const lookup = guardedLookup(resolveTo('93.184.216.34', '10.0.0.1') as never);
    lookup('rebind.example', {}, (err) => {
      expect((err as NodeJS.ErrnoException).code).toBe('EBLOCKED');
      done();
    });
  });

  it('hands public addresses through, in the shape net asked for (all or one)', (done) => {
    const lookup = guardedLookup(resolveTo('93.184.216.34', '2606:4700:4700::1111') as never);
    lookup('example.com', { all: true }, (err, list) => {
      expect(err).toBeNull();
      expect(list).toEqual([
        { address: '93.184.216.34', family: 4 },
        { address: '2606:4700:4700::1111', family: 6 },
      ]);
      lookup('example.com', {}, (err2, address, family) => {
        expect([err2, address, family]).toEqual([null, '93.184.216.34', 4]);
        done();
      });
    });
  });
});

/** A fake http(s).request: answers each call with the next scripted response and records the options. */
function script(responses: { status: number; headers?: Record<string, string>; body?: Buffer }[]) {
  const calls: { url: string; options: Record<string, unknown> }[] = [];
  const impl = (url: URL, options: Record<string, unknown>, onResponse: (res: unknown) => void) => {
    calls.push({ url: url.toString(), options });
    const req = Object.assign(new EventEmitter(), { end: () => undefined, destroy: () => undefined });
    const next = responses.shift()!;
    setImmediate(() => {
      const res = Object.assign(Readable.from(next.body ? [next.body] : []), { statusCode: next.status, headers: next.headers ?? {} });
      onResponse(res);
    });
    return req;
  };
  jest.spyOn(http, 'request').mockImplementation(impl as never);
  jest.spyOn(https, 'request').mockImplementation(impl as never);
  return calls;
}

describe('fetchPublic', () => {
  afterEach(() => jest.restoreAllMocks());
  const opts = { maxBytes: 100, accept: (ct: string) => ct === 'image/png' };

  it.each([
    'file:///etc/passwd',
    'ftp://example.com/x.png',
    'http://[::ffff:169.254.169.254]/latest/meta-data',
    'http://[::ffff:127.0.0.1]/x.png',
    'http://[::169.254.169.254]/',
    'http://169.254.169.254/latest/meta-data',
    'http://0x7f000001/x.png',
    'http://2130706433/x.png',
    'http://[64:ff9b::a9fe:a9fe]/',
    'http://[::ffff:0:7f00:1]/',
  ])('refuses %s before any request', async (url) => {
    const calls = script([]);
    await expect(fetchPublic(url, opts)).rejects.toBeInstanceOf(BadRequestException);
    expect(calls).toHaveLength(0);
  });

  it('connects through the guarded lookup, follows a redirect, and reads the image', async () => {
    const calls = script([
      { status: 302, headers: { location: 'https://cdn.example.com/p.png' } },
      { status: 200, headers: { 'content-type': 'image/png; charset=binary' }, body: Buffer.from('png!') },
    ]);
    expect(await fetchPublic('http://example.com/p', opts)).toEqual({ buffer: Buffer.from('png!'), contentType: 'image/png' });
    expect(calls.map((c) => c.url)).toEqual(['http://example.com/p', 'https://cdn.example.com/p.png']);
    for (const c of calls) expect(c.options['lookup']).toEqual(expect.any(Function));
    // One budget for the whole call: every hop gets the SAME signal.
    expect(calls[0]!.options['signal']).toBe(calls[1]!.options['signal']);
  });

  it('refuses a redirect to a blocked literal, a non-2xx answer, a disallowed type, an oversized body, too many hops', async () => {
    script([{ status: 301, headers: { location: 'http://[::ffff:a9fe:a9fe]/' } }]);
    await expect(fetchPublic('http://example.com/p', opts)).rejects.toThrow('URL non autorisée');
    script([{ status: 404, headers: { 'content-type': 'image/png' } }]);
    await expect(fetchPublic('http://example.com/p', opts)).rejects.toThrow('Lien inaccessible');
    script([{ status: 200, headers: { 'content-type': 'application/zip' } }]);
    await expect(fetchPublic('http://example.com/p', opts)).rejects.toThrow('Format non pris en charge');
    script([{ status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.alloc(101) }]);
    await expect(fetchPublic('http://example.com/p', opts)).rejects.toThrow('Fichier trop volumineux');
    script(Array.from({ length: 5 }, () => ({ status: 302, headers: { location: '/again' } })));
    await expect(fetchPublic('http://example.com/p', opts)).rejects.toThrow('Trop de redirections');
  });

  it('a host that resolves to a blocked address is refused at connect time', async () => {
    jest.spyOn(http, 'request').mockImplementation(((_u: URL, _o: unknown) => {
      const req = Object.assign(new EventEmitter(), { end: () => setImmediate(() => req.emit('error', Object.assign(new Error('blocked'), { code: 'EBLOCKED' }))), destroy: () => undefined });
      return req;
    }) as never);
    await expect(fetchPublic('http://rebind.example/p.png', opts)).rejects.toThrow('URL non autorisée');
  });
});
