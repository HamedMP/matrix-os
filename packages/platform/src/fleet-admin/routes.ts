import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { z } from 'zod/v4';
import {
  FLEET_ADMIN_REQUEST_HEADER,
  FLEET_PANEL_PERMISSION,
  FLEET_ADMIN_BODY_LIMIT_BYTES,
  FleetActionListQuerySchema,
  FleetExecuteRequestSchema,
  FleetExecuteResponseSchema,
  FleetPrepareRequestSchema,
  FleetPrepareResponseSchema,
  FleetActionListResponseSchema,
  FleetAdminSessionResponseSchema,
  FleetHostDetailResponseSchema,
  FleetHostRangeSchema,
  FleetMachineIdSchema,
  FleetOverviewResponseSchema,
  FleetPanelResponseSchema,
  FleetPanelSchema,
  FleetVmDetailResponseSchema,
  FleetVmListQuerySchema,
  FleetVmListResponseSchema,
  maskEmail,
  type FleetVmSummary,
} from '@matrix-os/contracts/fleet-admin';
import type { PlatformDB } from '../db.js';
import { requirePermission, type FleetActor, type FleetAdminAuth } from './auth.js';
import type { FleetClerkAdapter } from './adapters.js';
import { FLEET_EXTERNAL_TIMEOUT_MS } from './adapters.js';
import { FleetAdminError, fleetAdminErrorResponse } from './errors.js';
import type { FleetPanels } from './panels.js';
import type { FleetActionService } from './actions.js';
import { createFleetReadLimiter, type FleetRateLimiter } from './rate-limit.js';
import {
  getVmRow,
  listActions,
  listAppBuilds,
  listGrants,
  listHostSummaries,
  listVms,
  mapVmDetail,
  readHostSeries,
  readOverview,
} from './read-model.js';

/**
 * Spec 2731 §5 (ENG-623): the fleet admin API, mounted at `/api/admin/fleet`
 * ahead of personal session routing so it is always served by the platform
 * and never proxied to a customer VPS.
 */
export interface FleetAdminRoutesOptions {
  auth: FleetAdminAuth;
  /** Absent only in auth-focused tests; every read route then answers 503. */
  db?: PlatformDB;
  panels?: FleetPanels;
  actions?: FleetActionService;
  clerk?: FleetClerkAdapter;
  readLimiter?: FleetRateLimiter;
  now?: () => Date;
  /** Exact origins whose cookie-authenticated mutations are accepted (the app domain). */
  allowedOrigins: readonly string[];
  logError: (context: string, err: unknown) => void;
}

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Cookie-authenticated browsers are the CSRF risk: a mutation must carry the
 * admin header, a JSON body type, and an allowed Origin. Device bearers carry
 * no cookie, but still need the header and JSON type.
 */
export function assertFleetMutationRequest(c: Context, allowedOrigins: readonly string[]): void {
  if (SAFE_METHODS.has(c.req.method)) return;
  if (c.req.header(FLEET_ADMIN_REQUEST_HEADER) !== '1') throw new FleetAdminError('forbidden');
  const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new FleetAdminError('invalid_request');
  if (c.req.header('cookie')) {
    const origin = c.req.header('origin');
    if (!origin || !allowedOrigins.includes(origin)) throw new FleetAdminError('forbidden');
  }
}

