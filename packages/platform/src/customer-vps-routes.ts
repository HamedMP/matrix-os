import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MATRIX_TELEMETRY_EVENTS } from '@matrix-os/observability';
import { CONSUME_HOST_ROLLBACK_PATH, VerifyHostRollbackSchema, VERIFY_HOST_ROLLBACK_PATH } from '@matrix-os/contracts/pinned-host-update';
import {
  CustomerVpsError,
  PreviewSnapshotUnavailableError,
  logCustomerVpsError,
  type CustomerVpsFailureCode,
} from './customer-vps-errors.js';
import { bearerTokenMatches } from './customer-vps-auth.js';
import { validateSupportPublicKey } from './customer-vps-cloud-init.js';
import { buildPlatformVerificationToken } from './platform-token.js';
import {
  MachineIdParamSchema,
  PreviewProvisionRequestSchema,
  ProvisionRequestSchema,
  RegisterRequestSchema,
  RecoverRequestSchema,
  ResizeMachineRequestSchema,
  DeployRequestSchema,
  SpeechActivationRequestSchema,
  PreviewRuntimeAccessActivationRequestSchema,
} from './customer-vps-schema.js';
import type { CustomerVpsService } from './customer-vps.js';
import type { PlatformDB } from './db.js';
import { verifyMetalRollback } from './substrates/metal-customer-updates.js';
import { isPermanentPreviewRuntimeAccessError } from './preview-runtime-access.js';
import {
  PREVIEW_RELAY_BODY_LIMIT,
  PreviewTerminalRunRequestSchema,
  type PreviewTerminalRunRelay,
} from './customer-vps-preview-relay.js';
import { buildFleetSummary, type FleetMachineView } from './customer-vps-fleet.js';
import { refreshVpsMetrics, refreshVpsRuntimeMetrics, vpsProvisionFailuresTotal } from './metrics.js';
import type { VpsRuntimeMetricInput } from './metrics.js';

const VPS_BODY_LIMIT = 4096;
const RUNTIME_ACTIVATED_EVENT =
  MATRIX_TELEMETRY_EVENTS.RUNTIME_ACTIVATED ?? 'matrix_runtime_activated';

export interface MessagingResourceShape {
  vcpu: number;
  memoryGiB: number;
  diskGiB: number;
}

const MESSAGING_RESOURCE_FLOOR = {
  default: { vcpu: 2, memoryGiB: 4, diskGiB: 40 },
  synapse: { vcpu: 2, memoryGiB: 6, diskGiB: 60 },
} as const;

export function meetsMessagingResourceFloor(
  resources: MessagingResourceShape,
  profile: keyof typeof MESSAGING_RESOURCE_FLOOR = 'synapse',
): boolean {
  const floor = MESSAGING_RESOURCE_FLOOR[profile];
  return resources.vcpu >= floor.vcpu && resources.memoryGiB >= floor.memoryGiB && resources.diskGiB >= floor.diskGiB;
}

export interface CustomerVpsRoutesDeps {
  activateManagedFeatures?: import('./managed-feature-activation.js').ManagedFeatureActivator;
  activatePreviewRuntimeAccess?: import('./preview-runtime-activation.js').PreviewRuntimeAccessActivator;
  /** Spec 2712: runs the preview workflow's bounded host checks on a metal preview. */
  relayPreviewTerminalRun?: PreviewTerminalRunRelay;
  service: CustomerVpsService;
  db?: PlatformDB;
  platformSecret: string;
  /** The support login key the platform currently authorizes (MATRIX_SUPPORT_SSH_PUBLIC_KEY). */
  supportPublicKey?: string;
  goldenSnapshotOperatorSecret?: string;
  assertPrimaryStorageReady?: (options?: { force?: boolean }) => Promise<void>;
  assertSitesStorageReady?: (options?: { force?: boolean }) => Promise<void>;
  probeMachineHealth?: (machine: { machineId: string; handle: string; publicIPv4: string | null }) => Promise<boolean>;
  probeMachineRuntime?: (machine: { machineId: string; handle: string; publicIPv4: string | null; substrate?: string }) => Promise<{
    healthy: boolean;
    runtimeVersion?: string | null;
    probeLatencyMs?: number;
    load1?: number | null;
    cpuCount?: number | null;
    memoryTotalBytes?: number | null;
    memoryFreeBytes?: number | null;
    diskTotalBytes?: number | null;
    diskFreeBytes?: number | null;
  }>;
  recordRuntimeMetrics?: (machines: Array<VpsRuntimeMetricInput & {
    machineId: string;
    status: string;
    publicIPv4: string | null;
    imageVersion: string | null;
  }>) => void;
  /**
   * Optional product telemetry sink. Fire-and-forget: implementations must
   * never throw into the request path, and callers only pass low-cardinality,
   * PII-free properties (failure codes, handles, machine ids).
   */
  captureEvent?: (
    event: string,
    options?: { distinctId?: string; properties?: Record<string, string | number | boolean | undefined> },
  ) => void;
}

