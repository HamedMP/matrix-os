import { Hono, type Context, type Env } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { sql } from 'kysely';
import { z } from 'zod/v4';
import type { PlatformDB } from '../db.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import { METAL_VM_SHAPES } from '../substrates/metal-build-contract.js';
import type { MetalHostsRepository } from '../substrates/metal-hosts-repository.js';
import type { FreeTierConfig } from './config.js';
import { readFreeTierCapacity } from './invites.js';

/**
 * Read-only free capacity summary for the operator's capacity monitor
 * (ENG-735). It answers counts and host memory figures only, never owner
 * identifiers, behind a dedicated read token
 * (`MATRIX_FREE_TIER_CAPACITY_MONITOR_TOKEN`) that grants nothing else: the
 * platform operator secret and database credentials never leave the platform.
 *
 * Committed memory is each live metal VM's floor (its boot memory: what it
 * holds even when idle) on that host: every state but failed and deleted
 * counts, including a VM stuck mid-transition (suspending, resuming). When committed memory across the
 * active hosts reaches `SECOND_HOST_THRESHOLD` of their admission ceilings,
 * another host is recommended.
 */

export const SECOND_HOST_THRESHOLD = 0.7;
const MIN_TOKEN_LENGTH = 32;
// Every state whose VM may hold memory: all but failed and deleted (suspending, resuming, recovering, resizing included).
const RELEASED_STATUSES = ['failed', 'deleted'] as const;
const EmptyQuerySchema = z.strictObject({});

export interface FreeCapacityHost {
  name: string;
  status: string;
  memoryCapacityMib: number;
  admissionCeilingMib: number;
  committedMib: number;
}

export interface FreeCapacitySummary {
  maxRuntimes: number;
  /** Free owners holding or acquiring a free computer: what `maxRuntimes` caps. */
  countedOwners: number;
  /** Customer metal VMs (free or paid) by state; previews are reported apart. */
  running: number;
  suspended: number;
  previewsRunning: number;
  hosts: FreeCapacityHost[];
  committedMib: number;
  admissionCeilingMib: number;
  secondHostThreshold: number;
  secondHostRecommended: boolean;
}

export async function readFreeCapacitySummary(db: PlatformDB, input: {
  config: FreeTierConfig;
  hosts: Pick<MetalHostsRepository, 'listActive'>;
  now: Date;
}): Promise<FreeCapacitySummary> {
  const capacity = await readFreeTierCapacity(db, input.config, input.now);
  const states = await db.executor.selectFrom('user_machines')
    .select([
      sql<string>`count(*) filter (where provisioning_class = 'customer' and status = 'running')`.as('running'),
      sql<string>`count(*) filter (where provisioning_class = 'customer' and status = 'suspended')`.as('suspended'),
      sql<string>`count(*) filter (where provisioning_class = 'preview' and status = 'running')`.as('previews'),
    ])
    .where('substrate', '=', 'metal')
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
  const committedRows = await db.executor.selectFrom('user_machines')
    .select([
      'metal_host_id',
      sql<string>`coalesce(sum(case when provisioning_class = 'preview'
        then ${METAL_VM_SHAPES.preview.bootMiB}::bigint else ${METAL_VM_SHAPES.free.bootMiB}::bigint end), 0)`.as('mib'),
    ])
    .where('substrate', '=', 'metal')
    .where('deleted_at', 'is', null)
    .where('status', 'not in', RELEASED_STATUSES)
    .groupBy('metal_host_id')
    .execute();
  const committedByHost = new Map(committedRows.map((row) => [row.metal_host_id, Number(row.mib)]));
  const hosts = (await input.hosts.listActive()).map((host) => ({
    name: host.name,
    status: host.status,
    memoryCapacityMib: host.memoryCapacityMib,
    admissionCeilingMib: host.admissionCeilingMib,
    committedMib: committedByHost.get(host.id) ?? 0,
  }));
  const committedMib = hosts.reduce((total, host) => total + host.committedMib, 0);
  const admissionCeilingMib = hosts.reduce((total, host) => total + host.admissionCeilingMib, 0);
  return {
    maxRuntimes: capacity.maxRuntimes,
    countedOwners: capacity.runtimes,
    running: Number(states.running),
    suspended: Number(states.suspended),
    previewsRunning: Number(states.previews),
    hosts,
    committedMib,
    admissionCeilingMib,
    secondHostThreshold: SECOND_HOST_THRESHOLD,
    secondHostRecommended: admissionCeilingMib === 0 || committedMib >= admissionCeilingMib * SECOND_HOST_THRESHOLD,
  };
}

function noStore(c: Context): void {
  c.header('Cache-Control', 'no-store');
}

export function createFreeCapacityMonitorRoutes(options: {
  db: PlatformDB;
  token: string | undefined;
  config: FreeTierConfig | undefined;
  hosts: Pick<MetalHostsRepository, 'listActive'>;
  now?: () => Date;
  logError?: (message: string, err: unknown) => void;
}): Hono {
  const logError = options.logError ?? ((message, err) => {
    console.error(message, err instanceof Error ? err.name : 'unknown');
  });
  const now = options.now ?? (() => new Date());
  const app = new Hono();

  app.use('*', bodyLimit({ maxSize: 1024 }), async (c, next) => {
    noStore(c);
    const token = options.token ?? '';
    // Fail closed: an unset or weak token, or no free tier, never opens the route.
    if (token.length < MIN_TOKEN_LENGTH || !options.config) return c.json({ error: 'unavailable' }, 503);
    const authorization = c.req.header('authorization');
    const presented = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!timingSafeTokenEquals(presented, token)) return c.json({ error: 'unauthorized' }, 401);
    return next();
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    logError('[free-tier] capacity monitor failed', err);
    noStore(c);
    return c.json({ error: 'internal_error' }, 500);
  });

  app.get('/', async (c) => {
    if (!EmptyQuerySchema.safeParse(c.req.query()).success) return c.json({ error: 'invalid_request' }, 400);
    const summary = await readFreeCapacitySummary(options.db, {
      config: options.config!, hosts: options.hosts, now: now(),
    });
    return c.json(summary, 200);
  });

  return app;
}

/** Mounted ahead of session routing so the monitor token reaches its own guard on every host. */
export function registerFreeCapacityMonitorRoutes<E extends Env>(
  app: Hono<E>,
  options: {
    db: PlatformDB;
    token: string | undefined;
    config: FreeTierConfig | undefined;
    hosts: Pick<MetalHostsRepository, 'listActive'>;
  },
): void {
  app.route('/internal/free-capacity', createFreeCapacityMonitorRoutes(options));
}
