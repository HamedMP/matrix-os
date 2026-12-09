import type { Context, Hono, MiddlewareHandler } from "hono";
import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader, type ChatDefaultsWriteTarget } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { Ws5UnavailableError, ws5RouteFailure, ws5SafeError } from "./ws5-route-errors.js";

/** This gateway's physical computer, as its system info reports it (`runtime.machineId`, `runtime.runtimeSlot`). */
export interface RuntimeIdentity {
  machineId: string | null;
  runtimeSlot: string;
}
export type RuntimeIdentitySource = () => RuntimeIdentity;

export const processRuntimeIdentity: RuntimeIdentitySource = () => ({
  machineId: process.env.MATRIX_MACHINE_ID ?? null, runtimeSlot: process.env.MATRIX_RUNTIME_SLOT ?? "primary",
});

/**
 * A guarded write names the owner and computer it is for (D61 `expectedTarget`, spec 2798 §3.6); the cookie-routed
 * request may have reached another one. Returns a 409 `chat_unavailable` response unless all three match, null when
 * they do. Throws `Ws5UnavailableError` (503) when this runtime does not know its machine.
 */
export function expectedTargetRefusal(
  context: Context,
  principal: RequestPrincipal,
  target: ChatDefaultsWriteTarget,
  here: RuntimeIdentity,
  safeMessage: string,
) {
  if (!here.machineId) throw new Ws5UnavailableError("runtime machine identity missing");
  if (target.ownerId === principal.userId && target.machineId === here.machineId && target.runtimeSlot === here.runtimeSlot) return null;
  return context.json({ error: ws5SafeError("chat_unavailable", safeMessage) }, 409);
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LABEL = "chat/expected-target";

/**
 * Refuses a mutating Chat request whose `x-matrix-expected-target` is not this owner and computer, before any route
 * handler (and so any write or harness start) runs. Without the header the request is unchanged (older clients).
 * Reads, HEAD and WebSocket upgrades (GET) are not checked. Runs after the app-level auth middleware.
 */
export function createChatExpectedTargetGuard(options: {
  getPrincipal(context: Context): RequestPrincipal;
  runtimeIdentity?: RuntimeIdentitySource;
}): MiddlewareHandler {
  const runtimeIdentity = options.runtimeIdentity ?? processRuntimeIdentity;
  return async (context, next) => {
    if (!MUTATING.has(context.req.method)) return next();
    const header = parseChatExpectedTargetHeader(context.req.header(CHAT_EXPECTED_TARGET_HEADER));
    if (header.status === "absent") return next();
    if (header.status === "invalid") return context.json({ error: "Invalid request" }, 400);
    try {
      const refused = expectedTargetRefusal(context, options.getPrincipal(context), header.target, runtimeIdentity(),
        "This computer or account changed. Reload Chat and try again.");
      if (refused) return refused;
    } catch (error: unknown) {
      return ws5RouteFailure(context, error, LABEL);
    }
    return next();
  };
}

/** Mount once, ahead of every Chat router: `/api/chats/*` also matches `/api/chats`. */
export function registerChatExpectedTargetGuard(app: Hono, options: Parameters<typeof createChatExpectedTargetGuard>[0]): void {
  app.use("/api/chats/*", createChatExpectedTargetGuard(options));
}
