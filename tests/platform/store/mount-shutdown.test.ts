import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { mountMatrixStore } from '../../../packages/platform/src/store/mount.js';

/** A database whose readiness and seed transaction the test releases by hand. */
function controlledDb() {
  let ready!: () => void;
  let finishSeed!: () => void;
  let seedStarted = false;
  const db = {
    ready: new Promise<void>(resolve => { ready = resolve; }),
    transaction: () => {
      seedStarted = true;
      return new Promise<number>(resolve => { finishSeed = () => resolve(31); });
    },
  } as unknown as PlatformDB;
  return { db, ready: () => ready(), finishSeed: () => finishSeed(), seedStarted: () => seedStarted };
}

const mount = (db: PlatformDB, seedDrainMs?: number) => mountMatrixStore(new Hono(), {
  db, platformSecret: 's'.repeat(40), env: {} as NodeJS.ProcessEnv, signer: null, ...(seedDrainMs ? { seedDrainMs } : {}),
});
const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(() => { done = true; });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 5));
  return done;
};

afterEach(() => { vi.restoreAllMocks(); });

describe('Matrix Store mount shutdown drains the first-party seed', () => {
  it('waits for a seed that is still running, so nothing logs after shutdown', async () => {
    const control = controlledDb();
    const warn = vi.spyOn(console, 'warn');
    const stop = mount(control.db);
    control.ready();
    await vi.waitFor(() => expect(control.seedStarted()).toBe(true));
    const stopping = stop();
    expect(await settled(stopping)).toBe(false);
    control.finishSeed();
    await stopping;
    expect(warn).not.toHaveBeenCalled();
  });

  it('a shutdown before the database is ready never starts the seed', async () => {
    const control = controlledDb();
    const stop = mount(control.db);
    const stopping = stop();
    control.ready();
    await stopping;
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(control.seedStarted()).toBe(false);
  });

  it('a database without a readiness promise (a bare test fixture) mounts without seeding instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let stop: (() => Promise<void>) | undefined;
    expect(() => { stop = mount({} as PlatformDB); }).not.toThrow();
    await stop?.();
    expect(warn).toHaveBeenCalledWith('[store] first-party seed skipped', 'database not ready');
  });

  it('a database that never becomes ready doesn\'t hold shutdown past the drain bound', async () => {
    const control = controlledDb();
    const stop = mount(control.db, 30);
    const started = Date.now();
    await stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
