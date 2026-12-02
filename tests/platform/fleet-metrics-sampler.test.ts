import { MockAgent } from 'undici';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostdMetricsResponse } from '../../packages/contracts/src/hostd-api.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import {
  createFleetMetricsSampler,
  FLEET_HOST_SAMPLE_RETENTION_MS,
  FLEET_VM_SAMPLE_RETENTION_MS,
  startFleetMetricsWorker,
  sweepFleetRetention,
  startFleetRetentionWorker,
  FLEET_SAMPLER_LOCK_KEY,
  FLEET_SWEEPER_LOCK_KEY,
} from '../../packages/platform/src/fleet-admin/metrics-sampler.js';
import { createHostdClient, HostdError, HOSTD_METRICS_RESPONSE_LIMIT_BYTES } from '../../packages/platform/src/substrates/hostd-client.js';
import { createMetalHostsRepository, type MetalHost } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Spec 2731 §7.1 (ENG-623): metal performance sampling.
 * Faults detected: draining hosts dropping out of sampling; one failing host
 * aborting the pass; VM rows written every pass instead of every fifth;
 * hosts without GET /v1/metrics producing no sample; a busy host's maximal
 * answer rejected by the response limit; retention deleting too much or too
 * little; and a worker that keeps running after stop.
 */

const NOW = new Date('2026-12-01T10:00:30.000Z');
let db: PlatformDB;

async function host(id: string, status: 'active' | 'draining' | 'down') {
  return createMetalHostsRepository(db.kysely).upsert({
    id, name: id, apiUrl: `https://${id}.example.com`, ingressHost: `${id}.example.com`,
    status, memoryCapacityMib: 262_144, admissionCeilingMib: 200_000,
  });
}

function metrics(vms: HostdMetricsResponse['vms'] = [], counts?: { runningVms: number; suspendedVms: number }): HostdMetricsResponse {
  return {
    host: {
      cpuPercent: 12.5, load1: 2, memTotalMiB: 262_144, memAvailableMiB: 150_000, poolFreeBytes: 10 * 1024 ** 3,
      thinPool: { dataPercent: 40, metadataPercent: 10 },
      runningVms: counts?.runningVms ?? vms.filter((v) => v.state === 'running').length,
      suspendedVms: counts?.suspendedVms ?? vms.filter((v) => v.state === 'suspended').length,
    },
    vms,
    truncated: counts !== undefined,
  };
}

const vm = (id: string, machineId: string, state: 'running' | 'suspended') => ({
  id, machineId, state, actualMiB: state === 'running' ? 4096 : null, availableMiB: state === 'running' ? 1000 : null,
  psiSome10: state === 'running' ? 0.5 : null, sampledAt: state === 'running' ? NOW.toISOString() : null,
});

beforeEach(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); });
afterEach(async () => { await destroyTestPlatformDb(db); });

