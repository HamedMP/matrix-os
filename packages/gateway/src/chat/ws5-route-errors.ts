import type { Context } from "hono";
import { CanonicalChatSafeErrorSchema, type CanonicalChatSafeError } from "@matrix-os/contracts";
import { isRequestPrincipalError, mapRequestPrincipalError } from "../request-principal.js";
import { CanonicalChatOrchestrationError, mapRepositoryError } from "./orchestration-errors.js";

/** Thrown when a WS-5 dependency (repository, gate, port) is missing: a 503, never a 404. */
export class Ws5UnavailableError extends Error {
  constructor(readonly reason: string) { super("Chat feature unavailable"); this.name = "Ws5UnavailableError"; }
}

export function ws5SafeError(code: CanonicalChatSafeError["code"], safeMessage: string, retryable = false) {
  return CanonicalChatSafeErrorSchema.parse({ code, safeMessage, retryable });
}

/** One mapper for every WS-5 chat route: typed errors in, `CanonicalChatSafeError` out, no raw text. */
export function ws5RouteFailure(context: Context, error: unknown, label: string) {
  if (error instanceof Error && error.name === "BodyLimitError") return context.json({ error: "Request body too large" }, 413);
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error, "Chat request failed");
    if (mapped.log) console.error(`[${label}] Request principal misconfigured:`, error.name);
    return context.json(mapped.body, mapped.status);
  }
  if (error instanceof SyntaxError || (typeof error === "object" && error !== null && "issues" in error)) {
    return context.json({ error: "Invalid request" }, 400);
  }
  if (error instanceof Ws5UnavailableError) {
    console.warn(`[${label}] Unavailable:`, error.reason);
    return context.json({ error: ws5SafeError("service_unavailable", "This chat feature is unavailable right now.", true) }, 503);
  }
  if (error instanceof CanonicalChatOrchestrationError) return context.json({ error: error.safeError }, error.status);
  try {
    mapRepositoryError(error);
  } catch (mapped: unknown) {
    if (mapped instanceof CanonicalChatOrchestrationError) return context.json({ error: mapped.safeError }, mapped.status);
  }
  console.error(`[${label}] Request failed:`, error instanceof Error ? error.name : "UnknownError");
  return context.json({ error: ws5SafeError("service_unavailable", "Chat is temporarily unavailable.", true) }, 503);
}
