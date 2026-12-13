import { CHAT_EXPECTED_TARGET_HEADER, CanonicalChatSafeErrorSchema, parseChatExpectedTargetHeader, type CanonicalChatSafeError } from "@matrix-os/contracts";
import type { Context, Hono, MiddlewareHandler } from "hono";
import {
  isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal, type RequestPrincipal,
} from "../request-principal.js";

export interface RuntimeIdentity {
  machineId: string | null;
  runtimeSlot: string;
}

export const processRuntimeIdentity = (): RuntimeIdentity => ({
  machineId: process.env.MATRIX_MACHINE_ID ?? null,
  runtimeSlot: process.env.MATRIX_RUNTIME_SLOT ?? "primary",
});

/** Strict for new bound operations. Compare only with the authenticated owner and server runtime. */
export function studioOwnerTargetError(c: Context, principal: RequestPrincipal, runtimeOwnerId: string | undefined,
  runtime: RuntimeIdentity = processRuntimeIdentity()): "invalid_request" | "forbidden" | "unavailable" | "conflict" | null {
  const expected = parseChatExpectedTargetHeader(c.req.header(CHAT_EXPECTED_TARGET_HEADER));
  if (expected.status !== "present") return "invalid_request";
  if (!isInteractiveOwnerPrincipal(c, principal) || principal.userId !== runtimeOwnerId) return "forbidden";
  if (!runtime.machineId) return "unavailable";
  const { ownerId, machineId, runtimeSlot } = expected.target;
  return ownerId === principal.userId && machineId === runtime.machineId && runtimeSlot === runtime.runtimeSlot ? null : "conflict";
}

function safeError(code: CanonicalChatSafeError["code"], safeMessage: string, retryable = false) {
  return { error: CanonicalChatSafeErrorSchema.parse({ code, safeMessage, retryable }) };
}

function refusalResponse(c: Context, refusal: ReturnType<typeof studioOwnerTargetError>): Response | null {
  switch (refusal) {
    case null: return null;
    case "invalid_request": return c.json({ error: "Invalid request" }, 400);
    case "forbidden": return c.json(safeError("authorization_failed", "This action requires the computer owner."), 403);
    case "conflict": return c.json(safeError("chat_unavailable", "This computer connection changed."), 409);
    case "unavailable": return c.json(safeError("service_unavailable", "Computer identity unavailable.", true), 503);
  }
}

/** Enforce the physical target on canonical reads that opt in to binding. */
export function boundChatReadRefusal(c: Context, principal: RequestPrincipal, runtimeOwnerId?: string): Response | null {
  if (c.req.header(CHAT_EXPECTED_TARGET_HEADER) === undefined) return null;
  c.header("Cache-Control", "private, no-store");
  return refusalResponse(c, studioOwnerTargetError(c, principal, runtimeOwnerId));
}

const mutations = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Legacy Chat callers may omit the header. A bound caller must match before it can dispatch. */
export function registerChatExpectedTargetGuard(app: Hono, runtimeOwnerId?: string): void {
  const guard: MiddlewareHandler = async (c, next) => {
    if (!mutations.has(c.req.method) || c.req.header(CHAT_EXPECTED_TARGET_HEADER) === undefined) return next();
    try {
      return refusalResponse(c, studioOwnerTargetError(c, requireRequestPrincipal(c), runtimeOwnerId)) ?? next();
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error, "Computer identity unavailable.");
      if (mapped.log) console.warn("[chat] Request principal unavailable:", error.name);
      return c.json(mapped.body, mapped.status);
    }
  };
  app.use("/api/chats", guard);
  app.use("/api/chats/*", guard);
}
