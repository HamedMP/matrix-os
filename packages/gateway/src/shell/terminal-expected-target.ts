import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import type { Context, MiddlewareHandler } from "hono";
import { processRuntimeIdentity, type RuntimeIdentitySource } from "../chat/expected-target.js";
import type { RequestPrincipal } from "../request-principal.js";

/** Chooser writes carry the exact binding the host used for inventory. Older callers omit the header. */
export function terminalExpectedTargetGuard(
  getPrincipal: (context: Context) => RequestPrincipal,
  runtimeIdentity: RuntimeIdentitySource = processRuntimeIdentity,
): MiddlewareHandler {
  return async (context, next) => {
    const header = parseChatExpectedTargetHeader(context.req.header(CHAT_EXPECTED_TARGET_HEADER));
    if (header.status === "absent") return next();
    if (header.status === "invalid") return context.json({ error: "invalid_request" }, 400);
    const runtime = runtimeIdentity();
    if (!runtime.machineId) return context.json({ error: "runtime_unavailable" }, 503);
    const { ownerId, machineId, runtimeSlot } = header.target;
    if (ownerId !== getPrincipal(context).userId || machineId !== runtime.machineId || runtimeSlot !== runtime.runtimeSlot) {
      return context.json({ error: "target_changed" }, 409);
    }
    return next();
  };
}
