import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:tls';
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
  // Already expired, like a VPS certificate that was never renewed.
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=customer-vps.matrix-os.local',
    '-keyout', path('key.pem'), '-out', path('fresh.pem')], { stdio: 'ignore' });
  execFileSync('openssl', ['req', '-new', '-key', path('key.pem'), '-subj', '/CN=customer-vps.matrix-os.local', '-out', path('csr.pem')], { stdio: 'ignore' });
  execFileSync('openssl', ['x509', '-req', '-in', path('csr.pem'), '-signkey', path('key.pem'), '-days', '-1', '-out', path('cert.pem')], { stdio: 'ignore' });
  cert = readFileSync(path('cert.pem'), 'utf8');
  key = readFileSync(path('key.pem'), 'utf8');
  pin = spkiSha256(new X509Certificate(cert));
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
    const resolve = createCustomerVpsPinResolver({ load, now: () => now, maxEntries: 2, ttlMs: 100 });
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
