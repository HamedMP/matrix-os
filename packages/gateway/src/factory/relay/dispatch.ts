/**
 * Route a delivered message to its handler after the role allowlist check, so
 * the deliver route and the in-memory relay refuse the same messages the same way.
 */
import {
  FactoryError, factoryErrorBody, factoryMessageAllowedFor,
  type FactoryComputerRole, type FactoryRelayMessage,
} from "@matrix-os/contracts/factory";
import type { FactoryDeliverHandler, FactoryDeliverHandlers, FactoryRelayResult } from "./types.js";

export function createFactoryDeliverDispatcher(options: {
  role: FactoryComputerRole;
  handlers: FactoryDeliverHandlers;
  log?: (message: string, error?: unknown) => void;
}): FactoryDeliverHandler {
  const log = options.log ?? ((message: string, error?: unknown) => console.error(`[factory-deliver] ${message}`, error instanceof Error ? error.message : ""));
  return async (message: FactoryRelayMessage, origin): Promise<FactoryRelayResult> => {
    const handler = options.handlers[message.type] as FactoryDeliverHandler | undefined;
    if (!factoryMessageAllowedFor(options.role, message.type) || !handler) {
      return { status: 403, body: factoryErrorBody("message_type_not_allowed") };
    }
    try {
      return await handler(message, origin);
    } catch (error) {
      if (error instanceof FactoryError) return { status: error.status, body: factoryErrorBody(error.code) };
      log(`handler for ${message.type} failed`, error);
      return { status: 500, body: factoryErrorBody("internal_error") };
    }
  };
}
