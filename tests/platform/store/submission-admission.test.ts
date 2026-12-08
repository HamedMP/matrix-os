import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { STORE_ARTIFACT_HTTP_MAX_BYTES } from '../../../packages/contracts/src/store/index.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { memoryArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { createStoreMachineRoutes } from '../../../packages/platform/src/store/routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Codex P0-3: a submission body can be tens of megabytes. The platform reads none of it for a
 * caller that is not a running computer, and holds only a bounded total for those that are.
 */
describe('store submissions: who may upload, and how much at once', () => {
  let db: PlatformDB;
  const platformSecret = 'submission-admission-test-secret'.repeat(2);
  const machines = {
    ada: { handle: 'ada-upload', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965511', runtimeSlot: 'primary' },
    ben: { handle: 'ben-upload', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965512', runtimeSlot: 'primary' },
  };
  const token = (who: keyof typeof machines) => buildPlatformSyncVerificationToken(machines[who], platformSecret, 1);

  beforeAll(async () => {
    ({ db } = await createTestPlatformDb());
    for (const [name, machine] of Object.entries(machines)) {
      await insertUserMachine(db, { ...machine, clerkUserId: `user_${name}`, status: 'running', provisionedAt: new Date().toISOString() });
    }
  }, 60_000);
  afterAll(async () => { await destroyTestPlatformDb(db); });

  function platform(uploadBudgetBytes?: number) {
    const app = new Hono();
    app.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret, artifacts: memoryArtifacts(), signer: null, ...(uploadBudgetBytes === undefined ? {} : { uploadBudgetBytes }) }));
    return app;
  }

  /** A streamed (chunked) body that counts what the server takes from it. */
  function streamed(chunk: Uint8Array, options: { stall?: boolean } = {}) {
    const stats = { pulled: 0 };
    let release: () => void = () => undefined;
    const gate = options.stall ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        stats.pulled += 1;
        if (stats.pulled > 1) { await gate; controller.close(); return; }
        controller.enqueue(chunk);
      },
    }, { highWaterMark: 0 });
    return { body, stats, finish: release };
  }

  function submit(app: Hono, handle: string, bearer: string | null, body: BodyInit, headers: Record<string, string> = {}) {
    return app.request(new Request(`https://platform.example/internal/containers/${handle}/store/submissions`, {
      method: 'POST', body, duplex: 'half',
      headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers },
    } as RequestInit));
  }

  it('reads nothing from a caller without a valid machine bearer', async () => {
    const megabyte = new Uint8Array(1024 * 1024).fill(0x20);
    for (const bearer of [null, 'forged', token('ben')]) {
      const upload = streamed(megabyte);
      const response = await submit(platform(), machines.ada.handle, bearer, upload.body);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'forbidden' });
      expect(upload.stats.pulled).toBe(0);
    }
    // A declared size over the limit is not a way around the bearer check either.
    const declared = await submit(platform(), machines.ada.handle, null, 'x', { 'content-length': String(STORE_ARTIFACT_HTTP_MAX_BYTES + 1) });
    expect(declared.status).toBe(403);
  });

  it('refuses a declared size over the limit before reading it', async () => {
    const upload = streamed(new Uint8Array(16));
    const response = await submit(platform(), machines.ada.handle, token('ada'), upload.body, { 'content-length': String(STORE_ARTIFACT_HTTP_MAX_BYTES + 1) });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'too_large' });
    expect(upload.stats.pulled).toBe(0);
  });

  it('holds a bounded total of upload bytes in flight and frees it when an upload ends', async () => {
    // Room for exactly one upload of unknown (streamed) size.
    const app = platform(STORE_ARTIFACT_HTTP_MAX_BYTES);
    const slow = streamed(new TextEncoder().encode('{"appSlug":'), { stall: true });
    const first = submit(app, machines.ada.handle, token('ada'), slow.body);
    await expect.poll(() => slow.stats.pulled).toBe(2);

    const small = JSON.stringify({ appSlug: 'garden' });
    const refused = await submit(app, machines.ben.handle, token('ben'), small, { 'content-length': String(small.length) });
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'unavailable' });
    expect(refused.headers.get('retry-after')).toBe('5');
    // One upload per owner at a time, whatever room is left.
    const again = await submit(app, machines.ada.handle, token('ada'), small, { 'content-length': String(small.length) });
    expect(again.status).toBe(429);

    slow.finish();
    // The first upload was cut short: not valid JSON, and its bytes are no longer counted.
    expect((await first).status).toBe(400);
    const admitted = await submit(app, machines.ben.handle, token('ben'), small, { 'content-length': String(small.length) });
    expect(admitted.status).toBe(400);
    expect(await admitted.json()).toEqual({ error: 'invalid_request' });
  });

  it('keeps every other machine route small and authenticated first', async () => {
    const app = platform();
    const big = 'x'.repeat(40 * 1024);
    const rate = (bearer: string | null) => app.request(`/internal/containers/${machines.ada.handle}/store/listings/garden/rating`, {
      method: 'PUT', body: big, headers: { 'content-type': 'application/json', 'content-length': String(big.length), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    });
    expect((await rate(null)).status).toBe(403);
    expect((await rate(token('ada'))).status).toBe(413);
  });
});
