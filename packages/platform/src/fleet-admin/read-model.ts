import { sql, type RawBuilder } from 'kysely';
import type {
  FleetHostSummary,
  FleetState,
  FleetVmListQuery,
  FleetVmSummary,
} from '@matrix-os/contracts/fleet-admin';
import type { PlatformDB } from '../db.js';
import { FleetAdminError } from './errors.js';
import { readDailyFundedSpend } from '../free-tier/funded-policy.js';
import { utcMonthStart } from '../ai-funded-metering-helpers.js';

/**
 * Spec 2731 §4 and §5.1 (ENG-623): the database side of the read API. Every
 * read is a fixed number of indexed queries with a hard row cap; nothing here
 * calls an external service.
 */

export const FLEET_HOST_STALE_AFTER_MS = 3 * 60_000;
export const FLEET_LIST_DEFAULT_LIMIT = 50;
const MAX_HOSTS = 256;
const MAX_HETZNER_GROUPS = 500;
const MAX_SERIES_POINTS = 500;

/**
 * SQL twin of `deriveFleetState` for `user_machines` aliased `m`. A suspended
 * metal runtime is sleeping only when its owner is on the free plan with no
 * active override, the same rule the metal sleeper uses.
 */
export function fleetStateSql(nowIso: string): RawBuilder<FleetState> {
  return sql<FleetState>`CASE
    WHEN m.status = 'running' THEN 'running'
    WHEN m.status = 'suspended' AND m.substrate = 'metal'
      AND EXISTS (SELECT 1 FROM billing_entitlements e WHERE e.clerk_user_id = m.clerk_user_id AND e.source = 'free')
      AND NOT EXISTS (SELECT 1 FROM billing_entitlement_overrides o WHERE o.clerk_user_id = m.clerk_user_id
        AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > ${nowIso}))
      THEN 'sleeping'
    WHEN m.status = 'suspended' THEN 'billing_suspended'
    WHEN m.status IN ('suspending', 'resuming', 'resizing', 'recovering') THEN 'transitioning'
    WHEN m.status IN ('provisioning', 'failed', 'stopped') THEN m.status
    ELSE 'other'
  END`;
}

