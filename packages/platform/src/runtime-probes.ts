import type { Agent } from 'undici';

import type { RuntimePickerMachine } from './auth-pages.js';
import { getUserMachine, type UserMachineRecord } from './db.js';
import { buildCustomerVpsProxyUrl } from './profile-routing.js';
import { buildPlatformVerificationToken } from './platform-token.js';
import { readBoundedHostJson } from './speech/host-readiness.js';
import type { SubstrateRegistry } from './substrates/registry.js';
import { runtimeHostChannel } from './substrates/runtime-host-channel.js';

const VPS_RELEASE_PROBE_TIMEOUT_MS = 10_000;
const RUNTIME_PICKER_PROBE_TIMEOUT_MS = 2_500;

export async function probeCustomerVpsRelease(
  machine: UserMachineRecord,
  platformSecret: string,
  options: {
    timeoutMs?: number;
    dispatcher: Agent;
  },
): Promise<{
  reachable: boolean;
  statusCode?: number;
  release?: unknown;
  startedAt?: string;
  error?: string;
}> {
  const targetUrl = buildCustomerVpsProxyUrl(machine, '/api/system/info');
  if (!targetUrl) {
    return { reachable: false, error: 'VPS unreachable' };
  }
  if (!platformSecret) {
    return { reachable: false, error: 'Platform auth unavailable' };
  }
  const headers = new Headers({
    authorization: `Bearer ${buildPlatformVerificationToken(machine.handle, platformSecret)}`,
    host: 'app.matrix-os.com',
    'x-forwarded-host': 'app.matrix-os.com',
    'x-forwarded-proto': 'https',
    connection: 'close',
  });
  try {
    const response = await fetch(targetUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? VPS_RELEASE_PROBE_TIMEOUT_MS),
      dispatcher: options.dispatcher,
    } as RequestInit & { dispatcher: Agent });
    if (!response.ok) {
      return { reachable: false, statusCode: response.status, error: 'System info unavailable' };
    }
    const info = await response.json() as { release?: unknown; startedAt?: string };
    return {
      reachable: true,
      statusCode: response.status,
      release: info.release,
      startedAt: info.startedAt,
    };
  } catch (err: unknown) {
    console.warn(
      `[platform] VPS release probe failed handle=${machine.handle} machine=${machine.machineId} error=${describeError(err)}`,
    );
    return { reachable: false, error: 'VPS release probe failed' };
  }
}

export async function probeCustomerVpsRuntime(
  machine: { handle: string; publicIPv4: string | null },
  platformSecret: string,
  dispatcher: Agent,
): Promise<RuntimeProbe> {
  if (!machine.publicIPv4) return { healthy: false };
  if (!platformSecret) return { healthy: false };
  const token = buildPlatformVerificationToken(machine.handle, platformSecret);
  const started = performance.now();
  try {
    const res = await fetch(`https://${machine.publicIPv4}:443/api/system/info`, {
      headers: {
        authorization: `Bearer ${token}`,
        host: 'app.matrix-os.com',
        'x-forwarded-host': 'app.matrix-os.com',
        'x-forwarded-proto': 'https',
      },
      dispatcher,
      signal: AbortSignal.timeout(8_000),
    } as RequestInit & { dispatcher: Agent });
    const probeLatencyMs = performance.now() - started;
    if (!res.ok) return { healthy: false, probeLatencyMs };

    return { ...systemInfoProbe(await res.json()), probeLatencyMs };
  } catch (err: unknown) {
    console.warn(`[fleet-probe] system info failed for ${machine.handle}:`, err instanceof Error ? err.message : String(err));
    return { healthy: false, probeLatencyMs: performance.now() - started };
  }
}

export interface RuntimeProbe {
  healthy: boolean;
  runtimeVersion?: string | null;
  probeLatencyMs?: number;
  load1?: number | null;
  cpuCount?: number | null;
  memoryTotalBytes?: number | null;
  memoryFreeBytes?: number | null;
  diskTotalBytes?: number | null;
  diskFreeBytes?: number | null;
}

