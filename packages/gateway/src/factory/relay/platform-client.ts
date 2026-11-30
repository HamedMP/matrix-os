/**
 * Relay through the platform (`POST /internal/factory/relay`) with this computer's runtime token and identity headers,
 * timing out past the platform's own deadline. Network failures and timeouts return a 503 `dispatch_unreachable`
 * result instead of throwing; bodies are never logged.
 */
import {
  FACTORY_LIMITS, FACTORY_RUNTIME_HEADERS, PLATFORM_FACTORY_PATHS, factoryErrorBody, type FactoryRelayMessage,
} from "@matrix-os/contracts/factory";
import { readBoundedBody } from "../../collaboration/scope-runtime-broker.js";
import type { FactoryRelay, FactoryRelayResult, FactoryRelaySendOptions } from "./types.js";

export interface PlatformFactoryRelayOptions {
  platformUrl: string;
  /** This computer's runtime token (per-machine on factory computers). */
  runtimeToken: string;
  machineId: string;
  slot: string;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

const MAX_RESPONSE_BYTES = 64 * 1024;

export function relayClientTimeoutMs(wake: boolean): number {
  return (wake ? FACTORY_LIMITS.relayWakeTimeoutMs : FACTORY_LIMITS.relayTimeoutMs) + FACTORY_LIMITS.relayClientMarginMs;
}

export function createPlatformFactoryRelay(options: PlatformFactoryRelayOptions): FactoryRelay {
  if (!options.platformUrl || !options.runtimeToken || !options.machineId || !options.slot) {
    throw new Error("Platform factory relay is not configured");
  }
  const url = new URL(PLATFORM_FACTORY_PATHS.relay, options.platformUrl).toString();
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((message: string) => console.warn(`[factory-relay] ${message}`));

  return {
    async send(targetSlot: string, message: FactoryRelayMessage, sendOptions: FactoryRelaySendOptions = {}): Promise<FactoryRelayResult> {
      const wake = sendOptions.wake ?? false;
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.runtimeToken}`,
            [FACTORY_RUNTIME_HEADERS.machineId]: options.machineId,
            [FACTORY_RUNTIME_HEADERS.runtimeSlot]: options.slot,
            "content-type": "application/json",
          },
          body: JSON.stringify({ targetSlot, message, wake }),
          redirect: "error",
          signal: AbortSignal.timeout(relayClientTimeoutMs(wake)),
        });
      } catch (error) {
        log(`relay of ${message.type} to ${targetSlot} failed: ${error instanceof Error ? error.name : "unknown"}`);
        return { status: 503, body: factoryErrorBody("dispatch_unreachable") };
      }
      let text: string;
      try {
        text = await readBoundedBody(response, MAX_RESPONSE_BYTES); // counts bytes and cancels the stream past the cap
      } catch (error) {
        log(`relay response for ${message.type} could not be read: ${error instanceof Error ? error.name : "unknown"}`);
        if (error instanceof RangeError) return { status: 502, body: factoryErrorBody("internal_error") };
        return { status: 503, body: factoryErrorBody("dispatch_unreachable") };
      }
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        log(`relay response for ${message.type} was not JSON (status ${response.status})`);
        return { status: response.ok ? 502 : response.status, body: factoryErrorBody("internal_error") };
      }
      // The platform answers 200 with the target's { status, body }; anything else is the platform's own status.
      if (response.ok && parsed && typeof parsed === "object" && typeof (parsed as { status?: unknown }).status === "number") {
        const relayed = parsed as { status: number; body?: unknown };
        return relayed.body === undefined ? { status: relayed.status } : { status: relayed.status, body: relayed.body };
      }
      return parsed === undefined ? { status: response.status } : { status: response.status, body: parsed };
    },
  };
}
