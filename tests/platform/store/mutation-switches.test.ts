import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { PLATFORM_FEATURE_FLAGS, type PlatformFeatureFlag, type ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { memoryArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { mountMatrixStore } from '../../../packages/platform/src/store/mount.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { createStoreSwitches } from '../../../packages/gateway/src/store/feature-gate.js';
import { createStorePlatformClient } from '../../../packages/gateway/src/store/platform-client.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Codex round 6, P1-7. Fault: the Store's install and publish switches read `MATRIX_FLAGS` on each
 * computer, so an operator changing the rollout in PostHog could pause neither. The platform now
 * resolves both through `resolveRuntimeSwitch` and a computer reads them from the platform. Here
 * the real platform routes answer the real gateway client; only the flag definitions are scripted.
 */
describe('Matrix Store install and publish switches (PostHog, per owner)', () => {
  let db: PlatformDB;
  const platformSecret = 'mutation-switches-test-secret'.repeat(2);
  const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
  const machine = { handle: 'maya-switches', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965531', runtimeSlot: 'primary' };
  const stops: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    await insertUserMachine(db, { ...machine, clerkUserId: 'user_maya', status: 'running', provisionedAt: new Date().toISOString() });
  }, 60_000);
  afterAll(async () => { for (const stop of stops) await stop(); await destroyTestPlatformDb(db); });

  type Definitions = Partial<Record<PlatformFeatureFlag, boolean>>;
  /** A flags client with loaded definitions; a flag that is not listed is unknown. */
  function posthog(definitions: Definitions) {
    const asked: { flag: string; distinctId: string }[] = [];
    const flags: ServerFeatureFlags = {
      configured: true,
      evaluate: async (flag, subject) => { asked.push({ flag, distinctId: subject.distinctId }); return definitions[flag]; },
      onFlagChange: () => () => undefined, shutdown: async () => undefined,
    };
    return { flags, asked };
  }
  /** One platform and one computer's gateway client talking to it. */
  function computer(featureFlags: ServerFeatureFlags | undefined) {
    const app = new Hono();
    stops.push(mountMatrixStore(app, { db, platformSecret, env: {} as NodeJS.ProcessEnv, signer, featureFlags, sitesObjectStore: undefined, seedDrainMs: 10 }));
    const client = createStorePlatformClient({
      url: 'http://platform.test', machine: { token: buildPlatformSyncVerificationToken(machine, platformSecret, 1), handle: machine.handle, runtimeSlot: machine.runtimeSlot },
      fetchImpl: (url, init) => Promise.resolve(app.request(String(url), init as RequestInit)),
    });
    const request = (path: string, init?: RequestInit) => app.request(`/internal/containers/${machine.handle}/store${path}?runtimeSlot=primary`, {
      ...init, headers: { authorization: `Bearer ${buildPlatformSyncVerificationToken(machine, platformSecret, 1)}`, 'content-type': 'application/json' },
    });
    return { client, request };
  }
  const STORE = PLATFORM_FEATURE_FLAGS.matrixStore;
  const INSTALL = PLATFORM_FEATURE_FLAGS.matrixStoreInstall;
  const PUBLISH = PLATFORM_FEATURE_FLAGS.matrixStorePublish;

  it('an operator pauses installs and publishing independently, for the computer\'s owner', async () => {
    const { flags, asked } = posthog({ [STORE]: true, [INSTALL]: false, [PUBLISH]: true });
    const paused = computer(flags);
    expect(await paused.client.storeSwitches!()).toEqual({ install: false, publish: true });
    // Rollouts are per owner: the Clerk user id, never the handle or an email.
    expect(asked.filter(a => a.flag !== STORE)).toEqual([{ flag: INSTALL, distinctId: 'user_maya' }, { flag: PUBLISH, distinctId: 'user_maya' }]);

    expect(await computer(posthog({ [STORE]: true, [INSTALL]: true, [PUBLISH]: false }).flags).client.storeSwitches!()).toEqual({ install: true, publish: false });
  });

  it('enforces each switch on the platform too: a paused install serves no artifact, a paused publish accepts no submission', async () => {
    const installsPaused = computer(posthog({ [STORE]: true, [INSTALL]: false, [PUBLISH]: true }).flags);
    const artifact = await installsPaused.request('/listings/abc123:garden/artifact');
    expect(artifact.status).toBe(503);
    expect(await artifact.json()).toEqual({ error: 'paused' });
    // Publishing is not paused: the same computer's submission gets past the switch.
    expect(await (await installsPaused.request('/submissions', { method: 'POST', body: '{}' })).json()).not.toEqual({ error: 'paused' });

    const publishPaused = computer(posthog({ [STORE]: true, [INSTALL]: true, [PUBLISH]: false }).flags);
    const submitted = await publishPaused.request('/submissions', { method: 'POST', body: '{}' });
    expect(submitted.status).toBe(503);
    expect(await submitted.json()).toEqual({ error: 'paused' });
    // Installs are not paused: the artifact request gets past the switch.
    expect(await (await publishPaused.request('/listings/abc123:garden/artifact')).json()).not.toEqual({ error: 'paused' });
  });

  it('fails closed on cold start and for a flag that does not exist; is open without a flags key', async () => {
    // Definitions not loaded yet, or the flags were never created in the project.
    expect(await computer(posthog({ [STORE]: true }).flags).client.storeSwitches!()).toEqual({ install: false, publish: false });
    // Local development and self-hosting: no key, so the env capability decides alone.
    expect(await computer(undefined).client.storeSwitches!()).toEqual({ install: true, publish: true });
  });

  it('a paused Store is a known answer for both switches, not an outage that keeps the last one', async () => {
    const definitions: Definitions = { [STORE]: true, [INSTALL]: true, [PUBLISH]: true };
    const { client } = computer(posthog(definitions).flags);
    let now = 0;
    const switches = createStoreSwitches({ env: { MATRIX_FLAGS: 'all' } as NodeJS.ProcessEnv, platform: client, now: () => now });
    expect(await switches.enabled('install')).toBe(true);
    definitions[STORE] = false;
    now += 10 * 60_000;
    expect(await switches.enabled('install')).toBe(false);
    expect(await switches.enabled('publish')).toBe(false);
  });

  it('the env capability stays in front: a computer without it is off whatever PostHog says', async () => {
    const { client } = computer(posthog({ [STORE]: true, [INSTALL]: true, [PUBLISH]: true }).flags);
    const ask = vi.spyOn(client, 'storeSwitches');
    const switches = createStoreSwitches({ env: { MATRIX_FLAGS: 'studio_v2,studio_v2_store,matrix_store_publish' } as NodeJS.ProcessEnv, platform: client });
    expect(await switches.enabled('install')).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(await switches.enabled('publish')).toBe(true);
  });
});
