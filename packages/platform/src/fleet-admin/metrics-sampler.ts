import { sql, type Kysely } from 'kysely';
import type { HostdMetricsResponse } from '@matrix-os/contracts';
import type { PlatformDatabase, PlatformDB } from '../db.js';
import { HostdError, type HostdClient } from '../substrates/hostd-client.js';
import type { MetalHost, MetalHostsRepository } from '../substrates/metal-hosts-repository.js';

/**
 * Spec 2731 §7.1 (ENG-623): samples metal host and VM performance into
 * Postgres so the fleet overview reads only the database. One pass per
 * interval, single-flight across platform instances. A host that fails is
 * skipped and shows as stale; hosts that predate GET /v1/metrics fall back to
 * capacity-only samples.
 */

export const FLEET_SAMPLE_INTERVAL_MS = 60_000;
/** VM rows are written for each host at most this often. */
export const FLEET_VM_SAMPLE_INTERVAL_MS = 5 * 60_000;
export const FLEET_SAMPLE_CONCURRENCY = 4;
export const FLEET_SAMPLE_PASS_BUDGET_MS = 30_000;
export const FLEET_HOST_SAMPLE_RETENTION_MS = 14 * 24 * 60 * 60_000;
export const FLEET_VM_SAMPLE_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const FLEET_DETAIL_VIEW_RETENTION_MS = 90 * 24 * 60 * 60_000;
export const FLEET_SWEEP_BATCH = 5_000;
export const FLEET_SWEEP_MAX_BATCHES = 20;
/** A VM reading older than this (hostd samples every 5 s) is stored as unknown. */
export const FLEET_VM_SAMPLE_FRESH_MS = 2 * 60_000;
export const FLEET_SAMPLER_LOCK_KEY = 2_731_623_001;
export const FLEET_SWEEPER_LOCK_KEY = 2_731_623_002;

type Log = (event: string, fields: Record<string, unknown>) => void;

export interface FleetMetricsSamplerDeps {
  db: PlatformDB;
  /** Builds the host reader on the given executor, so its query runs inside a budgeted transaction. */
  hosts: (executor: Kysely<PlatformDatabase>) => Pick<MetalHostsRepository, 'listSampleable'>;
  clientFor: (host: MetalHost) => Pick<HostdClient, 'metrics' | 'capacity'>;
  now?: () => Date;
  log?: Log;
  concurrency?: number;
  passBudgetMs?: number;
}

export interface FleetSamplePassResult {
  hosts: number;
  sampled: number;
  failed: number;
  vmRows: number;
}

/** The pass ran out of its time budget before the database answered. */
export class FleetSampleBudgetError extends Error {
  constructor() {
    super('fleet sample pass budget exhausted');
    this.name = 'FleetSampleBudgetError';
  }
}

function minuteFloor(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 60_000) * 60_000);
}

const errorName = (error: unknown) => (error instanceof HostdError ? error.code : error instanceof Error ? error.name : 'unknown');