/** The fleet fields of a gateway `/api/system/info` answer; anything malformed reads as absent. */
function systemInfoProbe(value: unknown): RuntimeProbe {
  const info = (value && typeof value === 'object' ? value : {}) as {
    release?: { version?: unknown };
    resources?: {
      cpuCount?: unknown; loadAverage?: unknown; memoryTotalBytes?: unknown; memoryFreeBytes?: unknown;
      diskTotalBytes?: unknown; diskFreeBytes?: unknown;
    };
  };
  const numberOrNull = (field: unknown) => typeof field === 'number' ? field : null;
  const loadAverage = Array.isArray(info.resources?.loadAverage) ? info.resources.loadAverage : [];
  return {
    healthy: true,
    runtimeVersion: typeof info.release?.version === 'string' ? info.release.version : null,
    load1: numberOrNull(loadAverage[0]),
    cpuCount: numberOrNull(info.resources?.cpuCount),
    memoryTotalBytes: numberOrNull(info.resources?.memoryTotalBytes),
    memoryFreeBytes: numberOrNull(info.resources?.memoryFreeBytes),
    diskTotalBytes: numberOrNull(info.resources?.diskTotalBytes),
    diskFreeBytes: numberOrNull(info.resources?.diskFreeBytes),
  };
}

const METAL_PROBE_TIMEOUT_MS = 8_000;
const METAL_PROBE_MAX_BYTES = 64 * 1024;

/**
 * Fleet probe for a metal preview (spec 2712) through its host ingress. Only
 * preview-class rows are probed: a free user's VM must not be kept awake by
 * fleet polling, and a sleeping VM answers unhealthy instead of being woken.
 */
export async function probeMetalPreviewRuntime(
  machine: UserMachineRecord,
  options: { platformSecret: string; substrates?: Pick<SubstrateRegistry, 'resolveUpstream'> },
): Promise<RuntimeProbe> {
  if (machine.substrate !== 'metal' || machine.provisioningClass !== 'preview' || machine.status !== 'running') {
    return { healthy: false };
  }
  const send = runtimeHostChannel({ platformSecret: options.platformSecret, substrates: options.substrates }, machine);
  if (!send) return { healthy: false };
  const started = performance.now();
  try {
    const answer = await send({ method: 'GET', path: '/api/system/info', timeoutMs: METAL_PROBE_TIMEOUT_MS });
    if (answer.asleep) return { healthy: false };
    const probeLatencyMs = performance.now() - started;
    const info = await readBoundedHostJson(answer.response, METAL_PROBE_MAX_BYTES);
    if (info === undefined) return { healthy: false, probeLatencyMs };
    return { ...systemInfoProbe(info), probeLatencyMs };
  } catch (err: unknown) {
    console.warn(`[fleet-probe] metal system info failed for ${machine.handle}:`, err instanceof Error ? err.name : 'unknown');
    return { healthy: false, probeLatencyMs: performance.now() - started };
  }
}

/**
 * The fleet route's runtime probe: VPS runtimes on their public IPv4 (as
 * before), metal previews through the ingress. Other metal rows are not probed.
 */
export function createFleetRuntimeProbe(options: {
  db: import('./db.js').PlatformDB;
  platformSecret: string;
  substrates?: Pick<SubstrateRegistry, 'resolveUpstream'>;
  dispatcher: Agent;
}) {
  return async (machine: { machineId: string; handle: string; publicIPv4: string | null; substrate?: string }): Promise<RuntimeProbe> => {
    if (machine.substrate !== 'metal') return probeCustomerVpsRuntime(machine, options.platformSecret, options.dispatcher);
    const row = await getUserMachine(options.db, machine.machineId);
    return row ? probeMetalPreviewRuntime(row, options) : { healthy: false };
  };
}

export function releaseVersionFromProbe(probe: Awaited<ReturnType<typeof probeCustomerVpsRelease>>): string | null {
  const release = probe.release;
  if (!release || typeof release !== 'object' || !('version' in release)) {
    return null;
  }
  const version = (release as { version?: unknown }).version;
  return typeof version === 'string' && version.trim() ? version : null;
}

export async function buildRuntimePickerMachines(
  machines: UserMachineRecord[],
  platformSecret: string,
  dispatcher: Agent,
): Promise<RuntimePickerMachine[]> {
  const enriched = await Promise.allSettled(machines.map(async (machine): Promise<RuntimePickerMachine> => {
    if (machine.status !== 'running' || !platformSecret) {
      return { ...machine, displayVersion: machine.imageVersion ?? 'Version pending' };
    }
    const probe = await probeCustomerVpsRelease(machine, platformSecret, {
      timeoutMs: RUNTIME_PICKER_PROBE_TIMEOUT_MS,
      dispatcher,
    });
    return {
      ...machine,
      displayVersion: releaseVersionFromProbe(probe) ?? machine.imageVersion ?? 'Version pending',
    };
  }));
  return enriched.map((result, index) => {
    if (result.status === 'fulfilled') return result.value;
    return {
      ...machines[index]!,
      displayVersion: machines[index]?.imageVersion ?? 'Version pending',
    };
  });
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as Error & { code?: string }).code;
    return code ? `${code}: ${err.message}` : err.message;
  }
  return String(err);
}
