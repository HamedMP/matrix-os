import { describe, expect, it } from 'vitest';
import { createInlineOwnedTunnelWork } from '../../packages/platform/src/owned-machines/inline-tunnel-work.js';

// Greptile P1 (#3561): a platform without a background worker drives tunnel work from requests.
describe('inline owned tunnel work', () => {
  it('runs one pass at a time and reconciles at most once per interval', async () => {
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
    expect(pages).toEqual([1, 2]);
  });

  it('logs failures instead of throwing, and still reconciles after a failed pass', async () => {
    const logged: string[] = [];
    let reconciled = 0;
    const run = createInlineOwnedTunnelWork({
      workPass: async () => { throw new Error('provider down'); },
      reconcilePass: async () => { reconciled += 1; throw new Error('list failed'); },
      log: (message) => { logged.push(message); },
    });
    await expect(run()).resolves.toBeUndefined();
    expect(reconciled).toBe(1);
    expect(logged).toHaveLength(2);
  });
});