export function createFleetMetricsSampler(deps: FleetMetricsSamplerDeps) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((event, fields) => console.warn(JSON.stringify({ event, ...fields })));
  const concurrency = Math.max(1, deps.concurrency ?? FLEET_SAMPLE_CONCURRENCY);
  const passBudgetMs = deps.passBudgetMs ?? FLEET_SAMPLE_PASS_BUDGET_MS;
  // When each host last got VM rows. Per host, so budget-cut passes that
  // rotate through the fleet still give every host VM history. Bounded by the
  // host list: hosts no longer listed are dropped each pass.
  const lastVmRowsAt = new Map<string, number>();
  // Where the previous pass stopped. Each pass starts there, so unreachable
  // hosts early in name order cannot starve later hosts of every pass budget.
  let cursor = 0;

  async function readHost(host: MetalHost, signal: AbortSignal): Promise<HostdMetricsResponse> {
    const client = deps.clientFor(host);
    try {
      return await client.metrics(signal);
    } catch (error: unknown) {
      // Hosts that predate the metrics endpoint still report capacity.
      if (!(error instanceof HostdError && error.code === 'not_found')) throw error;
      const capacity = await client.capacity(signal);
      return {
        host: {
          cpuPercent: null, load1: null, memTotalMiB: null,
          memAvailableMiB: capacity.memoryAvailableMiB,
          poolFreeBytes: capacity.poolFreeBytes,
          thinPool: capacity.thinPool ?? null,
          runningVms: capacity.runningVms,
          suspendedVms: capacity.suspendedVms,
        },
        vms: [],
        truncated: false,
      };
    }
  }

  async function sampleHost(host: MetalHost, sampledAt: Date, withVms: boolean, signal: AbortSignal, deadline: number): Promise<number> {
    const metrics = await readHost(host, signal);
    // Host-wide counts come from hostd, so a truncated VM list never undercounts.
    const running = metrics.host.runningVms;
    const suspended = metrics.host.suspendedVms;
    const intOrNull = (value: number | null) => (value === null ? null : Math.round(value));
    const vmRows = withVms
      ? metrics.vms.filter((vm) => vm.machineId.length > 0).map((vm) => {
        // hostd keeps a VM's last good reading; one older than the freshness
        // window is not a current measurement, so it is stored as unknown.
        const at = vm.sampledAt === null ? Number.NaN : Date.parse(vm.sampledAt);
        const fresh = Number.isFinite(at) && sampledAt.getTime() - at <= FLEET_VM_SAMPLE_FRESH_MS
          && at - sampledAt.getTime() <= FLEET_VM_SAMPLE_FRESH_MS;
        return {
          machine_id: vm.machineId,
          metal_host_id: host.id,
          sampled_at: sampledAt,
          state: vm.state,
          actual_mib: fresh ? intOrNull(vm.actualMiB) : null,
          available_mib: fresh ? intOrNull(vm.availableMiB) : null,
          psi_some10: fresh ? vm.psiSome10 : null,
        };
      })
      : [];
    await withinBudget(deadline, async (trx) => {
      await trx.executor.insertInto('fleet_host_samples').values({
        metal_host_id: host.id,
        sampled_at: sampledAt,
        cpu_percent: metrics.host.cpuPercent,
        load1: metrics.host.load1,
        mem_total_mib: intOrNull(metrics.host.memTotalMiB),
        mem_available_mib: intOrNull(metrics.host.memAvailableMiB),
        pool_free_bytes: Math.round(metrics.host.poolFreeBytes),
        thin_data_percent: metrics.host.thinPool?.dataPercent ?? null,
        thin_meta_percent: metrics.host.thinPool?.metadataPercent ?? null,
        running_vms: running,
        suspended_vms: suspended,
      }).onConflict((oc) => oc.columns(['metal_host_id', 'sampled_at']).doNothing()).execute();
      if (vmRows.length > 0) {
        await trx.executor.insertInto('fleet_vm_samples').values(vmRows)
          .onConflict((oc) => oc.columns(['machine_id', 'sampled_at']).doNothing()).execute();
      }
    });
    if (metrics.truncated) log('fleet_sampler_host_truncated', { hostId: host.id });
    return vmRows.length;
  }

  /**
   * Runs database work inside the remaining pass budget (Codex review): the
   * wait for a connection is bounded by a timer, and every statement and lock
   * wait inside is bounded by Postgres `statement_timeout`/`lock_timeout` set
   * for this transaction only. Work that gets a connection after the deadline
   * does nothing and rolls back. So a stuck statement can never keep the pass,
   * and the cluster singleton lock it runs under, past its budget.
   */
  async function withinBudget<T>(deadline: number, work: (trx: PlatformDB) => Promise<T>): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new FleetSampleBudgetError();
    const run = deps.db.transaction(async (trx) => {
      const left = Math.ceil(deadline - Date.now());
      if (left <= 0) throw new FleetSampleBudgetError();
      await sql`SELECT set_config('statement_timeout', ${`${left}ms`}, true), set_config('lock_timeout', ${`${left}ms`}, true)`
        .execute(trx.executor);
      return work(trx);
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new FleetSampleBudgetError()), remaining);
    });
    try {
      return await Promise.race([run, late]);
    } finally {
      clearTimeout(timer);
      // A transaction that settles after the race was lost is already bounded; record, never throw.
      run.catch((err: unknown) => {
        if (!(err instanceof FleetSampleBudgetError)) log('fleet_sampler_db_failed', { error: err instanceof Error ? err.name : 'unknown' });
      });
    }
  }

  return {
    async tick(signal?: AbortSignal): Promise<FleetSamplePassResult> {
      const deadline = Date.now() + passBudgetMs;
      const passSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(passBudgetMs)]) : AbortSignal.timeout(passBudgetMs);
      const sampledAt = minuteFloor(now());
      const listed = await withinBudget(deadline, (trx) => deps.hosts(trx.kysely).listSampleable());
      const listedIds = new Set(listed.map((h) => h.id));
      for (const id of lastVmRowsAt.keys()) if (!listedIds.has(id)) lastVmRowsAt.delete(id);
      const vmDue = (hostId: string) => {
        const last = lastVmRowsAt.get(hostId);
        return last === undefined || sampledAt.getTime() - last >= FLEET_VM_SAMPLE_INTERVAL_MS;
      };
      const start = listed.length === 0 ? 0 : cursor % listed.length;
      const hosts = [...listed.slice(start), ...listed.slice(0, start)];
      const result: FleetSamplePassResult = { hosts: hosts.length, sampled: 0, failed: 0, vmRows: 0 };
      let next = 0;
      const worker = async () => {
        while (next < hosts.length && !passSignal.aborted) {
          const host = hosts[next]!;
          next += 1;
          cursor = start + next;
          try {
            // Await first: `x += await y` reads x before the await and loses concurrent adds.
            const withVms = vmDue(host.id);
            const rows = await sampleHost(host, sampledAt, withVms, passSignal, deadline);
            if (withVms) lastVmRowsAt.set(host.id, sampledAt.getTime());
            result.vmRows += rows;
            result.sampled += 1;
          } catch (error: unknown) {
            result.failed += 1;
            log('fleet_sampler_host_failed', { hostId: host.id, code: errorName(error) });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, hosts.length) }, worker));
      return result;
    },
  };
}

