import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { SetupImportError, type SetupImportService } from "./service.js";

function isInteractive(principal: RequestPrincipal, env: Record<string, string | undefined>): boolean {
  return principal.source === "jwt" || principal.source === "platform-verified" || (principal.source === "dev-default" && env.NODE_ENV !== "production");
}

/**
 * Serves `setupImport.*` (public-api/domains/setup-import.ts) for the one configured owner behind
 * `studio_v2_setup_import`. Import, undo and run control need an interactive owner session: nothing is
 * copied without the owner pressing Import. Errors are App OS codes; details stay in the logs.
 */
export function registerSetupImportOperations(deps: {
  service: () => Promise<SetupImportService | null>;
  ownerIds: readonly string[];
  env?: Record<string, string | undefined>;
}): void {
  const owners = [...new Set(deps.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const env = deps.env ?? process.env;

  async function run(principal: RequestPrincipal, ctx: OperationContext, human: boolean, operation: (s: SetupImportService, ownerId: string) => Promise<unknown>): Promise<AppOsCallReply> {
    try {
      if (!(await ctx.isEnabled("studio_v2_setup_import"))) return appOsFailure("unavailable");
      if (owners.length !== 1) return appOsFailure("unavailable");
      if (owners[0] !== principal.userId) return appOsFailure("not_found");
      if (human && (ctx.caller.kind !== "owner" || !isInteractive(principal, env))) return appOsFailure("denied");
      const service = await deps.service();
      if (!service) return appOsFailure("unavailable");
      return { ok: true, result: await operation(service, principal.userId) };
    } catch (error: unknown) {
      if (error instanceof SetupImportError) return appOsFailure(error.code);
      console.warn("[setup-import] operation failed:", error instanceof Error ? error.name : "unknown_error");
      return appOsFailure("unavailable");
    }
  }

  registerOperationHandler("setupImport.targets", (p, _input, ctx) => run(p, ctx, false, async (s, owner) => ({ items: await s.targets(owner) })));
  registerOperationHandler("setupImport.scan", (p, input, ctx) => run(p, ctx, false, (s, owner) => s.scan(owner, input.computerId)));
  registerOperationHandler("setupImport.runs.create", (p, input, ctx) => run(p, ctx, false, (s, owner) => s.createRun(owner, input.computerId, input.sources)));
  registerOperationHandler("setupImport.runs.get", (p, input, ctx) => run(p, ctx, false, (s, owner) => s.getRun(owner, input.runId)));
  registerOperationHandler("setupImport.runs.apply", (p, input, ctx) => run(p, ctx, true, (s, owner) => s.apply(owner, { runId: input.runId, baseRevision: input.baseRevision })));
  registerOperationHandler("setupImport.runs.undoItem", (p, input, ctx) => run(p, ctx, true, (s, owner) => s.undoItem(owner, input.runId, input.itemId)));
  registerOperationHandler("setupImport.runs.control", (p, input, ctx) => run(p, ctx, true, (s, owner) => s.control(owner, input)));
  registerOperationHandler("setupImport.runs.welcomeReport", (p, input, ctx) => run(p, ctx, false, (s, owner) => s.welcomeReport(owner, input.runId)));
}
