import { describe, expect, it, vi } from 'vitest';
import { loadGrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';

const env = {
  PLATFORM_INTERNAL_URL: 'https://platform.internal.test', MATRIX_HANDLE: 'ava',
  MATRIX_GROWTH_RUNTIME_TOKEN: 't'.repeat(64),
};

/** Runtime routes are checked against the machine for this computer's slot, and responses are bounded. */
describe('growth platform client', () => {
  it('names the runtime slot on every platform call, and none when the slot is unset or invalid', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: URL | string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ milestone: 'agent_started', firstTime: true, activated: false, count: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    const report = { milestone: 'agent_started' as const, runRef: 'run_1', occurredAt: '2026-12-08T09:00:00.000Z' };
    await loadGrowthPlatformClient({ ...env, MATRIX_RUNTIME_SLOT: 'second' }, fetchImpl)!.reportMilestone(report);
    await loadGrowthPlatformClient(env, fetchImpl)!.reportMilestone(report);
    await loadGrowthPlatformClient({ ...env, MATRIX_RUNTIME_SLOT: '../x' }, fetchImpl)!.reportMilestone(report);
    expect(urls).toEqual([
      'https://platform.internal.test/internal/growth/runtimes/ava/milestones?runtimeSlot=second',
      'https://platform.internal.test/internal/growth/runtimes/ava/milestones',
      'https://platform.internal.test/internal/growth/runtimes/ava/milestones',
    ]);
  });

  it('refuses a response larger than its limit without reading all of it', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1_000) { controller.close(); return; }
        controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
      },
    });
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
    await expect(loadGrowthPlatformClient(env, fetchImpl)!.reportMilestone({ milestone: 'agent_started', runRef: 'run_1', occurredAt: '2026-12-08T09:00:00.000Z' }))
      .rejects.toThrow();
    expect(pulled).toBeLessThan(10);
  });

  it('can read the external-link inventory at capacity and forwards cancellation to the selected runtime call', async () => {
    const links = Array.from({ length: 50 }, (_, index) => ({
      kind: 'run_page', id: 'task-' + String(index).padStart(10, '0'), title: '論'.repeat(120),
      access: 'Anyone with the link', expiresAt: null, views: 7,
    }));
    const body = JSON.stringify({ links });
    expect(Buffer.byteLength(body)).toBeGreaterThan(16 * 1024);
    const fetchImpl = vi.fn(async (_url: URL | string, _init?: RequestInit) => new Response(body)) as unknown as typeof fetch;
    const client = loadGrowthPlatformClient({ ...env, MATRIX_RUNTIME_SLOT: 'second' }, fetchImpl)!;
    const abort = new AbortController();
    expect(await client.listRunShares!(abort.signal)).toEqual({ links });
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0]!;
    expect(String(url)).toBe('https://platform.internal.test/internal/growth/runtimes/ava/run-shares?runtimeSlot=second');
    abort.abort();
    expect(init?.signal?.aborted).toBe(true);
  });
});
