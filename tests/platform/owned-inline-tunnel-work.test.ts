import { describe, expect, it } from 'vitest';
import { createInlineOwnedTunnelWork } from '../../packages/platform/src/owned-machines/inline-tunnel-work.js';

// Greptile P1 (#3561): a platform without a background worker drives tunnel work from requests.
describe('inline owned tunnel work', () => {
  it('runs one work pass at a time and starts cleanup at most once per interval', async () => {
    let clock = 0;
    let work = 0;
    const pages: number[] = [];
    let release: () => void = () => undefined;
    const run = createInlineOwnedTunnelWork({
      workPass: () => { work += 1; return new Promise<void>((resolve) => { release = resolve; }); },
      reconcilePass: async (page) => { pages.push(page); return page + 1; },
      log: () => undefined,
      now: () => clock,
      reconcileIntervalMs: 1_000,
    });
    const first = run();
    const overlapping = run();
    expect(work).toBe(1);
    release();
    await Promise.all([first, overlapping]);
    expect(pages).toEqual([1]);

    clock = 500;
    const early = run(); release(); await early;
    expect(work).toBe(2);
    expect(pages).toEqual([1]);

    clock = 1_000;
    const due = run(); release(); await due;
    await Promise.resolve();
    expect(pages).toEqual([1, 2]);
  });

  // Greptile P1 (#3561 at f84139bf0f): a long orphan scan must not hold back another computer's tunnel.
  it('never makes tunnel work wait for a slow cleanup', async () => {
    let work = 0;
    let scans = 0;
    const run = createInlineOwnedTunnelWork({
      workPass: async () => { work += 1; },
      reconcilePass: () => { scans += 1; return new Promise<number>(() => undefined); },
      log: () => undefined,
      reconcileIntervalMs: 0,
    });
    await run();
    await run();
    await run();
    expect(work).toBe(3);
    expect(scans).toBe(1);
  });

  it('logs failures instead of throwing', async () => {
    const logged: string[] = [];
    let reconciled = 0;
    const run = createInlineOwnedTunnelWork({
      workPass: async () => { throw new Error('provider down'); },
      reconcilePass: async () => { reconciled += 1; throw new Error('list failed'); },
      log: (message) => { logged.push(message); },
    });
    await expect(run()).resolves.toBeUndefined();
    await new Promise((resolve) => setImmediate(resolve));
    expect(reconciled).toBe(1);
    expect(logged).toHaveLength(2);
  });
});