describe('fleet metrics sampler', () => {
  it('samples active and draining hosts, skips down hosts, and writes VM rows on the first pass', async () => {
    await host('host-a', 'active');
    await host('host-b', 'draining');
    await host('host-c', 'down');
    const called: string[] = [];
    const sampler = createFleetMetricsSampler({
      db, hosts: createMetalHostsRepository, now: () => NOW, log: () => {},
      clientFor: (h: MetalHost) => ({
        metrics: async () => { called.push(h.id); return metrics([vm('vm_aaaaaaaaaaaaaaaaaaaaaaaa', `m-${h.id}`, 'running'), vm('vm_bbbbbbbbbbbbbbbbbbbbbbbb', `s-${h.id}`, 'suspended')]); },
        capacity: async () => { throw new Error('unused'); },
      }),
    });
    expect(await sampler.tick()).toEqual({ hosts: 2, sampled: 2, failed: 0, vmRows: 4 });
    expect(called.sort()).toEqual(['host-a', 'host-b']);
    const rows = await db.executor.selectFrom('fleet_host_samples').selectAll().orderBy('metal_host_id').execute();
    expect(rows.map((r) => [r.metal_host_id, r.running_vms, r.suspended_vms])).toEqual([['host-a', 1, 1], ['host-b', 1, 1]]);
    expect(rows[0]!.sampled_at.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    const vms = await db.executor.selectFrom('fleet_vm_samples').selectAll().where('machine_id', '=', 'm-host-a').execute();
    expect(vms).toEqual([expect.objectContaining({ state: 'running', actual_mib: 4096, available_mib: 1000 })]);
  });

  it('writes VM rows only every fifth pass', async () => {
    await host('host-a', 'active');
    let minute = 0;
    const sampler = createFleetMetricsSampler({
      db, hosts: createMetalHostsRepository, log: () => {},
      now: () => new Date(NOW.getTime() + 60_000 * minute++),
      clientFor: () => ({ metrics: async () => metrics([vm('vm_aaaaaaaaaaaaaaaaaaaaaaaa', 'm1', 'running')]), capacity: async () => { throw new Error('unused'); } }),
    });
    const counts = [];
    for (let i = 0; i < 6; i += 1) counts.push((await sampler.tick()).vmRows);
    expect(counts).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it('keeps sampling other hosts when one fails', async () => {
    await host('host-a', 'active');
    await host('host-b', 'active');
    const log = vi.fn();
    const sampler = createFleetMetricsSampler({
      db, hosts: createMetalHostsRepository, now: () => NOW, log,
      clientFor: (h: MetalHost) => ({
        metrics: async () => { if (h.id === 'host-a') throw new HostdError('timeout'); return metrics(); },
        capacity: async () => { throw new Error('unused'); },
      }),
    });
    expect(await sampler.tick()).toMatchObject({ sampled: 1, failed: 1 });
    expect(log).toHaveBeenCalledWith('fleet_sampler_host_failed', { hostId: 'host-a', code: 'timeout' });
  });

  it('falls back to a capacity-only sample on hosts without the metrics endpoint', async () => {
    await host('host-a', 'active');
    const sampler = createFleetMetricsSampler({
      db, hosts: createMetalHostsRepository, now: () => NOW, log: () => {},
      clientFor: () => ({
        metrics: async () => { throw new HostdError('not_found'); },
        capacity: async () => ({ memoryAvailableMiB: 1000, poolFreeBytes: 5, thinPool: null, runningVms: 3, suspendedVms: 2 }),
      }),
    });
    expect(await sampler.tick()).toMatchObject({ sampled: 1 });
    expect(await db.executor.selectFrom('fleet_host_samples').selectAll().executeTakeFirst())
      .toMatchObject({ mem_available_mib: 1000, cpu_percent: null, running_vms: 3, suspended_vms: 2 });
  });
});

describe('fleet metrics sampler edge cases', () => {
  it('uses host-wide counts when the VM list is truncated', async () => {
    await host('host-a', 'active');
    const sampler = createFleetMetricsSampler({
      db, hosts: createMetalHostsRepository, now: () => NOW, log: () => {},
      clientFor: () => ({ metrics: async () => metrics([vm('vm_aaaaaaaaaaaaaaaaaaaaaaaa', 'm1', 'running')], { runningVms: 600, suspendedVms: 40 }), capacity: async () => { throw new Error('unused'); } }),
    });
    await sampler.tick();
    expect(await db.executor.selectFrom('fleet_host_samples').select(['running_vms', 'suspended_vms']).executeTakeFirst())
      .toEqual({ running_vms: 600, suspended_vms: 40 });
  });

  it('stores a stale VM reading as unknown instead of as a current measurement', async () => {
    await host('host-a', 'active');
    const stale = { ...vm('vm_aaaaaaaaaaaaaaaaaaaaaaaa', 'm-stale', 'running'), sampledAt: new Date(NOW.getTime() - 10 * 60_000).toISOString() };
    const sampler = createFleetMetricsSampler({
      db, hosts: createMetalHostsRepository, now: () => NOW, log: () => {},
      clientFor: () => ({ metrics: async () => metrics([stale, vm('vm_bbbbbbbbbbbbbbbbbbbbbbbb', 'm-fresh', 'running')]), capacity: async () => { throw new Error('unused'); } }),
    });
    await sampler.tick();
    const rows = await db.executor.selectFrom('fleet_vm_samples').select(['machine_id', 'actual_mib', 'psi_some10']).orderBy('machine_id').execute();
    expect(rows).toEqual([
      { machine_id: 'm-fresh', actual_mib: 4096, psi_some10: 0.5 },
      { machine_id: 'm-stale', actual_mib: null, psi_some10: null },
    ]);
  });

  it('starts the next pass where a budget-cut pass stopped, so later hosts are not starved', async () => {
    for (const id of ['host-a', 'host-b', 'host-c', 'host-d']) await host(id, 'active');
    const seen: string[][] = [];
    let current: string[] = [];
    let minute = 0;
    const sampler = createFleetMetricsSampler({
      db, hosts: createMetalHostsRepository, log: () => {}, concurrency: 1, passBudgetMs: 60,
      now: () => new Date(NOW.getTime() + 60_000 * minute),
      clientFor: (h: MetalHost) => ({
        metrics: async (signal?: AbortSignal) => {
          current.push(h.id);
          // host-a and host-b hang until the pass budget ends.
          if (h.id === 'host-a' || h.id === 'host-b') {
            await new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new HostdError('timeout')), { once: true }));
          }
          return metrics();
        },
        capacity: async () => { throw new Error('unused'); },
      }),
    });
    for (let i = 0; i < 2; i += 1) { current = []; await sampler.tick(); seen.push(current); minute += 1; }
    expect(seen[0]).toEqual(['host-a']);
    expect(seen[1]![0]).toBe('host-b');
  });
});

