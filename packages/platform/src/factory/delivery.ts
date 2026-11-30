/**
 * Platform → gateway delivery for the factory (spec 2730 "Platform pieces").
 * Signs the exact body with the TARGET machine's relay secret, optionally
 * wakes the target, and posts to its `/api/internal/factory/deliver` route.
 * 15 s timeout (60 s with wake); at most 64 concurrent wake waits; the
 * response body is capped at 64 KiB. Bodies are never logged.
 */
import {
  FACTORY_DELIVER_PATH, FACTORY_ENVELOPE_HEADER, FACTORY_LIMITS, encodeFactoryEnvelopeHeader, factoryErrorBody,
  signFactoryEnvelope, type FactoryRelayMessage,
} from "@matrix-os/contracts/factory";
import type { PlatformDB, UserMachineRecord } from "../db.js";
import type { SubstrateRegistry } from "../substrates/registry.js";
import { wakeOnDemandRuntime } from "../substrates/substrate-wake.js";
import type { RuntimeUpstream } from "../substrates/types.js";
import { applyUpstreamCredentials, needsVerifiedTransport, verifiedDispatcher } from "../substrates/upstream-transport.js";
import type { FactoryMachineRow } from "./database.js";
import { buildFactoryMachineSecrets, upstreamBearerForMachine } from "./isolation.js";
import { readCappedText } from "./read-capped.js";

export const MAX_FACTORY_WAKE_WAITS = 64;
const WAKE_POLL_MS = 2_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

export interface FactoryDeliveryResult {
  status: number;
  body?: unknown;
}

export interface FactoryMachineDelivery {
  deliver(target: FactoryMachineRow, message: FactoryRelayMessage, options: { originSlot: string; wake?: boolean }): Promise<FactoryDeliveryResult>;
  readonly pendingWakes: number;
}

export interface FactoryMachineDeliveryOptions {
  db: PlatformDB;
  platformSecret: string;
  substrates: SubstrateRegistry;
  /** Re-reads the target after a wake so its address is current. */
  loadMachine: (machineId: string) => Promise<FactoryMachineRow | undefined>;
  /** The integrator binds `dispatcherForUpstream(upstream, customerVpsProxyDispatcher)`; global fetch otherwise. */
  fetchUpstream?: (url: string, init: RequestInit, upstream: RuntimeUpstream) => Promise<Response>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

const withUpstreamCredentials = (upstream: RuntimeUpstream, init: Record<string, string>): Headers => {
  const headers = new Headers(init); applyUpstreamCredentials(headers, upstream); return headers; }; // metal ingress auth, VM target
const unreachable = (): FactoryDeliveryResult => ({ status: 503, body: factoryErrorBody("dispatch_unreachable") });

export function createFactoryMachineDelivery(options: FactoryMachineDeliveryOptions): FactoryMachineDelivery {
  // Callers always pass a deadline; the fallback keeps an unbounded call impossible.
  const fetchUpstream = options.fetchUpstream
    ?? ((url, init, upstream) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(FACTORY_LIMITS.relayWakeTimeoutMs),
      ...(needsVerifiedTransport(upstream) ? { dispatcher: verifiedDispatcher(upstream) } : {}) } as RequestInit));
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((message: string) => console.warn(`[platform-factory] ${message}`));
  let pendingWakes = 0;

  async function wake(target: FactoryMachineRow, deadline: number): Promise<boolean> {
    const lookup = options.substrates.get(target.substrate);
    if (!lookup.ok) return false;
    if (pendingWakes >= MAX_FACTORY_WAKE_WAITS) return false;
    pendingWakes += 1;
    try {
      while (now() < deadline) {
        // The shared wake records `running` (generation-checked), so the reload below routes.
        const { result } = await wakeOnDemandRuntime(options.db, lookup.substrate, target as unknown as UserMachineRecord, { signal: AbortSignal.timeout(Math.max(1, deadline - now())) });
        if (result.state === "running") return true;
        if (result.state === "failed") return false;
        await sleep(WAKE_POLL_MS);
      }
      return false;
    } catch (error: unknown) {
      log(`wake of ${target.machineId} failed: ${error instanceof Error ? error.name : "unknown"}`);
      return false;
    } finally {
      pendingWakes -= 1;
    }
  }

  return {
    get pendingWakes() {
      return pendingWakes;
    },
    async deliver(initialTarget, message, deliverOptions) {
      let target = initialTarget;
      const wakeRequested = deliverOptions.wake ?? false;
      const timeoutMs = wakeRequested ? FACTORY_LIMITS.relayWakeTimeoutMs : FACTORY_LIMITS.relayTimeoutMs;
      const deadline = now() + timeoutMs;
      if (wakeRequested && target.status !== "running") {
        if (!(await wake(target, deadline))) return unreachable();
        const reloaded = await options.loadMachine(target.machineId);
        if (!reloaded) return unreachable();
        target = reloaded;
      }
      const resolution = options.substrates.resolveUpstream(
        { handle: target.handle, status: target.status, substrate: target.substrate as never,
          publicIPv4: target.publicIPv4, recoveryOldServerId: target.recoveryOldServerId, recoveryOldPublicIPv4: target.recoveryOldPublicIPv4,
          metalHostId: target.metalHostId, metalVmId: target.metalVmId, generation: target.generation },
        { path: FACTORY_DELIVER_PATH },
      );
      if (resolution.kind !== "upstream") return unreachable();
      const body = JSON.stringify(message);
      const { relaySecret } = buildFactoryMachineSecrets(target, options.platformSecret, target.runtimeTokenEpoch);
      const envelope = signFactoryEnvelope({
        targetMachineId: target.machineId, originSlot: deliverOptions.originSlot, type: message.type, body, secret: relaySecret, now: now(),
      });
      let response: Response;
      try {
        response = await fetchUpstream(resolution.upstream.url, {
          method: "POST",
          headers: withUpstreamCredentials(resolution.upstream, {
            host: "app.matrix-os.com",
            authorization: `Bearer ${upstreamBearerForMachine(target, options.platformSecret)}`,
            "content-type": "application/json",
            [FACTORY_ENVELOPE_HEADER]: encodeFactoryEnvelopeHeader(envelope),
          }),
          body,
          redirect: "error",
          signal: AbortSignal.timeout(Math.max(1_000, deadline - now())),
        }, resolution.upstream);
      } catch (error: unknown) {
        log(`delivery of ${message.type} to ${target.machineId} failed: ${error instanceof Error ? error.name : "unknown"}`);
        return unreachable();
      }
      let text: string | null;
      try {
        text = await readCappedText(response, MAX_RESPONSE_BYTES);
      } catch (error: unknown) {
        log(`delivery response from ${target.machineId} unreadable: ${error instanceof Error ? error.name : "unknown"}`);
        return unreachable();
      }
      if (text === null) return { status: 502, body: factoryErrorBody("internal_error") };
      if (!text) return { status: response.status };
      try {
        return { status: response.status, body: JSON.parse(text) as unknown };
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        return { status: response.ok ? 502 : response.status, body: factoryErrorBody("internal_error") };
      }
    },
  };
}
