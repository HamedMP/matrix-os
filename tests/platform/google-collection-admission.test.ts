import type { Context } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createPlatformGoogleCollectionAdmission, type InternalGoogleCollectionAdmission } from '../../packages/platform/src/google-collection-admission.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';

function context(vars: Record<string, unknown>): Context {
  return { get: (key: string) => vars[key] } as unknown as Context;
}

describe('platform-owned Google collection token adapter', () => {
  it('derives the expected machine key solely from the factory-provided authenticated handle', () => {
    const integrationDb = { synthetic: true }; let derive!: (handle: string, context: Context) => string;
    const lease = { beforeSend: async () => undefined, release: async () => undefined };
    const admission: InternalGoogleCollectionAdmission = { admit: async () => lease };
    const createAdmission = vi.fn(options => { expect(options.db).toBe(integrationDb); derive = options.machineTokenForHandle; return admission; });
    expect(createPlatformGoogleCollectionAdmission({ integrationDb, platformSecret: 'synthetic-private-platform-secret', createAdmission })).toBe(admission);
    expect(derive('alice', context({}))).toBe(buildPlatformVerificationToken('alice', 'synthetic-private-platform-secret'));
    expect(derive('alice', context({}))).not.toBe(derive('bob', context({})));
    expect(() => derive('../alice', context({}))).toThrow('Internal Gmail admission unavailable');
  });
  it('uses the bearer the middleware authenticated for the same handle (owned computers, spec 2707)', () => {
    let derive!: (handle: string, context: Context) => string;
    createPlatformGoogleCollectionAdmission({ integrationDb: {}, platformSecret: 'synthetic-private-platform-secret',
      createAdmission: (options) => { derive = options.machineTokenForHandle; return { admit: async () => { throw new Error('unused'); } }; } });
    const owned = 'owned-machine-token-'.padEnd(64, 'x');
    expect(derive('alice', context({ internalRuntimeToken: owned, internalContainerHandle: 'alice' }))).toBe(owned);
    // A token authenticated for another handle is never reused.
    expect(derive('alice', context({ internalRuntimeToken: owned, internalContainerHandle: 'bob' })))
      .toBe(buildPlatformVerificationToken('alice', 'synthetic-private-platform-secret'));
  });
  it('fails closed without a platform secret before constructing admission', () => {
    const createAdmission = vi.fn();
    expect(() => createPlatformGoogleCollectionAdmission({ integrationDb: {}, platformSecret: '', createAdmission })).toThrow('Internal Gmail admission unavailable');
    expect(createAdmission).not.toHaveBeenCalled();
  });
  it('wires native Gmail app admission from the configured Gmail runtime, and none without one', () => {
    const createAdmission = vi.fn((): InternalGoogleCollectionAdmission => ({ admit: async () => { throw new Error('unused'); } }));
    const base = { integrationDb: {}, platformSecret: 'synthetic-private-platform-secret', createAdmission };
    createPlatformGoogleCollectionAdmission({ ...base, gmail: { collectionConfig: { clientId: 'fixture.apps.googleusercontent.com' } } });
    // Rollback or a disabled native Gmail runtime has no collection config: app admission stays off.
    createPlatformGoogleCollectionAdmission({ ...base, gmail: {} });
    createPlatformGoogleCollectionAdmission(base);
    expect(createAdmission.mock.calls.map(([options]: unknown[]) => (options as { gmailConfig?: unknown }).gmailConfig))
      .toEqual([{ clientId: 'fixture.apps.googleusercontent.com' }, undefined, undefined]);
  });
});