const iso = (value: Date | string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

export async function readOverview(db: PlatformDB, now: Date) {
  const nowIso = now.toISOString();
  const stateRows = await sql<{ substrate: string; state: FleetState; count: string }>`
    SELECT m.substrate, ${fleetStateSql(nowIso)} AS state, count(*)::text AS count
    FROM user_machines m
    WHERE m.deleted_at IS NULL AND m.provisioning_class = 'customer'
    GROUP BY 1, 2
  `.execute(db.executor);
  const states = { metal: {} as Record<string, number>, vps: {} as Record<string, number> };
  for (const row of stateRows.rows) {
    if (row.substrate === 'metal' || row.substrate === 'vps') states[row.substrate][row.state] = Number(row.count);
  }
  const hetzner = await sql<{ server_type: string | null; location: string | null; state: FleetState; count: string }>`
    SELECT m.server_type, m.location, ${fleetStateSql(nowIso)} AS state, count(*)::text AS count
    FROM user_machines m
    WHERE m.deleted_at IS NULL AND m.substrate = 'vps' AND m.provisioning_class = 'customer'
    GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT ${MAX_HETZNER_GROUPS}
  `.execute(db.executor);
  const hosts = await listHostSummaries(db, now);
  const freeTier = await sql<{ owners: string; running: string; invites: string }>`
    SELECT
      (SELECT count(*) FROM billing_entitlements WHERE source = 'free')::text AS owners,
      (SELECT count(*) FROM user_machines m JOIN billing_entitlements e ON e.clerk_user_id = m.clerk_user_id
        WHERE e.source = 'free' AND m.substrate = 'metal' AND m.status = 'running' AND m.deleted_at IS NULL)::text AS running,
      (SELECT count(*) FROM free_tier_invites WHERE consumed_at IS NULL)::text AS invites
  `.execute(db.executor);
  const alerts = await sql<{ wake_failures: string; failed: string }>`
    SELECT
      (SELECT count(*) FROM user_machines WHERE deleted_at IS NULL AND wake_failures > 3)::text AS wake_failures,
      (SELECT count(*) FROM user_machines WHERE deleted_at IS NULL AND status = 'failed'
        AND failure_at IS NOT NULL AND failure_at > ${new Date(now.getTime() - 24 * 60 * 60_000).toISOString()})::text AS failed
  `.execute(db.executor);
  const free = freeTier.rows[0];
  const alert = alerts.rows[0];
  return {
    generatedAt: nowIso,
    states,
    hosts,
    hetzner: hetzner.rows.map((r) => ({
      serverType: r.server_type ?? 'unknown', location: r.location ?? 'unknown', state: r.state, count: Number(r.count),
    })),
    freeTier: { owners: Number(free?.owners ?? 0), running: Number(free?.running ?? 0), invitesPending: Number(free?.invites ?? 0) },
    alerts: {
      staleHosts: hosts.filter((h) => h.stale && h.status !== 'down').map((h) => h.id),
      wakeFailures: Number(alert?.wake_failures ?? 0),
      failedProvisions24h: Number(alert?.failed ?? 0),
    },
  };
}

export async function listHostSummaries(db: PlatformDB, now: Date, hostId?: string): Promise<FleetHostSummary[]> {
  const rows = await sql<Record<string, unknown>>`
    SELECT h.id, h.name, h.status, h.memory_capacity_mib, h.admission_ceiling_mib,
      s.sampled_at, s.cpu_percent, s.load1, s.mem_total_mib, s.mem_available_mib, s.pool_free_bytes,
      s.thin_data_percent, s.thin_meta_percent, s.running_vms, s.suspended_vms
    FROM metal_hosts h
    LEFT JOIN LATERAL (
      SELECT * FROM fleet_host_samples fs WHERE fs.metal_host_id = h.id ORDER BY fs.sampled_at DESC LIMIT 1
    ) s ON true
    WHERE ${hostId === undefined ? sql`true` : sql`h.id = ${hostId}`}
    ORDER BY h.name
    LIMIT ${MAX_HOSTS}
  `.execute(db.executor);
  return rows.rows.map((r) => {
    const sampledAt = iso(r.sampled_at as Date | null);
    return {
      id: String(r.id),
      name: String(r.name),
      status: r.status as FleetHostSummary['status'],
      memoryCapacityMib: Number(r.memory_capacity_mib),
      admissionCeilingMib: Number(r.admission_ceiling_mib),
      stale: sampledAt === null || now.getTime() - Date.parse(sampledAt) > FLEET_HOST_STALE_AFTER_MS,
      latest: sampledAt === null ? null : {
        sampledAt,
        cpuPercent: num(r.cpu_percent),
        load1: num(r.load1),
        memTotalMiB: num(r.mem_total_mib),
        memAvailableMiB: num(r.mem_available_mib),
        poolFreeBytes: num(r.pool_free_bytes),
        thinDataPercent: num(r.thin_data_percent),
        thinMetaPercent: num(r.thin_meta_percent),
        runningVms: Number(r.running_vms),
        suspendedVms: Number(r.suspended_vms),
      },
    };
  });
}

const RANGE_MS = { '1h': 60 * 60_000, '24h': 24 * 60 * 60_000, '14d': 14 * 24 * 60 * 60_000 } as const;

/** Host series, downsampled in SQL to at most 500 buckets. */
export async function readHostSeries(db: PlatformDB, hostId: string, range: keyof typeof RANGE_MS, now: Date) {
  const since = new Date(now.getTime() - RANGE_MS[range]);
  const bucketSeconds = Math.max(60, Math.ceil(RANGE_MS[range] / 1000 / MAX_SERIES_POINTS));
  const rows = await sql<{ at: Date; cpu: number | null; mem: number | null; running: number | null; suspended: number | null }>`
    SELECT to_timestamp(floor(extract(epoch FROM sampled_at) / ${bucketSeconds}) * ${bucketSeconds}) AS at,
      avg(cpu_percent)::float8 AS cpu, avg(mem_available_mib)::float8 AS mem,
      max(running_vms)::float8 AS running, max(suspended_vms)::float8 AS suspended
    FROM fleet_host_samples
    WHERE metal_host_id = ${hostId} AND sampled_at >= ${since}
    GROUP BY 1 ORDER BY 1 LIMIT ${MAX_SERIES_POINTS}
  `.execute(db.executor);
  return rows.rows.map((r) => ({
    at: iso(r.at)!, cpuPercent: num(r.cpu), memAvailableMiB: num(r.mem), runningVms: num(r.running), suspendedVms: num(r.suspended),
  }));
}

export async function readVmSeries(db: PlatformDB, machineId: string, now: Date) {
  const since = new Date(now.getTime() - RANGE_MS['24h']);
  const rows = await db.executor.selectFrom('fleet_vm_samples')
    .select(['sampled_at', 'actual_mib', 'available_mib', 'psi_some10'])
    .where('machine_id', '=', machineId).where('sampled_at', '>=', since)
    .orderBy('sampled_at').limit(MAX_SERIES_POINTS).execute();
  return rows.map((r) => ({
    at: iso(r.sampled_at)!, actualMiB: r.actual_mib, availableMiB: r.available_mib, psiSome10: r.psi_some10, cpuPercent: null,
  }));
}

// ---------------------------------------------------------------------------
// VM list and detail

interface Cursor { p: string; m: string }

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeCursor(value: string): Cursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null
      && typeof (parsed as Cursor).p === 'string' && (parsed as Cursor).p.length <= 64
      && typeof (parsed as Cursor).m === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test((parsed as Cursor).m)) {
      return { p: (parsed as Cursor).p, m: (parsed as Cursor).m };
    }
  } catch (err: unknown) {
    if (!(err instanceof SyntaxError)) throw err;
  }
  throw new FleetAdminError('invalid_request');
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** An exact `toISOString()` value that round-trips, so SQL can cast it safely. */
export function isIsoInstant(value: string): boolean {
  if (!ISO_INSTANT.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

type VmRow = Record<string, unknown>;

function vmSelect(nowIso: string) {
  return sql`
    m.machine_id, m.handle, m.clerk_user_id, u.email AS owner_email, e.plan_slug, m.substrate, m.metal_host_id,
    m.server_type, m.location, m.status, ${fleetStateSql(nowIso)} AS state, m.last_activity_at, m.awake_since,
    m.next_wake_at, m.wake_failures, m.provisioned_at, m.runtime_slot, m.provisioning_class, m.generation,
    m.image_version, m.failure_code, m.failure_at, m.idle_guard_at
  `;
}

function vmFrom() {
  return sql`
    FROM user_machines m
    LEFT JOIN users u ON u.clerk_id = m.clerk_user_id
    LEFT JOIN billing_entitlements e ON e.clerk_user_id = m.clerk_user_id
  `;
}

export function mapVmSummary(r: VmRow): FleetVmSummary {
  const substrate = r.substrate === 'metal' || r.substrate === 'container' ? r.substrate : 'vps';
  return {
    machineId: String(r.machine_id),
    handle: String(r.handle),
    ownerClerkUserId: String(r.clerk_user_id),
    ownerEmail: typeof r.owner_email === 'string' ? r.owner_email : null,
    plan: typeof r.plan_slug === 'string' ? r.plan_slug : null,
    substrate,
    hostId: typeof r.metal_host_id === 'string' ? r.metal_host_id : null,
    serverType: typeof r.server_type === 'string' ? r.server_type : null,
    location: typeof r.location === 'string' ? r.location : null,
    status: String(r.status),
    state: r.state as FleetState,
    lastActivityAt: iso(r.last_activity_at as Date | null),
    awakeSince: iso(r.awake_since as Date | null),
    nextWakeAt: iso(r.next_wake_at as Date | null),
    wakeFailures: Number(r.wake_failures ?? 0),
    provisionedAt: String(r.provisioned_at),
  };
}

/**
 * Keyset-paginated VM list. `q` matches a handle prefix, an exact machine id
 * or an exact Clerk id; `ownerIds` (from an email lookup) narrows to owners.
 */
export async function listVms(
  db: PlatformDB,
  query: FleetVmListQuery & { ownerIds?: readonly string[] },
  now: Date,
): Promise<{ vms: FleetVmSummary[]; nextCursor: string | null }> {
  const nowIso = now.toISOString();
  const limit = query.limit ?? FLEET_LIST_DEFAULT_LIMIT;
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const conditions = [sql`m.deleted_at IS NULL`, sql`m.provisioning_class = ${query.class ?? 'customer'}`];
  if (query.substrate) conditions.push(sql`m.substrate = ${query.substrate}`);
  if (query.hostId) conditions.push(sql`m.metal_host_id = ${query.hostId}`);
  if (query.plan) conditions.push(sql`e.plan_slug = ${query.plan}`);
  if (query.state) conditions.push(sql`${fleetStateSql(nowIso)} = ${query.state}`);
  if (query.ownerIds) {
    if (query.ownerIds.length === 0) return { vms: [], nextCursor: null };
    conditions.push(sql`m.clerk_user_id IN (${sql.join(query.ownerIds.map((id) => sql`${id}`))})`);
  } else if (query.q) {
    const prefix = query.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);
    conditions.push(sql`(m.handle LIKE ${`${prefix}%`} OR m.machine_id = ${query.q} OR m.clerk_user_id = ${query.q})`);
  }
  if (cursor) conditions.push(sql`(m.provisioned_at, m.machine_id) < (${cursor.p}, ${cursor.m})`);
  const rows = await sql<VmRow>`
    SELECT ${vmSelect(nowIso)} ${vmFrom()}
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY m.provisioned_at DESC, m.machine_id DESC
    LIMIT ${limit + 1}
  `.execute(db.executor);
  const page = rows.rows.slice(0, limit);
  const last = page.at(-1);
  return {
    vms: page.map(mapVmSummary),
    nextCursor: rows.rows.length > limit && last ? encodeCursor({ p: String(last.provisioned_at), m: String(last.machine_id) }) : null,
  };
}

export async function getVmRow(db: PlatformDB, machineId: string, now: Date): Promise<VmRow | null> {
  const rows = await sql<VmRow>`
    SELECT ${vmSelect(now.toISOString())}, m.hetzner_server_id, m.metal_vm_id ${vmFrom()}
    WHERE m.machine_id = ${machineId} AND m.deleted_at IS NULL
  `.execute(db.executor);
  return rows.rows[0] ?? null;
}

export function mapVmDetail(r: VmRow) {
  return {
    ...mapVmSummary(r),
    runtimeSlot: String(r.runtime_slot),
    provisioningClass: String(r.provisioning_class),
    generation: Number(r.generation),
    imageVersion: typeof r.image_version === 'string' ? r.image_version : null,
    failureCode: typeof r.failure_code === 'string' ? r.failure_code : null,
    failureAt: typeof r.failure_at === 'string' ? r.failure_at : null,
    idleGuardAt: iso(r.idle_guard_at as Date | null),
  };
}

/**
 * Funded AI usage for one runtime. Monthly counters reset only when another
 * operation advances the month, so a stored period older than the current
 * UTC month reads as zero, as checkout funding does. Today's free spend uses
 * the same status-aware rule as the free daily ceiling, scoped to the owner.
 */
export async function readUsage(db: PlatformDB, machineId: string, ownerId: string, now: Date) {
  const balance = await db.executor.selectFrom('ai_funded_runtime_balances')
    .select(['month_period_start', 'month_spent_microusd', 'month_reserved_microusd'])
    .where('machine_id', '=', machineId).executeTakeFirst();
  const current = balance !== undefined && balance.month_period_start >= utcMonthStart(now);
  return {
    monthSpentMicrousd: current ? Number(balance.month_spent_microusd) : 0,
    monthReservedMicrousd: current ? Number(balance.month_reserved_microusd) : 0,
    todayFreeSpentMicrousd: await readDailyFundedSpend(db.executor, now, ownerId),
  };
}

// ---------------------------------------------------------------------------
// Audit, grants and builds

export async function listActions(db: PlatformDB, query: {
  actor?: string; machineId?: string; status?: string; cursor?: string; limit?: number;
}) {
  const limit = query.limit ?? FLEET_LIST_DEFAULT_LIMIT;
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  // The action cursor's position is a timestamp cast in SQL: anything that is
  // not an exact ISO instant is a bad request, never a database error.
  if (cursor && !isIsoInstant(cursor.p)) throw new FleetAdminError('invalid_request');
  let q = db.executor.selectFrom('fleet_admin_actions').selectAll();
  if (query.actor) q = q.where('actor_clerk_user_id', '=', query.actor);
  if (query.machineId) q = q.where('target_id', '=', query.machineId);
  if (query.status) q = q.where('status', '=', query.status as never);
  if (cursor) q = q.where(sql<boolean>`(created_at, action_id) < (${cursor.p}::timestamptz, ${cursor.m})`);
  const rows = await q.orderBy('created_at', 'desc').orderBy('action_id', 'desc').limit(limit + 1).execute();
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    actions: page.map((r) => ({
      actionId: r.action_id,
      actorClerkUserId: r.actor_clerk_user_id,
      type: r.type,
      targetKind: r.target_kind,
      targetId: r.target_id,
      status: r.status,
      resultCode: r.result_code,
      reasonCode: r.reason_code,
      createdAt: iso(r.created_at)!,
      completedAt: iso(r.completed_at),
    })),
    nextCursor: rows.length > limit && last ? encodeCursor({ p: iso(last.created_at)!, m: last.action_id }) : null,
  };
}

export async function listGrants(db: PlatformDB) {
  const rows = await db.executor.selectFrom('fleet_admin_grants').selectAll()
    .where('revoked_at', 'is', null).orderBy('granted_at').limit(500).execute();
  return rows.map((r) => ({ clerkUserId: r.clerk_user_id, role: r.role, grantedBy: r.granted_by, grantedAt: iso(r.granted_at)! }));
}

export async function listAppBuilds(db: PlatformDB) {
  const rows = await db.executor.selectFrom('fleet_admin_app_builds').selectAll()
    .orderBy('approved_at', 'desc').limit(100).execute();
  return rows.map((r) => ({
    ownerClerkUserId: r.owner_clerk_user_id, appId: r.app_id, buildId: r.build_id,
    approvedBy: r.approved_by, approvedAt: iso(r.approved_at)!, revokedAt: iso(r.revoked_at),
  }));
}
