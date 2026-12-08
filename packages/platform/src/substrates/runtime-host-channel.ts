import type { Dispatcher } from 'undici';
import { buildRuntimeAuthToken } from '../platform-token.js';
import type { SubstrateRegistry } from './registry.js';
import { readRuntimeAsleep } from './runtime-asleep.js';
import type { RoutableMachine } from './types.js';
import { applyUpstreamCredentials, needsVerifiedTransport, verifiedDispatcher } from './upstream-transport.js';

/**
 * How the platform calls a runtime's gateway with its substrate's verification
 * bearer. A VPS is called on its public IPv4
 * with the caller's VPS pool. A metal VM has no public address: it is reached
 * through its substrate upstream (the host ingress credential, verified TLS,
 * and handle Host the routing proxy uses). An ingress-marked `runtime_asleep`
 * answer is reported, never retried, so a channel call never wakes a VM.
 * Nothing here stamps owner activity. Paths are fixed by callers, never taken
 * from request input.
 */

export type RuntimeHostAnswer = { asleep: true } | { asleep: false; response: Response };

export interface RuntimeHostRequest {
  method: 'GET' | 'POST';
  /** A fixed gateway path such as `/api/system/info`. */
  path: string;
  /** JSON request body. */
  body?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type RuntimeHostSend = (request: RuntimeHostRequest) => Promise<RuntimeHostAnswer>;

export interface RuntimeHostChannelOptions {
  platformSecret: string;
  /** Without it, non-VPS runtimes have no channel (never sent to publicIPv4). */
  substrates?: Pick<SubstrateRegistry, 'resolveUpstream'>;
  fetchImpl?: typeof fetch;
  /** The shared customer VPS pool for VPS runtimes. */
  fetchDispatcher?: Dispatcher;
}

export type RuntimeHostMachine = RoutableMachine & {
  machineId?: string;
  runtimeSlot?: string;
  runtimeTokenEpoch?: number;
};

/** The channel for one runtime, or null when it has no reachable address right now. */
export function runtimeHostChannel(options: RuntimeHostChannelOptions, machine: RuntimeHostMachine): RuntimeHostSend | null {
  if (machine.substrate === 'owned' && (!machine.machineId || !machine.runtimeSlot || !machine.runtimeTokenEpoch)) return null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const bearer = () => `Bearer ${buildRuntimeAuthToken(machine, options.platformSecret)}`;
  const timed = (request: RuntimeHostRequest) => request.signal
    ? AbortSignal.any([request.signal, AbortSignal.timeout(request.timeoutMs)])
    : AbortSignal.timeout(request.timeoutMs);

  if (machine.substrate === 'vps') {
    const address = machine.publicIPv4;
    if (!address) return null;
    return async (request) => {
      const headers: Record<string, string> = { authorization: bearer() };
      if (request.body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetchImpl(`https://${address}:443${request.path}`, {
        method: request.method, headers, signal: timed(request), redirect: 'error',
        ...(request.body === undefined ? {} : { body: request.body }),
        ...(options.fetchDispatcher ? { dispatcher: options.fetchDispatcher } : {}),
      } as RequestInit & { dispatcher?: Dispatcher });
      return { asleep: false, response };
    };
  }

  if (!options.substrates) return null;
  const substrates = options.substrates;
  // Checked once up front so callers can tell "no route" from a failed request.
  if (substrates.resolveUpstream(machine, { path: '/' }).kind !== 'upstream') return null;
  return async (request) => {
    const resolution = substrates.resolveUpstream(machine, { path: request.path });
    if (resolution.kind !== 'upstream') throw new Error('Runtime upstream unavailable');
    const { upstream } = resolution;
    const headers = new Headers({ authorization: bearer() });
    if (request.body !== undefined) headers.set('content-type', 'application/json');
    applyUpstreamCredentials(headers, upstream);
    const response = await fetchImpl(upstream.url, {
      method: request.method, headers, signal: timed(request), redirect: 'error',
      ...(request.body === undefined ? {} : { body: request.body }),
      ...(needsVerifiedTransport(upstream) ? { dispatcher: verifiedDispatcher(upstream) } : {}),
    } as RequestInit);
    return readRuntimeAsleep(response);
  };
}