function customerVpsFailureCode(err: unknown): CustomerVpsFailureCode {
  return err instanceof CustomerVpsError ? err.code : 'unknown';
}

function customerVpsFailureStatus(err: unknown): number {
  return err instanceof CustomerVpsError ? err.status : 500;
}

/** Codes callers act on (spec 2712: the preview workflow falls back to Hetzner on these only). */
const PUBLIC_FAILURE_CODES: ReadonlySet<string> = new Set(['metal_capacity', 'metal_unavailable']);

function jsonError(c: import('hono').Context, err: unknown, fallback: string) {
  if (err instanceof CustomerVpsError) {
    if (err instanceof PreviewSnapshotUnavailableError) {
      logCustomerVpsError(fallback, err);
    }
    return c.json(PUBLIC_FAILURE_CODES.has(err.code)
      ? { error: err.publicMessage, code: err.code }
      : { error: err.publicMessage }, err.status as never);
  }
  logCustomerVpsError(fallback, err);
  return c.json({ error: 'Provisioning failed' }, 500);
}

function registrationJsonError(c: import('hono').Context, err: unknown) {
  if (err instanceof CustomerVpsError) {
    return c.json({ error: err.publicMessage, failure_code: err.code }, err.status as never);
  }
  logCustomerVpsError('/vps/register', err);
  return c.json({ error: 'Provisioning failed', failure_code: 'unknown' }, 500);
}

async function readJson(c: import('hono').Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (err: unknown) {
    if (!(err instanceof SyntaxError)) {
      logCustomerVpsError('request body parse failed', err);
    }
    throw new CustomerVpsError(400, 'invalid_state', 'Invalid request');
  }
}