export function createFleetAdminRoutes(options: FleetAdminRoutesOptions): Hono {
  const app = new Hono();

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    assertFleetMutationRequest(c, options.allowedOrigins);
    await next();
  });

  app.onError((err, c) => fleetAdminErrorResponse(c, err, options.logError));

  const now = options.now ?? (() => new Date());
  const limiter = options.readLimiter ?? createFleetReadLimiter();
  const db = (): PlatformDB => {
    if (!options.db) throw new FleetAdminError('unavailable');
    return options.db;
  };

  /** Authorizes, checks `fleet:read` and the per-actor read budget. */
  async function reader(c: Context, allowPlatformPage = false): Promise<FleetActor> {
    const actor = await options.auth.authorize(c, { allowPlatformPage });
    requirePermission(actor, 'fleet:read');
    if (!limiter.allow(actor.actorId)) throw new FleetAdminError('rate_limited');
    return actor;
  }

  function parseQuery<T>(c: Context, schema: z.ZodType<T>): T {
    const parsed = schema.safeParse(c.req.query());
    if (!parsed.success) throw new FleetAdminError('invalid_request');
    return parsed.data;
  }

  function noQuery(c: Context): void {
    if (Object.keys(c.req.query()).length > 0) throw new FleetAdminError('invalid_request');
  }

  /** Viewers see masked emails; only `fleet:pii` sees the address. */
  function visible(actor: FleetActor, vm: FleetVmSummary): FleetVmSummary {
    return actor.permissions.includes('fleet:pii') ? vm : { ...vm, ownerEmail: maskEmail(vm.ownerEmail) };
  }

  app.get('/session', async (c) => {
    if (Object.keys(c.req.query()).length > 0) throw new FleetAdminError('invalid_request');
    const actor = await options.auth.authorize(c, { allowPlatformPage: true });
    return c.json(FleetAdminSessionResponseSchema.parse({
      actorId: actor.actorId,
      role: actor.role,
      permissions: actor.permissions,
      features: actor.features,
    }), 200);
  });

  app.get('/overview', async (c) => {
    noQuery(c);
    await reader(c);
    return c.json(FleetOverviewResponseSchema.parse(await readOverview(db(), now())), 200);
  });

  app.get('/hosts', async (c) => {
    noQuery(c);
    await reader(c);
    return c.json({ hosts: await listHostSummaries(db(), now()) }, 200);
  });

  app.get('/hosts/:hostId', async (c) => {
    const hostId = FleetVmListQuerySchema.shape.hostId.unwrap().safeParse(c.req.param('hostId'));
    const query = FleetHostRangeSchema.default('24h').safeParse(c.req.query('range'));
    if (!hostId.success || !query.success || Object.keys(c.req.query()).some((k) => k !== 'range')) {
      throw new FleetAdminError('invalid_request');
    }
    await reader(c);
    const [host] = await listHostSummaries(db(), now(), hostId.data);
    if (!host) throw new FleetAdminError('not_found');
    const series = await readHostSeries(db(), hostId.data, query.data, now());
    return c.json(FleetHostDetailResponseSchema.parse({ host, series }), 200);
  });

  app.get('/vms', async (c) => {
    const query = parseQuery(c, FleetVmListQuerySchema);
    const actor = await reader(c);
    let ownerIds: string[] | undefined;
    if (query.q?.includes('@')) {
      // Searching by email reveals who owns which computer: PII roles only.
      requirePermission(actor, 'fleet:pii');
      if (!options.clerk) throw new FleetAdminError('unavailable');
      try {
        ownerIds = await options.clerk.findUserIdsByEmail(query.q, AbortSignal.timeout(FLEET_EXTERNAL_TIMEOUT_MS));
      } catch (err: unknown) {
        throw new FleetAdminError('unavailable', { cause: err });
      }
    }
    const page = await listVms(db(), { ...query, ...(ownerIds ? { ownerIds } : {}) }, now());
    return c.json(FleetVmListResponseSchema.parse({
      vms: page.vms.map((vm) => visible(actor, vm)),
      nextCursor: page.nextCursor,
    }), 200);
  });

  async function loadVm(c: Context) {
    const machineId = FleetMachineIdSchema.safeParse(c.req.param('machineId'));
    if (!machineId.success) throw new FleetAdminError('invalid_request');
    const row = await getVmRow(db(), machineId.data, now());
    if (!row) throw new FleetAdminError('not_found');
    return row;
  }

  app.get('/vms/:machineId', async (c) => {
    noQuery(c);
    const actor = await reader(c);
    const detail = mapVmDetail(await loadVm(c));
    return c.json(FleetVmDetailResponseSchema.parse({ vm: { ...detail, ...visible(actor, detail) } }), 200);
  });

  app.get('/vms/:machineId/panels/:panel', async (c) => {
    noQuery(c);
    const panel = FleetPanelSchema.safeParse(c.req.param('panel'));
    if (!panel.success) throw new FleetAdminError('invalid_request');
    const actor = await reader(c);
    requirePermission(actor, FLEET_PANEL_PERMISSION[panel.data]);
    if (!options.panels) throw new FleetAdminError('unavailable');
    const row = await loadVm(c);
    const result = await options.panels.read(panel.data, {
      machineId: String(row.machine_id),
      ownerClerkUserId: String(row.clerk_user_id),
      substrate: String(row.substrate),
      hostId: typeof row.metal_host_id === 'string' ? row.metal_host_id : null,
      metalVmId: typeof row.metal_vm_id === 'string' ? row.metal_vm_id : null,
      hetznerServerId: row.hetzner_server_id === null || row.hetzner_server_id === undefined ? null : Number(row.hetzner_server_id),
    }, actor.actorId);
    return c.json(FleetPanelResponseSchema.parse(result), 200);
  });

  app.get('/actions', async (c) => {
    const query = parseQuery(c, FleetActionListQuerySchema);
    const actor = await reader(c);
    // Without fleet:audit_all a person sees only their own actions.
    const scoped = actor.permissions.includes('fleet:audit_all') ? query : { ...query, actor: actor.actorId };
    return c.json(FleetActionListResponseSchema.parse(await listActions(db(), scoped)), 200);
  });

  app.get('/grants', async (c) => {
    noQuery(c);
    const actor = await reader(c);
    requirePermission(actor, 'fleet:grants');
    return c.json({ grants: await listGrants(db()) }, 200);
  });

  app.get('/app-builds', async (c) => {
    noQuery(c);
    const actor = await reader(c, true);
    requirePermission(actor, 'fleet:grants');
    return c.json({ builds: await listAppBuilds(db()) }, 200);
  });

  const actionBodyLimit = bodyLimit({
    maxSize: FLEET_ADMIN_BODY_LIMIT_BYTES,
    onError: () => { throw new FleetAdminError('invalid_request'); },
  });

  async function readJson<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof SyntaxError) throw new FleetAdminError('invalid_request');
      throw err;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new FleetAdminError('invalid_request');
    return parsed.data;
  }

  function actionService(): FleetActionService {
    if (!options.actions) throw new FleetAdminError('unavailable');
    return options.actions;
  }

  app.post('/actions/prepare', actionBodyLimit, async (c) => {
    noQuery(c);
    const body = await readJson(c, FleetPrepareRequestSchema);
    // The platform-page context is allowed through; the service then admits it for build approval only.
    const actor = await options.auth.authorize(c, { allowPlatformPage: true });
    return c.json(FleetPrepareResponseSchema.parse(await actionService().prepare(actor, body)), 201);
  });

  app.post('/actions/:actionId/execute', actionBodyLimit, async (c) => {
    noQuery(c);
    const actionId = c.req.param('actionId');
    if (!/^fa_[A-Za-z0-9_-]{8,64}$/.test(actionId)) throw new FleetAdminError('invalid_request');
    const body = await readJson(c, FleetExecuteRequestSchema);
    const actor = await options.auth.authorize(c, { allowPlatformPage: true });
    const result = await actionService().execute(actor, actionId, body);
    return c.json(FleetExecuteResponseSchema.parse(result), result.status === 'executing' ? 202 : 200);
  });

  // Unknown admin paths end here: they must never fall through to personal
  // session routing and reach a customer VPS.
  app.all('*', () => { throw new FleetAdminError('not_found'); });

  return app;
}