export type FleetMetricsSampler = ReturnType<typeof createFleetMetricsSampler>;

/**
 * Retention: deletes expired samples and PII access-log rows in bounded
 * batches so one sweep never holds a long lock or a huge transaction.
 */
export async function sweepFleetRetention(db: PlatformDB, now: Date): Promise<{ deleted: number }> {
  let deleted = 0;
  const targets = [
    { table: 'fleet_host_samples', column: 'sampled_at', before: new Date(now.getTime() - FLEET_HOST_SAMPLE_RETENTION_MS) },
    { table: 'fleet_vm_samples', column: 'sampled_at', before: new Date(now.getTime() - FLEET_VM_SAMPLE_RETENTION_MS) },
    { table: 'fleet_admin_detail_views', column: 'at', before: new Date(now.getTime() - FLEET_DETAIL_VIEW_RETENTION_MS) },
  ] as const;
  for (const target of targets) {
    for (let batch = 0; batch < FLEET_SWEEP_MAX_BATCHES; batch += 1) {
      const result = await sql<{ one: number }>`
        DELETE FROM ${sql.table(target.table)}
        WHERE ctid IN (
          SELECT ctid FROM ${sql.table(target.table)}
          WHERE ${sql.ref(target.column)} < ${target.before}
          LIMIT ${FLEET_SWEEP_BATCH}
        )
        RETURNING 1 AS one
      `.execute(db.executor);
      const count = result.rows.length;
      deleted += count;
      if (count < FLEET_SWEEP_BATCH) break;
    }
  }
  return { deleted };
}

export interface FleetMetricsWorker {
  stop(): void;
  drain(): Promise<void>;
}

/**
 * Runs the sampler every interval, single-flight across instances. Errors are
 * logged, never thrown, and stop() aborts an in-flight pass. Retention runs
 * separately (startFleetRetentionWorker) so it does not depend on metal.
 */
export function startFleetMetricsWorker(input: {
  sampler: Pick<FleetMetricsSampler, 'tick'>;
  singleton: (key: number, run: () => Promise<void>) => Promise<boolean>;
  intervalMs?: number;
  log?: Log;
  now?: () => number;
}): FleetMetricsWorker {
  const intervalMs = input.intervalMs ?? FLEET_SAMPLE_INTERVAL_MS;
  const now = input.now ?? Date.now;
  const log = input.log ?? ((event, fields) => console.warn(JSON.stringify({ event, ...fields })));
  const stopper = new AbortController();
  let inFlight: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;

  const runPass = async () => {
    try {
      await input.singleton(FLEET_SAMPLER_LOCK_KEY, async () => { await input.sampler.tick(stopper.signal); });
    } catch (error: unknown) {
      log('fleet_metrics_pass_failed', { error: error instanceof Error ? error.name : 'unknown' });
    }
  };

  // Passes start one interval apart (start to start), never overlapping: a
  // slow pass delays only the next start, not every later one.
  let startedAt = now();
  const schedule = () => {
    if (stopper.signal.aborted) return;
    timer = setTimeout(() => {
      startedAt = now();
      inFlight = runPass().finally(schedule);
    }, Math.max(0, intervalMs - (now() - startedAt)));
    timer.unref?.();
  };
  inFlight = runPass().finally(schedule);

  return {
    stop() {
      stopper.abort();
      if (timer) clearTimeout(timer);
    },
    drain: () => inFlight,
  };
}

export const FLEET_RETENTION_INTERVAL_MS = 10 * 60_000;

/**
 * Retention for every fleet admin table with a promised lifetime (samples and
 * the PII access log), on the general worker role, independent of metal.
 * Single-flight across instances; errors are logged; stop() ends it.
 */
export function startFleetRetentionWorker(input: {
  sweep: () => Promise<unknown>;
  singleton: (key: number, run: () => Promise<void>) => Promise<boolean>;
  intervalMs?: number;
  log?: Log;
}): FleetMetricsWorker {
  const log = input.log ?? ((event, fields) => console.warn(JSON.stringify({ event, ...fields })));
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  const pass = async () => {
    if (stopped) return;
    try {
      await input.singleton(FLEET_SWEEPER_LOCK_KEY, async () => { await input.sweep(); });
    } catch (error: unknown) {
      log('fleet_retention_pass_failed', { error: error instanceof Error ? error.name : 'unknown' });
    }
  };
  inFlight = pass();
  const timer = setInterval(() => { inFlight = inFlight.then(pass); }, input.intervalMs ?? FLEET_RETENTION_INTERVAL_MS);
  timer.unref?.();
  return {
    stop() { stopped = true; clearInterval(timer); },
    drain: () => inFlight,
  };
}
