import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { exportOwnerPlatformData } from '../../packages/platform/src/account-deletion/export.js';
import { AccountDeletionRepository } from '../../packages/platform/src/account-deletion/repository.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { JWT_SECRET } from './proxy-routing-test-utils.js';
import {
  createStudioSpacesFixtureApp, seedStudioSpace, seedStudioSpaceMembership, studioSpacesFixtureToken as token,
  STUDIO_SPACES_FIXTURE_ORIGIN as origin, STUDIO_SPACES_FIXTURE_SECRET as deletionSecret,
} from './studio-spaces-fixture.js';

const alice = 'user_spaces_alice';
const bob = 'user_spaces_bob';
const id = 'fe34e9de-c642-4d97-a30b-12075d85f104';
const bobId = 'c0201ba3-7ac7-498f-b116-fcb378dd1e6e';
const deviceId = 'edb09ae8-c6db-4fc6-9aa4-c34072de398b';
const hosted = { kind: 'terminal', computer: { kind: 'runtime', runtimeSlot: 'primary' },
  workspaceId: `tws_${'1'.repeat(32)}`, tabId: `tt_${'2'.repeat(32)}`, incarnation: `ti_${'3'.repeat(32)}` };
const native = { kind: 'native-terminal', computer: { kind: 'native', deviceId, sshHost: 'dev-box' },
  address: 'dev-box/t12bc', createdAtMs: 42 };
const pin = { id, baseRevision: 1, pinned: true };
let db: PlatformDB;

beforeEach(async () => {
  vi.stubEnv('PLATFORM_JWT_SECRET', JWT_SECRET);
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
});
afterEach(async () => { vi.unstubAllEnvs(); await destroyTestPlatformDb(db); });

function platform() {
  const app = createStudioSpacesFixtureApp(db);
  return (op: string, body: unknown, headers: HeadersInit = {}) => app.request(`${origin}/api/v1/studio.spaces.${op}`, {
    method: 'POST', headers: new Headers({ host: 'app.matrix-os.com', 'content-type': 'application/json',
      ...Object.fromEntries(new Headers(headers)) }), body: JSON.stringify(body),
  });
}

describe('main owner Spaces route', () => {
  it('mounts the authenticated owner list before runtime routing', async () => {
    const response = await platform()('list', {}, { authorization: `Bearer ${await token(alice)}` });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('cache-control')).toContain('private');
    await expect(response.json()).resolves.toEqual({ ok: true, result: { spaces: [] } });
  });

  it('reads an empty persisted Space and only same-owner full terminal identities', async () => {
    const call = platform();
    const headers = { authorization: `Bearer ${await token(alice, 'review')}` };
    const bobHeaders = { authorization: `Bearer ${await token(bob)}` };
    await seedStudioSpace(db, alice, id, 'V1 owner release Space');
    await seedStudioSpace(db, bob, bobId, 'Other owner Space');
    expect(await (await call('list', {}, headers)).json()).toMatchObject({
      result: { spaces: [{ id, name: 'V1 owner release Space', revision: 1, pinned: false }] },
    });
    await seedStudioSpaceMembership(db, alice, id, hosted, true);
    await seedStudioSpaceMembership(db, alice, id, native, false);
    await seedStudioSpaceMembership(db, bob, bobId, hosted, true);
    const request = { items: [hosted, { ...hosted, incarnation: `ti_${'4'.repeat(32)}` }, native, { ...native, createdAtMs: 43 }] };
    expect(await (await call('members', request, headers)).json()).toMatchObject({
      result: { memberships: expect.arrayContaining([{ spaceId: id, item: hosted, present: true }, { spaceId: id, item: native, present: false }]) },
    });
    expect((await (await call('members', request, headers)).json()).result.memberships).toHaveLength(2);
    expect(await (await call('members', request, bobHeaders)).json()).toEqual({
      ok: true, result: { memberships: [{ spaceId: bobId, item: hosted, present: true }] },
    });
    expect((await call('members', { items: [{ ...native, address: 'foreign/t12bc' }] }, headers)).status).toBe(400);
    expect((await call('members', { items: Array.from({ length: 31 }, () => hosted) }, headers)).status).toBe(400);
  });

  it('commits only an authenticated exact revision pin and rejects broad updates', async () => {
    const call = platform();
    const aliceToken = await token(alice);
    const bearer = { authorization: `Bearer ${aliceToken}` };
    const cookie = { cookie: `matrix_app_session=${aliceToken}` };
    await seedStudioSpace(db, alice, id, 'Original');
    expect((await call('update', pin)).status).toBe(401);
    expect((await call('update', pin, { ...cookie, origin: 'https://unrelated.invalid' })).status).toBe(401);
    expect((await call('update', pin, { ...cookie, origin, 'sec-fetch-site': 'cross-site' })).status).toBe(401);
    expect((await call('update', { ...pin, name: 'unexpected' }, bearer)).status).toBe(400);
    expect((await call('update', pin, { authorization: `Bearer ${await token(bob)}` })).status).toBe(404);
    const result = await call('update', pin, bearer);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, result: { id, revision: 2, pinned: true, name: 'Original' } });
    expect((await call('update', { ...pin, pinned: false }, bearer)).status).toBe(409);
    expect(await (await call('list', {}, bearer)).json()).toMatchObject({
      result: { spaces: [{ id, revision: 2, pinned: true, name: 'Original' }] },
    });
    const sameOrigin = await call('update', { ...pin, baseRevision: 2, pinned: false }, { ...cookie, origin, 'sec-fetch-site': 'same-origin' });
    expect(await sameOrigin.json()).toMatchObject({ ok: true, result: { pinned: false, revision: 3 } });
  });

  it('exports and erases only the owner rows and keeps a scheduled account from pinning', async () => {
    await seedStudioSpace(db, alice, id, 'Original');
    await seedStudioSpace(db, bob, bobId, 'Other');
    await seedStudioSpaceMembership(db, alice, id, hosted, true);
    await seedStudioSpaceMembership(db, bob, bobId, hosted, false);
    const call = platform();
    const headers = { authorization: `Bearer ${await token(alice)}` };
    const deletion = new AccountDeletionRepository(db.kysely, { secret: deletionSecret });
    await deletion.accept({ clerkUserId: alice, appleTokens: [] }, false);
    expect((await call('update', pin, headers)).status).toBe(409);
    expect(await exportOwnerPlatformData(db, alice)).toMatchObject({ studioSpaces: {
      spaces: [{ id, revision: 1 }], memberships: [{ space_id: id, item: hosted, present: true }],
    } });
    await eraseOwnerPlatformData(db, alice);
    expect(await exportOwnerPlatformData(db, alice)).toMatchObject({ studioSpaces: { spaces: [], memberships: [] } });
    expect(await exportOwnerPlatformData(db, bob)).toMatchObject({ studioSpaces: {
      spaces: [{ id: bobId }], memberships: [{ space_id: bobId, item: hosted, present: false }],
    } });
    expect((await call('update', pin, headers)).status).toBe(409);
  });
});
