import type { Context } from "hono";
import { CHAT_EXPECTED_TARGET_HEADER } from "@matrix-os/contracts";
import { studioOwnerTargetError } from "../chat/expected-target.js";
import {
  isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal, type RequestPrincipal,
} from "../request-principal.js";

const targetErrors = {
  invalid_request: [400, "The request is invalid."],
  forbidden: [403, "This action requires an owner session."],
  conflict: [409, "This computer connection changed."],
  unavailable: [503, "Schedules are temporarily unavailable."],
} as const;

export function scheduleTargetError(c: Context, principal: RequestPrincipal, runtimeOwnerId: string | undefined, required: boolean) {
  if (!required && c.req.header(CHAT_EXPECTED_TARGET_HEADER) === undefined) return null;
  c.header("Cache-Control", "private, no-store");
  return studioOwnerTargetError(c, principal, runtimeOwnerId);
}

export function refuseBoundScheduleRead(c: Context, runtimeOwnerId: string | undefined, dataOwnerId?: string): Response | null {
  c.header("Cache-Control", "private, no-store");
  try {
    const principal = requireRequestPrincipal(c);
    const denied = scheduleTargetError(c, principal, runtimeOwnerId, true)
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
