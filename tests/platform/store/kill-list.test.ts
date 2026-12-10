import { createPublicKey, verify } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { AppGalleryCatalogSchema } from '../../../packages/contracts/src/app-gallery.js';
import { StoreKillListSchema, storeKillListPayload } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { createStoreAdminRoutes } from '../../../packages/platform/src/store/routes.js';
import { mountMatrixStore } from '../../../packages/platform/src/store/mount.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { seedFirstPartyListings } from '../../../packages/platform/src/store/seed-first-party.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import catalogJson from '../../../home/system/app-gallery.json' with { type: 'json' };
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
beforeAll(async () => {
  ({ db } = await createTestPlatformDb());
  await seedFirstPartyListings(db, AppGalleryCatalogSchema.parse(catalogJson).apps.slice(0, 2));
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

function apps(flagValue: boolean | undefined = true) {
  const flags: ServerFeatureFlags = { configured: true, evaluate: async () => flagValue, onFlagChange: () => () => undefined, shutdown: async () => undefined };
  const app = new Hono();
  const signer = resolveStoreSigner({ NODE_ENV: 'test' });
  const stop = mountMatrixStore(app, { db, platformSecret: 's'.repeat(40), env: {} as NodeJS.ProcessEnv, signer, featureFlags: flags });
  app.route('/admin/store', createStoreAdminRoutes({ db, signer }));
  return { app, stop };
}
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('store kill list (spec 2786, kill-list trust)', () => {
  it('quarantining moves the signed sequence forward; releasing moves it again; the signature verifies', async () => {
    const { app, stop } = apps();
    const keys = (await (await app.request('/api/store/v2/keys')).json()) as { keys: { id: string; publicKeyPem: string }[] };
    const empty = StoreKillListSchema.parse(await (await app.request('/api/store/v2/kill-list')).json());
    expect(empty.listingIds).toEqual([]);
    expect((await post(app, '/admin/store/kill-list', { type: 'quarantine', listingId: 'matrix:folio', reason: 'Malware report' })).status).toBe(200);
    const one = StoreKillListSchema.parse(await (await app.request('/api/store/v2/kill-list')).json());
    expect(one.listingIds).toEqual(['matrix:folio']);
    expect(one.sequence).toBeGreaterThan(empty.sequence);
    const key = createPublicKey(keys.keys.find(k => k.id === one.keyId)!.publicKeyPem);
    expect(verify(null, Buffer.from(storeKillListPayload(one)), key, Buffer.from(one.signature, 'base64url'))).toBe(true);
    expect(verify(null, Buffer.from(storeKillListPayload({ ...one, listingIds: [] })), key, Buffer.from(one.signature, 'base64url'))).toBe(false);
    await post(app, '/admin/store/kill-list', { type: 'release', listingId: 'matrix:folio' });
    const released = StoreKillListSchema.parse(await (await app.request('/api/store/v2/kill-list')).json());
    expect(released.listingIds).toEqual([]);
    expect(released.sequence).toBeGreaterThan(one.sequence);
    await stop();
  });

  it('keeps serving while the Store is paused, and refuses bad actions', async () => {
    const { app, stop } = apps(false);
    expect((await app.request('/api/store/v2/catalog')).status).toBe(503);
    expect((await app.request('/api/store/v2/kill-list')).status).toBe(200);
    expect((await post(app, '/admin/store/kill-list', { type: 'quarantine', listingId: 'matrix:nope', reason: 'x' })).status).toBe(404);
    expect((await post(app, '/admin/store/kill-list', { type: 'quarantine', listingId: 'matrix:folio', reason: '' })).status).toBe(400);
    await stop();
  });

  it('production without a signing key serves no kill list', () => {
    expect(resolveStoreSigner({ NODE_ENV: 'production' })).toBeNull();
  });
});
