import { createHash, type X509Certificate } from 'node:crypto';
import type { TLSSocket } from 'node:tls';

/**
 * How the platform checks a customer VPS. VPSes are reached by IP and present
 * self-signed certificates, so identity is the SHA-256 of the public key (SPKI)
 * the machine enrolled, not a CA chain or an expiry date.
 * - `ca`: ordinary certificate verification.
 * - `observe`: compare with the enrolled key and report, never interrupt.
 * - `enforce`: refuse a connection whose key is not enrolled.
 */
export type CustomerVpsTlsMode = 'ca' | 'observe' | 'enforce';
/** Accepted SPKI hashes for a VPS address. `fresh` bypasses any cache. */
export type CustomerVpsPinLookup = (host: string, fresh: boolean) => Promise<readonly string[]>;
export interface CustomerVpsTlsPolicy { mode: CustomerVpsTlsMode; resolvePins: CustomerVpsPinLookup }

const PIN_LOOKUP_TIMEOUT_MS = 2_000;

export function resolveCustomerVpsTlsMode(env: Record<string, string | undefined> = process.env): CustomerVpsTlsMode {
  const mode = env.CUSTOMER_VPS_TLS_MODE;
  if (mode === 'observe' || mode === 'enforce') return mode;
  if (mode) throw new Error('CUSTOMER_VPS_TLS_MODE must be observe or enforce');
  return env.CUSTOMER_VPS_TLS_VERIFY === 'false' ? 'observe' : 'ca';
}

export class CustomerVpsIdentityError extends Error {
  constructor(readonly reason: 'mismatch' | 'no_pin' | 'lookup_failed' | 'no_certificate') {
    super('customer VPS identity check failed');
    this.name = 'CustomerVpsIdentityError';
  }
}

export function spkiSha256(certificate: X509Certificate): string {
  return createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
}

async function lookup(policy: CustomerVpsTlsPolicy, host: string, fresh: boolean): Promise<readonly string[]> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      policy.resolvePins(host, fresh),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('pin lookup timed out')), PIN_LOOKUP_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } catch (error: unknown) {
    console.warn('[customer-vps-tls] pin lookup failed', error instanceof Error ? error.name : typeof error);
    throw new CustomerVpsIdentityError('lookup_failed');
  } finally {
    clearTimeout(timer);
  }
}

async function checkPeer(socket: TLSSocket, host: string, policy: CustomerVpsTlsPolicy): Promise<void> {
  const certificate = socket.getPeerX509Certificate();
  if (!certificate) throw new CustomerVpsIdentityError('no_certificate');
  const presented = spkiSha256(certificate);
  if ((await lookup(policy, host, false)).includes(presented)) return;
  // The cached value may predate an enrollment, rotation or recovery.
  const pins = await lookup(policy, host, true);
  if (!pins.includes(presented)) throw new CustomerVpsIdentityError(pins.length === 0 ? 'no_pin' : 'mismatch');
}

/**
 * Call after the handshake and before writing to the socket. Rejects only in
 * `enforce` mode; `observe` reports in the background and adds no latency.
 */
export async function verifyCustomerVpsPeer(socket: TLSSocket, host: string, policy: CustomerVpsTlsPolicy): Promise<void> {
  if (policy.mode === 'ca') return;
  const checked = checkPeer(socket, host, policy).catch((error: unknown) => {
    const reason = error instanceof CustomerVpsIdentityError ? error.reason : 'unexpected';
    console.warn(`[customer-vps-tls] identity check failed mode=${policy.mode} host=${host} reason=${reason}`);
    if (policy.mode === 'enforce') throw error;
  });
  if (policy.mode === 'enforce') await checked;
}

/** Bounded TTL + LRU cache in front of the machine table. */
export function createCustomerVpsPinResolver(options: {
  load: (host: string) => Promise<readonly string[]>; now?: () => number; maxEntries?: number; ttlMs?: number;
}): CustomerVpsPinLookup {
  const { load, now = Date.now, maxEntries = 2_000, ttlMs = 60_000 } = options;
  const cache = new Map<string, { pins: readonly string[]; expiresAt: number }>();
  return async (host, fresh) => {
    const cached = cache.get(host);
    if (!fresh && cached && cached.expiresAt > now()) {
      cache.delete(host);
      cache.set(host, cached);
      return cached.pins;
    }
    const pins = await load(host);
    cache.delete(host);
    cache.set(host, { pins, expiresAt: now() + ttlMs });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value as string);
    return pins;
  };
}

/**
 * The shared policy for every platform -> VPS connection. The HTTP pool exists
 * before the database does, so startup supplies the pin source with `bind`;
 * until then lookups fail, which `enforce` treats as a refusal.
 */
export function createCustomerVpsTlsPolicy(mode: CustomerVpsTlsMode): CustomerVpsTlsPolicy & { bind(load: (host: string) => Promise<readonly string[]>): void } {
  let resolve: CustomerVpsPinLookup = async () => { throw new Error('customer VPS pin source is not ready'); };
  return {
    mode,
    resolvePins: (host, fresh) => resolve(host, fresh),
    bind(load) { resolve = createCustomerVpsPinResolver({ load }); },
  };
}