describe('VM history under budget-cut passes', () => {
  it('gives every host VM rows even when passes rotate through the fleet', async () => {
    for (const id of ['host-a', 'host-b', 'host-c', 'host-d', 'host-e']) await host(id, 'active');
    let minute = 0;
    // One host per pass: the budget only fits one before the pass ends.
    const sampler = createFleetMetricsSampler({
      // The budget also covers the host list and the sample write, so leave them room.
      db, hosts: createMetalHostsRepository, log: () => {}, concurrency: 1, passBudgetMs: 400,
      now: () => new Date(NOW.getTime() + 60_000 * minute),
      clientFor: (h: MetalHost) => ({
        metrics: async (signal?: AbortSignal) => {
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (signal?.aborted) throw new HostdError('timeout');
          return metrics([vm('vm_aaaaaaaaaaaaaaaaaaaaaaaa', `m-${h.id}`, 'running')]);
        },
        capacity: async () => { throw new Error('unused'); },
      }),
    });
    for (let i = 0; i < 10; i += 1) { await sampler.tick(); minute += 1; }
    const hosts = await db.executor.selectFrom('fleet_vm_samples').select('metal_host_id').distinct().execute();
    expect(hosts.map((h) => h.metal_host_id).sort()).toEqual(['host-a', 'host-b', 'host-c', 'host-d', 'host-e']);
  });
});

describe('hostd metrics client', () => {
  it('accepts the largest allowed metrics answer', async () => {
    const vms = Array.from({ length: 512 }, (_, i) => ({
      id: `vm_${i.toString(16).padStart(24, '0')}`, machineId: 'm'.repeat(128), state: 'running',
      actualMiB: 131_072, availableMiB: 131_071, psiSome10: 99.99, sampledAt: '2026-12-01T10:00:00.000Z',
    }));
    const body = JSON.stringify({ ...metrics(), vms });
    expect(Buffer.byteLength(body)).toBeGreaterThan(64 * 1024);
    expect(Buffer.byteLength(body)).toBeLessThan(HOSTD_METRICS_RESPONSE_LIMIT_BYTES);
    const client = createHostdClient({ id: 'host-a', apiUrl: 'https://host-a.example.com' }, 't'.repeat(40), {
      dispatcher: mockDispatcher(body),
    });
    const result = await client.metrics(AbortSignal.timeout(5000));
    expect(result.vms).toHaveLength(512);
  });
});

function mockDispatcher(body: string) {
  const agent = new MockAgent();
  agent.disableNetConnect();
  agent.get('https://host-a.example.com').intercept({ path: '/v1/metrics', method: 'GET' })
    .reply(200, body, { headers: { 'content-type': 'application/json' } });
  return agent;
}

describe('fleet retention sweep', () => {
  it('deletes only rows past their retention window', async () => {
    await host('host-a', 'active');
    const sample = (at: Date) => ({ metal_host_id: 'host-a', sampled_at: at, cpu_percent: null, load1: null, mem_total_mib: null, mem_available_mib: null, pool_free_bytes: null, thin_data_percent: null, thin_meta_percent: null, running_vms: 0, suspended_vms: 0 });
    await db.executor.insertInto('fleet_host_samples').values([
      sample(new Date(NOW.getTime() - FLEET_HOST_SAMPLE_RETENTION_MS - 60_000)),
      sample(new Date(NOW.getTime() - FLEET_HOST_SAMPLE_RETENTION_MS + 60_000)),
    ]).execute();
    const vmRow = (at: Date) => ({ machine_id: 'm1', metal_host_id: 'host-a', sampled_at: at, state: 'running', actual_mib: 1, available_mib: 1, psi_some10: 0 });
    await db.executor.insertInto('fleet_vm_samples').values([
      vmRow(new Date(NOW.getTime() - FLEET_VM_SAMPLE_RETENTION_MS - 60_000)),
      vmRow(new Date(NOW.getTime() - FLEET_VM_SAMPLE_RETENTION_MS + 60_000)),
    ]).execute();
    expect(await sweepFleetRetention(db, NOW)).toEqual({ deleted: 2 });
    expect(await db.executor.selectFrom('fleet_host_samples').select('sampled_at').execute()).toHaveLength(1);
    expect(await db.executor.selectFrom('fleet_vm_samples').select('sampled_at').execute()).toHaveLength(1);
  });
});

