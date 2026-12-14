import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { connect, type TLSSocket } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCustomerVpsProxyDispatcher } from '../../packages/platform/src/customer-vps-dispatcher.js';
import {
  createCustomerVpsPinResolver, resolveCustomerVpsTlsMode, spkiSha256, verifyCustomerVpsPeer, type CustomerVpsTlsPolicy,
} from '../../packages/platform/src/customer-vps-tls.js';

// Outcome: the platform sends customer traffic only to the VPS whose key it knows.
// Faults: request bytes reaching an impostor, an expired certificate locking out
// the right VPS, and observe mode interrupting traffic.
let directory: string;
let cert: string;
let key: string;
let pin: string;
const servers: Server[] = [];
const agents: Array<{ close(): Promise<void> }> = [];
const wrongPin = 'a'.repeat(64);

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'matrix-vps-pin-'));
  const path = (name: string) => join(directory, name);
  // Already expired, like a VPS certificate that was never renewed. OpenSSL 3.5
  // (Ubuntu 26.04) rejects `x509 -days -1`; `ca` takes explicit dates on 3.0 and 3.5.
  execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=customer-vps.matrix-os.local',
    '-keyout', path('key.pem'), '-out', path('csr.pem')], { stdio: 'ignore' });
  writeFileSync(path('index.txt'), '');
  writeFileSync(path('serial'), '01\n');
  mkdirSync(path('issued'));
  writeFileSync(path('ca.cnf'), `[ca]\ndefault_ca = expired\n[expired]\ndatabase = ${path('index.txt')}\n`
    + `new_certs_dir = ${path('issued')}\nserial = ${path('serial')}\ndefault_md = sha256\npolicy = any\n[any]\ncommonName = supplied\n`);
  execFileSync('openssl', ['ca', '-batch', '-selfsign', '-config', path('ca.cnf'), '-keyfile', path('key.pem'), '-in', path('csr.pem'),
    '-startdate', '20200101000000Z', '-enddate', '20200102000000Z', '-out', path('cert.pem')], { stdio: 'ignore' });
  cert = readFileSync(path('cert.pem'), 'utf8');
  key = readFileSync(path('key.pem'), 'utf8');
  pin = spkiSha256(new X509Certificate(cert));
  if (Date.parse(new X509Certificate(cert).validTo) >= Date.now()) throw new Error('test certificate must be expired');
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));
afterEach(async () => {
  await Promise.all(agents.splice(0).map((agent) => agent.close()));
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); })));
  vi.restoreAllMocks();
});

async function startServer() {
  let requests = 0;
  let bytes = 0;
  const server = createServer({ cert, key }, (_req, res) => { requests += 1; res.end('ok'); });
  server.on('secureConnection', (socket) => { socket.on('data', (chunk: Buffer) => { bytes += chunk.length; }); });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { port: (server.address() as AddressInfo).port, requests: () => requests, bytes: () => bytes };
}

const policy = (mode: CustomerVpsTlsPolicy['mode'], pins: string[]): CustomerVpsTlsPolicy => ({ mode, resolvePins: async () => pins });

async function get(port: number, tls: CustomerVpsTlsPolicy) {
  const agent = createCustomerVpsProxyDispatcher({ tls });
  agents.push(agent);
  const response = await fetch(`https://127.0.0.1:${port}/`, { dispatcher: agent, signal: AbortSignal.timeout(5_000) } as RequestInit);
  return response.text();
}

describe('customer VPS key pinning over HTTP', () => {
  it('accepts the pinned key even though its certificate has expired', async () => {
    const server = await startServer();
    expect(await get(server.port, policy('enforce', [wrongPin, pin]))).toBe('ok');
  });

  it.each([['a different key', [wrongPin]], ['no pin', []]])('sends nothing when the machine has %s', async (_name, pins) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const server = await startServer();
    await expect(get(server.port, policy('enforce', pins as string[]))).rejects.toThrow('fetch failed');
    expect([server.requests(), server.bytes()]).toEqual([0, 0]);
  });

  it('sends nothing over a plaintext connection, which can never prove a key', async () => {
    let bytes = 0;
    const server = createHttpServer((_req, res) => res.end('ok'));
    server.on('connection', (socket) => { socket.on('data', (chunk: Buffer) => { bytes += chunk.length; }); });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const agent = createCustomerVpsProxyDispatcher({ tls: policy('enforce', [pin]) });
    agents.push(agent);
    try {
      await expect(fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
        { dispatcher: agent, signal: AbortSignal.timeout(5_000) } as RequestInit)).rejects.toThrow('fetch failed');
      expect(bytes).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it('reports a failing address once a minute with the number of suppressed reports', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const socket = { getPeerX509Certificate: () => new X509Certificate(cert) } as unknown as TLSSocket;
      const tls = policy('enforce', [wrongPin]);
      const fail = (host: string) => expect(verifyCustomerVpsPeer(socket, host, tls)).rejects.toThrow();
      await fail('192.0.2.1'); await fail('192.0.2.1'); await fail('192.0.2.1'); await fail('192.0.2.2');
      expect(warn).toHaveBeenCalledTimes(2);
      vi.setSystemTime(Date.now() + 60_001);
      await fail('192.0.2.1');
      expect(warn).toHaveBeenCalledTimes(3);
      expect(String(warn.mock.calls[2]![0])).toContain('suppressed=2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses when the pin lookup fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const server = await startServer();
    await expect(get(server.port, { mode: 'enforce', resolvePins: async () => { throw new Error('db down'); } })).rejects.toThrow('fetch failed');
    expect(server.bytes()).toBe(0);
  });

  it('looks the pin up again once before refusing, so a rotation is picked up', async () => {
    const server = await startServer();
    const resolvePins = vi.fn(async (_host: string, fresh: boolean) => (fresh ? [pin] : [wrongPin]));
    expect(await get(server.port, { mode: 'enforce', resolvePins })).toBe('ok');
    expect(resolvePins).toHaveBeenCalledTimes(2);
  });

  it.each([['a mismatch', async () => [wrongPin]], ['a failed lookup', async () => { throw new Error('db down'); }],
    ['a lookup that never finishes', () => new Promise<string[]>(() => undefined)]])('only reports %s in observe mode', async (_name, resolvePins) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const server = await startServer();
    expect(await get(server.port, { mode: 'observe', resolvePins })).toBe('ok');
    if (_name === 'a mismatch') await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  });
});

