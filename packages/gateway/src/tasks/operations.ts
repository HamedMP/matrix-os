import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { AllTaskSourcesFailedError, createAssignedTasks } from "./assigned.js";
import type { BoardTaskReader } from "./board-reader.js";
import type { IntegrationReader } from "./external-issues.js";

/**
 * Serves `tasks.sources.list` and `tasks.assigned.list` (public-api/domains/tasks.ts, spec 2797) for this
 * computer's owner. The rows come from the owner's own connected accounts, so apps, views and access tokens
 * are refused. Errors are App OS codes; provider details stay in server logs.
 */
export function registerTaskOperations(deps: {
  ownerIds: readonly string[];
  /** The owner's integrations (platform-owned on customer machines); null when none are reachable. */
  integrations: IntegrationReader | null;
  /** Project boards; null without the owner database. */
  board: BoardTaskReader | null;
}): () => void {
  const owners = new Set(deps.ownerIds.map((id) => id.trim()).filter(Boolean));
  const tasks = createAssignedTasks({ integrations: deps.integrations, board: deps.board });

  async function run(principal: RequestPrincipal, ctx: OperationContext, work: (ownerId: string) => Promise<unknown>): Promise<AppOsCallReply> {
    try {
      if (!(await ctx.isEnabled("studio_v2_api")) || ctx.signal?.aborted) return appOsFailure("unavailable");
      if (ctx.caller.kind !== "owner" || principal.source === "api-token" || !owners.has(principal.userId)) return appOsFailure("denied");
      return { ok: true, result: await work(principal.userId) };
    } catch (error: unknown) {
      if (!(error instanceof AllTaskSourcesFailedError)) {
        console.warn("[tasks] operation failed", error instanceof Error ? error.name : "UnknownError");
      }
      return appOsFailure("unavailable");
    }
  }

  const releases = [
    registerOperationHandler("tasks.sources.list", (principal, _input, ctx) => run(principal, ctx, (ownerId) => tasks.sources(ownerId, ctx.signal))),
    registerOperationHandler("tasks.assigned.list", (principal, input, ctx) => run(principal, ctx, (ownerId) => tasks.page(ownerId, input, ctx.signal))),
  ];
  return () => { for (const release of releases.splice(0)) release(); };
}
