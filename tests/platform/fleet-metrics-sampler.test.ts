import { MockAgent } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostdMetricsResponse } from '../../packages/contracts/src/hostd-api.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import {
  createFleetMetricsSampler,
  FLEET_HOST_SAMPLE_RETENTION_MS,
  FLEET_VM_SAMPLE_RETENTION_MS,
  startFleetMetricsWorker,
  sweepFleetRetention,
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

function metrics(vms: HostdMetricsResponse['vms'] = []): HostdMetricsResponse {
  return {
    host: { cpuPercent: 12.5, load1: 2, memTotalMiB: 262_144, memAvailableMiB: 150_000, poolFreeBytes: 10 * 1024 ** 3, thinPool: { dataPercent: 40, metadataPercent: 10 } },
    vms,
    truncated: false,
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
      db, hosts: createMetalHostsRepository(db.kysely), now: () => NOW, log: () => {},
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
      db, hosts: createMetalHostsRepository(db.kysely), log: () => {},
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
      db, hosts: createMetalHostsRepository(db.kysely), now: () => NOW, log,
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
      db, hosts: createMetalHostsRepository(db.kysely), now: () => NOW, log: () => {},
      clientFor: () => ({
        metrics: async () => { throw new HostdError('not_found'); },
        capacity: async () => ({ memoryAvailableMiB: 1000, poolFreeBytes: 5, thinPool: null, runningVms: 3, suspendedVms: 2 }),
      }),
    });
    expect(await sampler.tick()).toMatchObject({ sampled: 1 });
    expect(await db.executor.selectFrom('fleet_host_samples').selectAll().executeTakeFirst())
      .toMatchObject({ mem_available_mib: 1000, cpu_percent: null, running_vms: 0 });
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
  it('runs single-flight passes, sweeps on the first pass, and stops cleanly', async () => {
    const tick = vi.fn(async () => ({ hosts: 0, sampled: 0, failed: 0, vmRows: 0 }));
    const sweep = vi.fn(async () => ({ deleted: 0 }));
    const keys: number[] = [];
    const worker = startFleetMetricsWorker({
      sampler: { tick }, sweep, intervalMs: 10_000, log: () => {},
      singleton: async (key, run) => { keys.push(key); await run(); return true; },
    });
    await worker.drain();
    worker.stop();
    expect(tick).toHaveBeenCalledOnce();
    expect(sweep).toHaveBeenCalledOnce();
    expect(new Set(keys).size).toBe(2);
  });

  it('logs a failing pass instead of throwing', async () => {
    const log = vi.fn();
    const worker = startFleetMetricsWorker({
      sampler: { tick: async () => { throw new Error('boom'); } }, sweep: async () => ({}), intervalMs: 10_000, log,
      singleton: async (_key, run) => { await run(); return true; },
    });
    await worker.drain();
    worker.stop();
    expect(log).toHaveBeenCalledWith('fleet_metrics_pass_failed', { error: 'Error' });
  });
});
