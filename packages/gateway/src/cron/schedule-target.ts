import type { Context } from "hono";
import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { processRuntimeIdentity } from "../chat/expected-target.js";
import {
  isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal, type RequestPrincipal,
} from "../request-principal.js";

const targetErrors = {
  invalid_request: [400, "The request is invalid."],
  forbidden: [403, "This action requires an owner session."],
  conflict: [409, "This computer connection changed."],
  unavailable: [503, "Schedules are temporarily unavailable."],
} as const;

export function scheduleTargetError(c: Context, principal: RequestPrincipal, required: boolean) {
  const expected = parseChatExpectedTargetHeader(c.req.header(CHAT_EXPECTED_TARGET_HEADER));
  if (expected.status === "absent" && !required) return null;
  if (expected.status !== "present") return "invalid_request";
  if (!isInteractiveOwnerPrincipal(c, principal)) return "forbidden";
  const runtime = processRuntimeIdentity();
  if (!runtime.machineId) return "unavailable";
  const { ownerId, machineId, runtimeSlot } = expected.target;
  return ownerId === principal.userId && machineId === runtime.machineId && runtimeSlot === runtime.runtimeSlot
    ? null : "conflict";
}

export function refuseBoundScheduleRead(c: Context, dataOwnerId?: string): Response | null {
  c.header("Cache-Control", "private, no-store");
  try {
    const principal = requireRequestPrincipal(c);
    const denied = scheduleTargetError(c, principal, true)
      ?? (dataOwnerId && dataOwnerId !== principal.userId ? "forbidden" : null);
    if (!denied) return null;
    const [status, message] = targetErrors[denied];
    return c.json({ error: message }, status);
  } catch (error: unknown) {
    if (!isRequestPrincipalError(error)) throw error;
    const mapped = mapRequestPrincipalError(error, "Schedules are temporarily unavailable.");
    if (mapped.log) console.error("[schedules] Request principal unavailable:", error.name);
    return c.json(mapped.body, mapped.status);
  }
}
