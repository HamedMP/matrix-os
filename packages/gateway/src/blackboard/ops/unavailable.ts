/**
 * Operations whose contract exists but whose backing module does not, yet
 * (spec 2797 → Operations to add). Each answers `unavailable`, the state a
 * block draws as "not available right now", so a view can already bind them.
 *
 * - TODO(2797): `integrations.query` needs a per-service App OS scope before
 *   a view may read an integration; `integrations/` is reached by apps through
 *   the bridge with their own capability policy, not by views.
 * - TODO(2797): `computers.*` need the owner's machine registry (hostd, owned
 *   machines), which the platform owns; the runtime gateway cannot list it.
 * - TODO(2797): `runs.*` need a run tree of coordinator sessions and their
 *   decision gates; `background-agent-runtime.ts` only starts and stops runs.
 * - TODO(2797): `org.apps.list` needs a reader of apps shared with the owner's
 *   organizations; `organization-drive/` holds files only.
 */
import { OpError, type CallHandler, type SubscribeHandler } from "./types.js";

const CALLS = ["integrations.query", "computers.list", "runs.get", "runs.decide", "runs.pause", "org.apps.list"] as const;
const STREAMS = ["computers.events", "runs.events"] as const;

export function unavailableOperations(): Record<string, CallHandler | SubscribeHandler> {
  const handlers: Record<string, CallHandler | SubscribeHandler> = {};
  for (const name of CALLS) handlers[name] = { kind: "call", run: async () => { throw new OpError("unavailable"); } };
  for (const name of STREAMS) handlers[name] = { kind: "subscribe", open: async () => { throw new OpError("unavailable"); } };
  return handlers;
}