describe('customer VPS key pinning for WebSocket upgrades', () => {
  it.each([[true, 'accepts', () => [pin]], [false, 'refuses', () => [wrongPin]]])('resolves %s: %s the peer before any byte is written', async (allowed, _verb, pins) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const server = await startServer();
    const socket = connect({ host: '127.0.0.1', port: server.port, rejectUnauthorized: false });
    await new Promise<void>((done) => socket.once('secureConnect', done));
    const check = verifyCustomerVpsPeer(socket, '127.0.0.1', policy('enforce', pins()));
    if (allowed) await expect(check).resolves.toBeUndefined();
    else await expect(check).rejects.toThrow('customer VPS identity check failed');
    expect(server.bytes()).toBe(0);
    socket.destroy();
  });
});

describe('pin resolver', () => {
  it('caches for a bounded time, refreshes on demand and stays within its size cap', async () => {
    let now = 0;
    const load = vi.fn(async (host: string) => [host]);
    const resolve = createCustomerVpsPinResolver({ load, now: () => now, maxEntries: 2, ttlMs: 100, refreshMs: 0 });
    await resolve('a', false); await resolve('a', false);
    expect(load).toHaveBeenCalledTimes(1);
    await resolve('a', true);
    expect(load).toHaveBeenCalledTimes(2);
    now = 101; await resolve('a', false);
    expect(load).toHaveBeenCalledTimes(3);
    await resolve('b', false); await resolve('c', false); await resolve('a', false);
    expect(load).toHaveBeenCalledTimes(6);
  });
});

describe('pin resolver under load', () => {
  it('shares one database read between connections that open together', async () => {
    let finish: (pins: string[]) => void = () => undefined;
    const load = vi.fn(() => new Promise<string[]>((done) => { finish = done; }));
    const resolve = createCustomerVpsPinResolver({ load });
    const all = Promise.all([resolve('a', false), resolve('a', true), resolve('a', false)]);
    finish(['x']);
    expect(await all).toEqual([['x'], ['x'], ['x']]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('limits forced refreshes for a machine that has no key yet', async () => {
    let now = 0;
    const load = vi.fn(async () => [] as string[]);
    const resolve = createCustomerVpsPinResolver({ load, now: () => now, refreshMs: 5_000 });
    for (let i = 0; i < 20; i++) { await resolve('a', false); await resolve('a', true); }
    expect(load).toHaveBeenCalledTimes(1);
    now = 5_000;
    await resolve('a', true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('retries after a failed read instead of remembering it', async () => {
    const load = vi.fn<(host: string) => Promise<string[]>>().mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(['x']);
    const resolve = createCustomerVpsPinResolver({ load });
    await expect(resolve('a', false)).rejects.toThrow('db down');
    expect(await resolve('a', false)).toEqual(['x']);
  });
});

describe('TLS mode', () => {
  it.each([
    [{}, 'ca'], [{ CUSTOMER_VPS_TLS_VERIFY: 'true' }, 'ca'], [{ CUSTOMER_VPS_TLS_VERIFY: '' }, 'ca'], [{ CUSTOMER_VPS_TLS_VERIFY: 'False' }, 'ca'],
    [{ CUSTOMER_VPS_TLS_VERIFY: '0' }, 'ca'], [{ CUSTOMER_VPS_TLS_VERIFY: 'no' }, 'ca'], [{ CUSTOMER_VPS_TLS_VERIFY: 'false' }, 'observe'],
    [{ CUSTOMER_VPS_TLS_MODE: 'enforce', CUSTOMER_VPS_TLS_VERIFY: 'false' }, 'enforce'], [{ CUSTOMER_VPS_TLS_MODE: 'observe' }, 'observe'],
  ])('%j selects %s', (env, mode) => expect(resolveCustomerVpsTlsMode(env)).toBe(mode));
  it('rejects an unknown mode instead of weakening the check', () => {
    expect(() => resolveCustomerVpsTlsMode({ CUSTOMER_VPS_TLS_MODE: 'off' })).toThrow('CUSTOMER_VPS_TLS_MODE');
  });
});
