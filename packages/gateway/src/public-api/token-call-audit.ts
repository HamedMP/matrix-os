import { appOsFailure, type AppOsScope } from "@matrix-os/contracts/app-os";
import type { ExternalActionInput, ExternalActionLog } from "./external-action-log.js";
import { createTokenRateLimiter } from "./rate-limit.js";
import { decideTokenCall } from "./token-admission.js";
import type { PublicApiCaller, PublicApiDeps } from "./routes.js";

type TokenCaller = Extract<PublicApiCaller, { kind: "token" }>;

/** A short, path-free summary of what a call targets, for the activity log. */
function targetSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const parts = Object.entries(input as Record<string, unknown>)
    .filter(([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    .slice(0, 4).map(([key, value]) => `${key}=${String(value).slice(0, 40)}`);
  return parts.join(" ").replace(/\/(?:home|Users|root)\/[^\s]*/g, "~").slice(0, 200);
}

export function logAuditWriteFailure(error: unknown): void {
  console.warn("[public-api] audit write failed", error instanceof Error ? error.name : "UnknownError");
}

/** REST calls and SSE opens consume the same per-token budget before touching the owner DB. */
export function createTokenCallAuditor(deps: Pick<PublicApiDeps, "runtimeSlot" | "auditLog">) {
  const limiter = createTokenRateLimiter();
  const runtimeSlot = deps.runtimeSlot ?? "primary";
  return async (caller: TokenCaller, operation: string, input: unknown, scope: AppOsScope): Promise<
    { ok: true; log: ExternalActionLog; entry: ExternalActionInput } | ReturnType<typeof appOsFailure>
  > => {
    const { claims } = caller;
    if (!limiter.take(claims.tid)) return appOsFailure("busy");
    const log = deps.auditLog ? await deps.auditLog().catch((error: unknown) => {
      console.warn("[public-api] audit log unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }) : null;
    if (!log) return appOsFailure("unavailable");

    const entry = {
      tokenId: claims.tid, tokenName: claims.tname, operation, targetSummary: targetSummary(input), computer: runtimeSlot,
    };
    if (!decideTokenCall({ claims, operation, scope, runtimeSlot }).allowed) {
      await log.record(entry, "denied", "denied").catch(logAuditWriteFailure);
      return appOsFailure("denied");
    }
    return { ok: true, log, entry };
  };
}

export type TokenCallAuditor = ReturnType<typeof createTokenCallAuditor>;