describe('fleet metrics worker', () => {
  it('runs single-flight sampling passes and stops cleanly', async () => {
    const tick = vi.fn(async () => ({ hosts: 0, sampled: 0, failed: 0, vmRows: 0 }));
    const keys: number[] = [];
    const worker = startFleetMetricsWorker({
      sampler: { tick }, intervalMs: 10_000, log: () => {},
      singleton: async (key, run) => { keys.push(key); await run(); return true; },
    });
    await worker.drain();
    worker.stop();
    expect(tick).toHaveBeenCalledOnce();
    expect(keys).toEqual([FLEET_SAMPLER_LOCK_KEY]);
  });

  it('runs retention on its own worker, independent of metal sampling', async () => {
    vi.useFakeTimers();
    try {
      const sweep = vi.fn(async () => ({ deleted: 0 }));
      const keys: number[] = [];
      const worker = startFleetRetentionWorker({
        sweep, intervalMs: 1_000, log: () => {},
        singleton: async (key, run) => { keys.push(key); await run(); return true; },
      });
      await worker.drain();
      await vi.advanceTimersByTimeAsync(1_000);
      await worker.drain();
      worker.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sweep).toHaveBeenCalledTimes(2);
      expect(new Set(keys)).toEqual(new Set([FLEET_SWEEPER_LOCK_KEY]));
    } finally { vi.useRealTimers(); }
  });

  it('starts passes one interval apart, start to start', async () => {
    vi.useFakeTimers();
    try {
      let clock = 0;
      const starts: number[] = [];
      const worker = startFleetMetricsWorker({
        sampler: { tick: async () => { starts.push(clock); clock += 30_000; await Promise.resolve(); return { hosts: 0, sampled: 0, failed: 0, vmRows: 0 }; } },
        intervalMs: 60_000, log: () => {}, now: () => clock,
        singleton: async (_key, run) => { await run(); return true; },
      });
      await worker.drain();
      // The 30 s pass leaves 30 s until the next start, not a full minute.
      clock = 60_000;
      await vi.advanceTimersByTimeAsync(30_000);
      await worker.drain();
      worker.stop();
      expect(starts).toEqual([0, 60_000]);
    } finally { vi.useRealTimers(); }
  });

  it('logs a failing pass instead of throwing', async () => {
    const log = vi.fn();
    const worker = startFleetMetricsWorker({
      sampler: { tick: async () => { throw new Error('boom'); } }, intervalMs: 10_000, log,
      singleton: async (_key, run) => { await run(); return true; },
    });
    await worker.drain();
    worker.stop();
    expect(log).toHaveBeenCalledWith('fleet_metrics_pass_failed', { error: 'Error' });
  });
});

describe('sampler database budget (Codex P1)', () => {
  it('settles within the pass budget when the database never hands out a connection', async () => {
    const stuck = { transaction: () => new Promise<never>(() => {}) } as unknown as PlatformDB;
    const sampler = createFleetMetricsSampler({
      db: stuck, hosts: createMetalHostsRepository, log: () => {}, passBudgetMs: 100,
      clientFor: () => ({ metrics: async () => metrics(), capacity: async () => { throw new Error('unused'); } }),
    });
    const started = Date.now();
    await expect(sampler.tick()).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('bounds every sampler statement by the remaining pass budget', async () => {
    await host('host-a', 'active');
    const seen: string[] = [];
    const sampler = createFleetMetricsSampler({
      db, log: () => {}, passBudgetMs: 5_000, now: () => NOW,
      hosts: (kysely) => ({
        async listSampleable() {
          const row = await sql<{ t: string }>`SELECT setting AS t FROM pg_settings WHERE name = 'statement_timeout'`.execute(kysely);
          seen.push(row.rows[0]!.t);
          return createMetalHostsRepository(kysely).listSampleable();
        },
      }),
      clientFor: () => ({ metrics: async () => metrics(), capacity: async () => { throw new Error('unused'); } }),
    });
    await sampler.tick();
    expect(seen).toHaveLength(1);
    const ms = Number(seen[0]);
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(5_000);
  });
});
