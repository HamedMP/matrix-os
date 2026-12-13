import { describe, expect, it } from 'vitest';
import type { AppDomainIdentity } from '../../packages/platform/src/session-routing-identity.js';
import { buildForwardedProxyHeaders } from '../../packages/platform/src/session-routing-proxy.js';
import { setHumanSessionProxyHeaders } from '../../packages/platform/src/session-routing-human.js';

describe('human provenance at the platform forwarding boundary', () => {
  const now = Math.floor(Date.now() / 1000);
  const browser: AppDomainIdentity = {
    source: 'auth', handle: 'alice', userId: 'owner', sessionProvenance: 'clerk-browser',
    verifiedHumanBrowserExpiresAt: now + 3600,
  };
  it.each([
    ['current browser proof', browser, null],
    ['expired browser proof', { ...browser, verifiedHumanBrowserExpiresAt: now - 1 }, '1'],
    ['absent browser proof', { ...browser, verifiedHumanBrowserExpiresAt: undefined }, '1'],
    ['device provenance', { ...browser, sessionProvenance: 'clerk-device' }, '1'],
    ['unspecified provenance', { ...browser, sessionProvenance: undefined }, '1'],
    ['static route', { ...browser, source: 'static-route' }, null],
  ] as const)('sets the trusted marker for %s', (_label, identity, expected) => {
    const headers = buildForwardedProxyHeaders({ 'X-Matrix-Human-Unverified': 'client-supplied' });
    setHumanSessionProxyHeaders(headers, identity, undefined, undefined, 'fixture-secret', undefined);
    expect(headers.get('x-matrix-human-unverified')).toBe(expected);
    expect(headers.has('x-matrix-native-app-session')).toBe(false);
  });
});
