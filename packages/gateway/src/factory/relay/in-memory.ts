/**
 * In-process relay for local test mode and tests: every send is serialized to
 * JSON and parsed back with the contract schema (as on the wire), then handed
 * to the handler registered for the target slot. Unknown slots get 404.
 */
import { factoryErrorBody, parseFactoryRelayMessage, type FactoryRelayMessage } from "@matrix-os/contracts/factory";
import type { FactoryDeliverHandler, FactoryRelay, FactoryRelayResult } from "./types.js";

const MAX_SLOTS = 64;

export interface InMemoryFactoryRelay {
  /** A relay that sends as `originSlot`. */
  relay(originSlot: string): FactoryRelay;
  /** Receive deliveries for `slot`; returns an unregister function. Use `createFactoryDeliverDispatcher` for the role allowlist. */
  register(slot: string, handler: FactoryDeliverHandler): () => void;
  /** Drop every registration (shutdown). */
  clear(): void;
}

export function createInMemoryFactoryRelay(): InMemoryFactoryRelay {
  const handlers = new Map<string, FactoryDeliverHandler>();
  return {
    relay(originSlot) {
      return {
        async send(targetSlot: string, message: FactoryRelayMessage): Promise<FactoryRelayResult> {
          const handler = handlers.get(targetSlot);
          if (!handler) return { status: 404, body: factoryErrorBody("relay_target_unknown") };
          const parsed = parseFactoryRelayMessage(JSON.stringify(message));
          if (!parsed.ok) return { status: parsed.code === "payload_too_large" ? 413 : 400, body: factoryErrorBody(parsed.code) };
          const result = await handler(parsed.message, { slot: originSlot });
          // Round-trip the body as JSON too, so callers never share objects with the target.
          return result.body === undefined ? { status: result.status } : { status: result.status, body: JSON.parse(JSON.stringify(result.body)) };
        },
      };
    },
    register(slot, handler) {
      if (!handlers.has(slot) && handlers.size >= MAX_SLOTS) throw new Error("Too many in-memory factory relay slots");
      handlers.set(slot, handler);
      return () => {
        if (handlers.get(slot) === handler) handlers.delete(slot);
      };
    },
    clear() {
      handlers.clear();
    },
  };
}
