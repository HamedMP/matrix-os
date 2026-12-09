import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { OwnerRateLimiter, type ComputeNodesService } from "./service.js";
import { ComputeStoreError, type ComputeStoreErrorCode } from "./store.js";

const APP_OS_CODE: Record<ComputeStoreErrorCode, "not_found" | "conflict" | "busy" | "unavailable"> = {
  not_found: "not_found", conflict: "conflict", code_expired: "not_found", capacity: "busy", unavailable: "unavailable",
};

/** Human principals: an interactive owner session, never an access token (approve is human-only). */
function isInteractive(principal: RequestPrincipal, env: Record<string, string | undefined>): boolean {
  return principal.source === "jwt" || principal.source === "platform-verified" || (principal.source === "dev-default" && env.NODE_ENV !== "production");
}

/**
 * Serves `computeNodes.*` (public-api/domains/compute-nodes.ts) for the one configured owner behind
 * `studio_v2_compute_nodes`. Lookups and decisions are rate-limited per owner (a typed code cannot be
 * brute-forced) and need an interactive owner session. Errors are App OS codes; details stay in logs.
 */
export function registerComputeNodeOperations(deps: {
  service: () => Promise<ComputeNodesService | null>;
  ownerIds: readonly string[];
  env?: Record<string, string | undefined>;
  limiter?: OwnerRateLimiter;
}): void {
  const owners = [...new Set(deps.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const env = deps.env ?? process.env;
  const limiter = deps.limiter ?? new OwnerRateLimiter(30, 60_000);

  async function run(principal: RequestPrincipal, ctx: OperationContext, gate: { human?: boolean; limited?: boolean }, operation: (s: ComputeNodesService, ownerId: string) => Promise<unknown>): Promise<AppOsCallReply> {
    try {
      if (!(await ctx.isEnabled("studio_v2_compute_nodes"))) return appOsFailure("unavailable");
      if (owners.length !== 1) return appOsFailure("unavailable");
      if (owners[0] !== principal.userId) return appOsFailure("not_found");
      if (gate.human && (ctx.caller.kind !== "owner" || !isInteractive(principal, env))) return appOsFailure("denied");
      if (gate.limited && !limiter.allow(principal.userId)) return appOsFailure("busy");
      const service = await deps.service();
      if (!service) return appOsFailure("unavailable");
      return { ok: true, result: await operation(service, principal.userId) };
    } catch (error: unknown) {
      if (error instanceof ComputeStoreError) return appOsFailure(APP_OS_CODE[error.code]);
      console.warn("[compute-nodes] operation failed:", error instanceof Error ? error.name : "unknown_error");
      return appOsFailure("unavailable");
    }
  }

  registerOperationHandler("computeNodes.installCommand", (p, input, ctx) => run(p, ctx, {}, (s, owner) => s.installCommand(owner, input)));
  registerOperationHandler("computeNodes.enrollments.lookup", (p, input, ctx) => run(p, ctx, { human: true, limited: true }, (s, owner) => s.store.lookup(owner, input.userCode)));
  registerOperationHandler("computeNodes.enrollments.decide", (p, input, ctx) => run(p, ctx, { human: true, limited: true }, (s, owner) => s.store.decide(owner, input.userCode, input.decision)));
  registerOperationHandler("computeNodes.readiness", (p, input, ctx) => run(p, ctx, {}, (s, owner) => s.readiness(owner, input.nodeId)));
  registerOperationHandler("computeNodes.list", (p, _input, ctx) => run(p, ctx, {}, async (s, owner) => ({ items: await s.store.list(owner) })));
  registerOperationHandler("computeNodes.update", (p, input, ctx) => run(p, ctx, {}, (s, owner) => s.store.update(owner, input)));
  registerOperationHandler("computeNodes.remove", (p, input, ctx) => run(p, ctx, { human: true }, async (s, owner) => {
    await s.store.remove(owner, input);
    return { removed: true as const };
  }));
}