export function createCustomerVpsRoutes(deps: CustomerVpsRoutesDeps): Hono {
  if (!deps.service) {
    throw new Error('customer VPS routes require service dependency');
  }
  const app = new Hono();

  function emitTelemetry(
    event: string,
    options?: { distinctId?: string; properties?: Record<string, string | number | boolean | undefined> },
  ): void {
    if (!deps.captureEvent) return;
    try {
      deps.captureEvent(event, options);
    } catch (err: unknown) {
      const kind = err instanceof Error ? err.name : typeof err;
      console.warn(`[customer-vps] telemetry capture failed for ${event}: ${kind}`);
    }
  }

  function requirePlatformAuth(c: import('hono').Context): Response | null {
    if (!deps.platformSecret) {
      return c.json({ error: 'VPS provisioning not configured' }, 503);
    }
    if (!bearerTokenMatches(c.req.header('authorization'), deps.platformSecret)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return null;
  }

  function previewAuthKind(c: import('hono').Context): 'platform' | 'snapshot_operator' | null {
    const authorization = c.req.header('authorization');
    if (bearerTokenMatches(authorization, deps.platformSecret)) return 'platform';
    if (deps.goldenSnapshotOperatorSecret
      && bearerTokenMatches(authorization, deps.goldenSnapshotOperatorSecret)) {
      return 'snapshot_operator';
    }
    return null;
  }

  app.post('/storage-check', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    if (!deps.assertPrimaryStorageReady) {
      return c.json({ error: 'Storage unavailable' }, 503);
    }
    try {
      await deps.assertPrimaryStorageReady({ force: true });
      return c.json({ status: 'ok' });
    } catch (err: unknown) {
      logCustomerVpsError('primary storage capability check failed', err);
      return c.json({ error: 'Storage unavailable' }, 503);
    }
  });

  app.post('/sites-storage-check', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    if (!deps.assertSitesStorageReady) {
      return c.json({ error: 'Storage unavailable' }, 503);
    }
    try {
      await deps.assertSitesStorageReady({ force: true });
      return c.json({ status: 'ok' });
    } catch (err: unknown) {
      logCustomerVpsError('Sites storage capability check failed', err);
      return c.json({ error: 'Storage unavailable' }, 503);
    }
  });

  app.post('/provision', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    // Body-parse and validation failures are request errors, not provisioning
    // failures: they must not increment the provision-failure counter or emit
    // VPS_PROVISION_FAILED, or malformed traffic would fire the alert.
    let parsed: ReturnType<typeof ProvisionRequestSchema.safeParse>;
    try {
      parsed = ProvisionRequestSchema.safeParse(await readJson(c));
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/provision');
    }
    if (!parsed.success) {
      return c.json({ error: 'Invalid request' }, 400);
    }
    const clerkUserId = parsed.data.clerkUserId;
    const handle = parsed.data.handle;
    emitTelemetry(MATRIX_TELEMETRY_EVENTS.VPS_PROVISION_REQUESTED, {
      distinctId: clerkUserId ?? handle,
      properties: {
        handle,
        runtime_slot: parsed.data.runtimeSlot,
        requested_server_type: parsed.data.serverType,
        developer_tools_count: parsed.data.developerTools?.length,
      },
    });
    try {
      return c.json(await deps.service.provision(parsed.data), 202);
    } catch (err: unknown) {
      const failureCode = customerVpsFailureCode(err);
      vpsProvisionFailuresTotal.inc({ failure_code: failureCode });
      emitTelemetry(MATRIX_TELEMETRY_EVENTS.VPS_PROVISION_FAILED, {
        distinctId: clerkUserId ?? handle,
        properties: {
          failure_code: failureCode,
          http_status: customerVpsFailureStatus(err),
          handle,
        },
      });
      return jsonError(c, err, '/vps/provision');
    }
  });

  app.post('/preview/provision', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authKind = previewAuthKind(c);
    if (!authKind) return c.json({ error: 'Unauthorized' }, 401);
    let parsed: ReturnType<typeof PreviewProvisionRequestSchema.safeParse>;
    try {
      parsed = PreviewProvisionRequestSchema.safeParse(await readJson(c));
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/preview/provision');
    }
    if (!parsed.success) {
      return c.json({ error: 'Invalid request' }, 400);
    }
    const requiredAuthKind = parsed.data.testSnapshotId ? 'snapshot_operator' : 'platform';
    if (authKind !== requiredAuthKind) return c.json({ error: 'Unauthorized' }, 401);
    const { clerkUserId, handle, runtimeSlot, developerTools } = parsed.data;
    emitTelemetry(MATRIX_TELEMETRY_EVENTS.VPS_PROVISION_REQUESTED, {
      distinctId: clerkUserId,
      properties: {
        handle,
        runtime_slot: runtimeSlot,
        developer_tools_count: developerTools?.length,
      },
    });
    try {
      return c.json(await deps.service.provisionPreview(parsed.data), 202);
    } catch (err: unknown) {
      const failureCode = customerVpsFailureCode(err);
      vpsProvisionFailuresTotal.inc({ failure_code: failureCode });
      emitTelemetry(MATRIX_TELEMETRY_EVENTS.VPS_PROVISION_FAILED, {
        distinctId: clerkUserId,
        properties: {
          failure_code: failureCode,
          http_status: customerVpsFailureStatus(err),
          handle,
        },
      });
      return jsonError(c, err, '/vps/preview/provision');
    }
  });

  app.post('/preview/runtime/terminal-run', bodyLimit({ maxSize: PREVIEW_RELAY_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    let parsed: ReturnType<typeof PreviewTerminalRunRequestSchema.safeParse>;
    try {
      parsed = PreviewTerminalRunRequestSchema.safeParse(await readJson(c));
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/preview/runtime/terminal-run');
    }
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    if (!deps.relayPreviewTerminalRun) return c.json({ error: 'Runtime unavailable' }, 503);
    try {
      const result = await deps.relayPreviewTerminalRun(parsed.data);
      return c.json(result.body as Record<string, unknown>, result.status);
    } catch (err: unknown) {
      logCustomerVpsError('/vps/preview/runtime/terminal-run', err);
      return c.json({ error: 'Runtime unavailable' }, 502);
    }
  });

  app.post('/register', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    let parsed: ReturnType<typeof RegisterRequestSchema.safeParse>;
    try {
      parsed = RegisterRequestSchema.safeParse(await readJson(c));
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/register');
    }
    if (!parsed.success) {
      return c.json({ error: 'Invalid request' }, 400);
    }
    const machineId = parsed.data.machineId;
    try {
      const auth = c.req.header('authorization');
      const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
      const result = await deps.service.register(token, parsed.data);
      emitTelemetry(MATRIX_TELEMETRY_EVENTS.VPS_REGISTERED, {
        properties: { machine_id: machineId },
      });
      if (result.status === 'running') {
        emitTelemetry(RUNTIME_ACTIVATED_EVENT, {
          properties: { machine_id: machineId, image_version: parsed.data.imageVersion },
        });
      }
      return c.json(result, 200);
    } catch (err: unknown) {
      emitTelemetry(MATRIX_TELEMETRY_EVENTS.VPS_REGISTRATION_FAILED, {
        properties: {
          failure_code: customerVpsFailureCode(err),
          http_status: customerVpsFailureStatus(err),
          machine_id: machineId,
        },
      });
      return registrationJsonError(c, err);
    }
  });

  app.post('/recover', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    try {
      const parsed = RecoverRequestSchema.safeParse(await readJson(c));
      if (!parsed.success) {
        return c.json({ error: 'Invalid request' }, 400);
      }
      return c.json(await deps.service.recover(parsed.data), 202);
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/recover');
    }
  });

  app.post('/:machineId/resize', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    const params = MachineIdParamSchema.safeParse({ machineId: c.req.param('machineId') });
    if (!params.success) {
      return c.json({ error: 'Invalid request' }, 400);
    }
    try {
      const parsed = ResizeMachineRequestSchema.safeParse(await readJson(c));
      if (!parsed.success) {
        return c.json({ error: 'Invalid request' }, 400);
      }
      return c.json(await deps.service.resize({
        machineId: params.data.machineId,
        ...parsed.data,
      }), 200);
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/:machineId/resize');
    }
  });

  app.get('/:machineId/status', async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    const parsed = MachineIdParamSchema.safeParse({ machineId: c.req.param('machineId') });
    if (!parsed.success) {
      return c.json({ error: 'Invalid request' }, 400);
    }
    try {
      return c.json(await deps.service.status(parsed.data.machineId), 200);
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/:machineId/status');
    }
  });

  // A VPS repairing its support login asks which key is authorized now, so an
  // older release can never install a key that was rotated out (ENG-694).
  // Authenticated by the machine's own handle-derived UPGRADE_TOKEN.
  app.get('/:machineId/support-key', async (c) => {
    c.header('Cache-Control', 'no-store');
    const parsed = MachineIdParamSchema.safeParse({ machineId: c.req.param('machineId') });
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    if (!deps.platformSecret) return c.json({ error: 'Service unavailable' }, 503);
    const auth = c.req.header('authorization');
    if (!auth?.startsWith('Bearer ')) return c.json({ error: 'Unauthorized' }, 401);
    let handle: string;
    try {
      const machine = await deps.service.status(parsed.data.machineId);
      if (machine.deletedAt) return c.json({ error: 'Unauthorized' }, 401);
      handle = machine.handle;
    } catch (err: unknown) {
      // Unknown machines look like a wrong credential, so ids cannot be probed.
      if (err instanceof CustomerVpsError && err.status === 404) return c.json({ error: 'Unauthorized' }, 401);
      logCustomerVpsError('/vps/:machineId/support-key', err);
      return c.json({ error: 'Request failed' }, 500);
    }
    if (!bearerTokenMatches(auth, buildPlatformVerificationToken(handle, deps.platformSecret))) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    let publicKey: string | null = null;
    try {
      publicKey = validateSupportPublicKey(deps.supportPublicKey ?? '');
    } catch (err: unknown) {
      if (deps.supportPublicKey) logCustomerVpsError('configured support key is invalid', err);
    }
    return c.json({ publicKey }, 200);
  });

  // DELETE is mutating: bound it even though it reads no body.
  app.delete('/:machineId', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    const parsed = MachineIdParamSchema.safeParse({ machineId: c.req.param('machineId') });
    if (!parsed.success) {
      return c.json({ error: 'Invalid request' }, 400);
    }
    try {
      return c.json(await deps.service.delete(parsed.data.machineId), 200);
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/:machineId');
    }
  });

  app.post('/deploy', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    try {
      const parsed = DeployRequestSchema.safeParse(await readJson(c));
      if (!parsed.success) {
        return c.json({ error: 'Invalid request' }, 400);
      }
      return c.json(await deps.service.deploy(parsed.data), 200);
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/deploy');
    }
  });

  for (const path of [VERIFY_HOST_ROLLBACK_PATH, CONSUME_HOST_ROLLBACK_PATH]) {
    app.post(path.slice('/vps'.length), bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
      try {
        const request = VerifyHostRollbackSchema.safeParse(await readJson(c));
        if (!request.success) return c.json({ error: 'Invalid request' }, 400);
        if (!deps.platformSecret || !deps.db) return c.json({ error: 'Verification unavailable' }, 503);
        const runtimeToken = buildPlatformVerificationToken(request.data.handle, deps.platformSecret);
        if (!bearerTokenMatches(c.req.header('authorization'), runtimeToken)
          || !await verifyMetalRollback(deps.db, deps.platformSecret, request.data, path === CONSUME_HOST_ROLLBACK_PATH)) {
          return c.json({ error: 'Forbidden' }, 403);
        }
        return c.body(null, 204);
      } catch (error: unknown) {
        return jsonError(c, error, 'Authorize managed rollback');
      }
    });
  }

  app.post('/managed-features/activate', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    try {
      let body: unknown;
      try { body = await c.req.json(); }
      catch (error: unknown) {
        if (error instanceof Error && error.name === 'BodyLimitError') return c.json({ error: 'Request too large' }, 413);
        if (!(error instanceof SyntaxError)) logCustomerVpsError('managed activation request parse failed', error);
        return c.json({ error: 'Invalid request' }, 400);
      }
      const parsed = SpeechActivationRequestSchema.safeParse(body);
      if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
      if (!deps.activateManagedFeatures) return c.json({ error: 'Service unavailable' }, 503);
      return c.json(await deps.activateManagedFeatures(parsed.data));
    } catch (err: unknown) { return jsonError(c, err, '/vps/managed-features/activate'); }
  });

  app.post('/speech/activate', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    try {
      const parsed = SpeechActivationRequestSchema.safeParse(await readJson(c));
      if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
      const result = await deps.service.activateSpeech(parsed.data);
      return c.json({
        activated: result.activated,
        failed: result.failed,
        complete: result.complete,
        nextCursor: result.nextCursor,
      }, 200);
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/speech/activate');
    }
  });

  app.post('/preview/access/activate', bodyLimit({ maxSize: VPS_BODY_LIMIT }), async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    try {
      const parsed = PreviewRuntimeAccessActivationRequestSchema.safeParse(await readJson(c));
      if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
      if (!deps.activatePreviewRuntimeAccess) return c.json({ error: 'Service unavailable' }, 503);
      return c.json(await deps.activatePreviewRuntimeAccess(parsed.data), 200);
    } catch (err: unknown) {
      logCustomerVpsError('/vps/preview/access/activate', err);
      // Permanent refusals are 409 so callers stop retrying; everything else
      // (host reachability, readiness polling, races) stays a retryable 503.
      if (isPermanentPreviewRuntimeAccessError(err)) {
        return c.json({ error: 'Preview access is not eligible', code: 'preview_access_ineligible' }, 409);
      }
      return c.json({ error: 'Preview access activation failed' }, 503);
    }
  });

  app.get('/fleet', async (c) => {
    const authError = requirePlatformAuth(c);
    if (authError) return authError;
    try {
      const statuses = await deps.service.listAllMachines();
      const probed = await Promise.allSettled(
        statuses.map(async (s): Promise<FleetMachineView> => {
          // A metal VM has no public IPv4; only metal previews are probed, through the
          // runtime probe, so fleet polling never touches free users' VMs (spec 2712).
          const metalPreview = s.substrate === 'metal' && s.provisioningClass === 'preview';
          if (s.status !== 'running' || (s.substrate === 'metal' && !(metalPreview && deps.probeMachineRuntime))
            || (s.substrate !== 'metal' && !s.publicIPv4) || (!deps.probeMachineHealth && !deps.probeMachineRuntime)) {
            return { ...s, healthy: false };
          }
          if (deps.probeMachineRuntime) {
            const runtime = await deps.probeMachineRuntime(s).catch((err: unknown) => {
              logCustomerVpsError(`fleet runtime probe failed for ${s.handle}`, err);
              return { healthy: false };
            });
            return { ...s, ...runtime, healthy: runtime.healthy };
          }
          const healthy = await deps.probeMachineHealth!(s).catch((err: unknown) => {
            logCustomerVpsError(`fleet probe failed for ${s.handle}`, err);
            return false;
          });
          return { ...s, healthy };
        }),
      );
      const machines = probed
        .filter((r): r is PromiseFulfilledResult<FleetMachineView> => r.status === "fulfilled")
        .map(r => r.value);

      refreshVpsMetrics(machines);
      refreshVpsRuntimeMetrics(machines);
      deps.recordRuntimeMetrics?.(machines);

      const FLEET_LIMIT = 500;
      return c.json({ fleet: buildFleetSummary(machines), machines, truncated: machines.length >= FLEET_LIMIT });
    } catch (err: unknown) {
      return jsonError(c, err, '/vps/fleet');
    }
  });

  return app;
}
