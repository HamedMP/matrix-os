import { createHash, createHmac } from 'node:crypto';
import type { Dispatcher } from 'undici';
import type { GuardianVpsMessage } from '@matrix-os/contracts/onboarding-guardian';
import { buildRuntimeAuthToken } from '../platform-token.js';
import type { RoutableMachine, RuntimeUpstream } from '../substrates/types.js';
import type { SubstrateRegistry } from '../substrates/registry.js';
import { readRuntimeAsleep } from '../substrates/runtime-asleep.js';
import { applyUpstreamCredentials, needsVerifiedTransport, verifiedDispatcher } from '../substrates/upstream-transport.js';
import { errorNameOf, logEvent } from '../structured-log.js';

export const GUARDIAN_VPS_MESSAGE_PATH = '/api/guardian/message';
const VPS_DELIVERY_TIMEOUT_MS = 10_000;
export const GUARDIAN_PROOF_HEADER = 'x-matrix-guardian-proof';

/**
 * Positive platform-origin proof the gateway requires (ruling R33): the browser
 * session proxy forwards the same bearer but never signs bodies. Mirrors
 * `packages/gateway/src/guardian/proof.ts`: `<ts>.<hex>` where hex is
 * HMAC-SHA256(key = the runtime's platform token, `guardian-message:${ts}:${sha256hex(body)}`).
 */
export function buildGuardianMessageProof(token: string, body: string, nowMs: number): string {
  const ts = Math.floor(nowMs / 1000);
  const bodyHash = createHash('sha256').update(body).digest('hex');
  return `${ts}.${createHmac('sha256', token).update(`guardian-message:${ts}:${bodyHash}`).digest('hex')}`;
}
/** Platform states where a runtime is asleep or on its way there; checked before reserving. */
const ASLEEP_STATUSES = new Set(['stopped', 'suspending', 'suspended', 'resuming']);
const ROUTABLE_STATUSES = new Set(['running', 'recovering']);

export type GuardianVpsDeliveryResult = 'delivered' | 'refused' | 'unreachable' | 'asleep';

export type GuardianRuntimeRoute =
  | { kind: 'none' }
  | { kind: 'asleep' }
  | { kind: 'unreachable' }
  | { kind: 'upstream'; upstream: RuntimeUpstream };

/**
 * How a Guardian message would reach the owner's runtime, decided before any
 * reservation. VPS and metal runtimes both resolve through the substrate
 * registry, the same way managed-feature activation reaches them.
 */
export function resolveGuardianRuntimeRoute(
  machine: (RoutableMachine & { status: string }) | undefined,
  substrates: Pick<SubstrateRegistry, 'resolveUpstream'>,
): GuardianRuntimeRoute {
  if (!machine) return { kind: 'none' };
  if (ASLEEP_STATUSES.has(machine.status)) return { kind: 'asleep' };
  if (!ROUTABLE_STATUSES.has(machine.status)) return { kind: 'none' };
  const resolution = substrates.resolveUpstream(machine, { path: GUARDIAN_VPS_MESSAGE_PATH });
  return resolution.kind === 'upstream' ? { kind: 'upstream', upstream: resolution.upstream } : { kind: 'unreachable' };
}

export interface GuardianVpsDeliveryInput {
  /** The routed runtime: an owned machine has its own token, hosted runtimes the per-handle one. */
  machine: Parameters<typeof buildRuntimeAuthToken>[0];
  /** The owner the message is for; used only to attribute delivery logs. */
  clerkUserId?: string;
  upstream: RuntimeUpstream;
  message: GuardianVpsMessage;
  platformSecret: string;
  fetchImpl?: typeof fetch;
  /** The shared customer-VPS pool, used for upstreams that need no verified transport. */
  dispatcher?: Dispatcher;
  now?: () => number;
}

/**
 * Forwards one Guardian message to the owner's gateway with the runtime's
 * platform bearer (its `UPGRADE_TOKEN`), like other platform-to-VPS calls,
 * plus a signed body proof. A 409 is the gateway refusing (its own mute or
 * daily-limit mirror); an ingress `runtime_asleep` answer is asleep; any other
 * failure, timeout or redirect is unreachable.
 */
export async function deliverGuardianMessageToVps(input: GuardianVpsDeliveryInput): Promise<GuardianVpsDeliveryResult> {
  if (!input.platformSecret) return 'unreachable';
  const fetchImpl = input.fetchImpl ?? fetch;
  const { upstream } = input;
  const token = buildRuntimeAuthToken(input.machine, input.platformSecret);
  const { handle } = input.machine;
  // Signed over exactly the string sent as the body.
  const body = JSON.stringify(input.message);
  const headers = new Headers({
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    [GUARDIAN_PROOF_HEADER]: buildGuardianMessageProof(token, body, (input.now ?? Date.now)()),
  });
  applyUpstreamCredentials(headers, upstream);
  const dispatcher = needsVerifiedTransport(upstream) ? verifiedDispatcher(upstream) : input.dispatcher;
  try {
    const response = await fetchImpl(upstream.url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(VPS_DELIVERY_TIMEOUT_MS),
      ...(dispatcher ? { dispatcher } : {}),
    } as RequestInit);
    const peeked = await readRuntimeAsleep(response);
    if (peeked.asleep) return 'asleep';
    await peeked.response.body?.cancel();
    if (peeked.response.ok) return 'delivered';
    if (peeked.response.status === 409) return 'refused';
    logEvent('WARNING', 'guardian.vps_delivery_rejected', {
      clerkUserId: input.clerkUserId, handle, status: peeked.response.status,
    });
    return 'unreachable';
  } catch (err: unknown) {
    logEvent('WARNING', 'guardian.vps_delivery_failed', {
      clerkUserId: input.clerkUserId, handle, errorName: errorNameOf(err),
    });
    return 'unreachable';
  }
}
