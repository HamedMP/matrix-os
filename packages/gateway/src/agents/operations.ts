import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { AgentWaitInputSchema, AgentReadInputSchema, AgentEventPageInputSchema, AddReviewCommentsRequestSchema, InboxActRequestSchema, InboxListQuerySchema, SpawnRequestSchema, PickRaceRequestSchema, type AgentsErrorCode } from "@matrix-os/contracts/agents-orchestration";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { AgentsError } from "./errors.js";
import type { AgentOrchestrationServices } from "./services.js";

/** WS-4 errors as App OS codes (WS-2 contract: finer states live in result shapes, never error strings). */
const APP_OS_CODE: Record<AgentsErrorCode, "not_found" | "conflict" | "busy" | "unavailable" | "denied" | "too_large" | "invalid_request"> = {
  not_found: "not_found", stale_revision: "conflict", stale_approval: "conflict", wait_cycle: "conflict", conflict: "conflict", too_deep: "conflict",
  rate_limited: "busy", unavailable: "unavailable", feature_disabled: "unavailable", forbidden: "denied", payload_too_large: "too_large", invalid_request: "invalid_request",
};

/**
 * Serves the `agents.*` App OS operations (public-api/domains/agents.ts) over the same
 * services as the REST routes. Gate: `studio_v2_agents` (else `unavailable`), the one
 * configured owner (else `not_found`, as the routes), and for approve-scoped operations
 * an interactive owner session on top of the scope's human-only rule.
 */
export function registerAgentOperations(deps: {
  services: () => Promise<AgentOrchestrationServices | null>;
  ownerIds: readonly string[];
  env?: Record<string, string | undefined>;
}): void {
  const owners = [...new Set(deps.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const env = deps.env ?? process.env;

  async function run(principal: RequestPrincipal, ctx: OperationContext, human: boolean, operation: (s: AgentOrchestrationServices) => Promise<unknown>): Promise<AppOsCallReply> {
    try {
      if (!(await ctx.isEnabled("studio_v2_agents"))) return appOsFailure("unavailable");
      if (owners.length !== 1) return appOsFailure("unavailable");
      if (owners[0] !== principal.userId) return appOsFailure("not_found");
      if (human && !(principal.source === "jwt" || principal.source === "platform-verified" || (principal.source === "dev-default" && env.NODE_ENV !== "production"))) {
        return appOsFailure("denied");
      }
      const services = await deps.services();
      if (!services) return appOsFailure("unavailable");
      return { ok: true, result: await operation(services) };
    } catch (error: unknown) {
      if (error instanceof AgentsError) return appOsFailure(APP_OS_CODE[error.code] ?? "unavailable");
      console.warn("[agents] operation failed:", error instanceof Error ? error.name : "unknown_error");
      return appOsFailure("unavailable");
    }
  }

  registerOperationHandler("agents.inbox.list", (p, input, ctx) => run(p, ctx, false, (s) => s.inbox.list(s.ownerId, InboxListQuerySchema.parse(input))));
  registerOperationHandler("agents.inbox.counts", (p, _input, ctx) => run(p, ctx, false, (s) => s.inbox.counts(s.ownerId)));
  registerOperationHandler("agents.inbox.act", (p, input, ctx) => run(p, ctx, false, async (s) => ({ item: await s.inbox.act(s.ownerId, input.itemId, InboxActRequestSchema.parse(input.action)) })));
  registerOperationHandler("agents.nodes.read", (p, value, ctx) => run(p, ctx, false, (s) => {
    const input = AgentReadInputSchema.parse(value);
    return s.observations.read(s.ownerId, input.nodeId, input.lines);
  }));
  registerOperationHandler("agents.wait", (p, input, ctx) => run(p, ctx, false, (s) => s.observations.wait(s.ownerId, AgentWaitInputSchema.parse(input), ctx.signal)));
  registerOperationHandler("agents.events", (p, input, ctx) => run(p, ctx, false, (s) => s.observations.events(s.ownerId, AgentEventPageInputSchema.parse(input), ctx.signal)));
  registerOperationHandler("agents.spawn", (p, input, ctx) => run(p, ctx, false, (s) => s.spawn.spawn(s.ownerId, SpawnRequestSchema.parse(input), { kind: "user" })));
  registerOperationHandler("agents.nodes.list", (p, _input, ctx) => run(p, ctx, false, async (s) => ({ nodes: await s.nodes.list(s.ownerId) })));
  registerOperationHandler("agents.nodes.children", (p, input, ctx) => run(p, ctx, false, async (s) => ({ nodes: await s.spawn.children(s.ownerId, input.nodeId, input.tree ?? false) })));
  registerOperationHandler("agents.nodes.send", (p, input, ctx) => run(p, ctx, false, async (s) => {
    await s.nodes.send(s.ownerId, input.nodeId, input.text, { name: "you", tabId: "owner" });
    return { sent: true as const };
  }));
  registerOperationHandler("agents.nodes.stop", (p, input, ctx) => run(p, ctx, false, async (s) => {
    await s.nodes.stop(s.ownerId, input.nodeId);
    return { stopped: true as const };
  }));
  registerOperationHandler("agents.notes.list", (p, input, ctx) => run(p, ctx, false, (s) => s.nodes.notes(s.ownerId, input.nodeId)));
  registerOperationHandler("agents.notes.append", (p, input, ctx) => run(p, ctx, false, async (s) => ({ note: await s.nodes.appendNote(s.ownerId, input.nodeId, "you", input.text) })));
  registerOperationHandler("agents.waitGraph.get", (p, _input, ctx) => run(p, ctx, false, (s) => s.waitGraph.get(s.ownerId)));
  registerOperationHandler("agents.races.list", (p, _input, ctx) => run(p, ctx, false, async (s) => ({ races: await s.races.list(s.ownerId) })));
  registerOperationHandler("agents.races.get", (p, input, ctx) => run(p, ctx, false, async (s) => ({ race: await s.races.get(s.ownerId, input.raceId) })));
  registerOperationHandler("agents.races.pick", (p, input, ctx) => run(p, ctx, true, async (s) => ({ race: await s.races.pick(s.ownerId, input.raceId, PickRaceRequestSchema.parse(input.pick)) })));
  registerOperationHandler("agents.decisions.ask", (p, input, ctx) => run(p, ctx, false, async (s) => {
    // Callers here are the owner (CLI, SDK, apps); panes ask through the local terminal route.
    if (input.caller) throw new AgentsError("invalid_request");
    return { decision: await s.decisions.ask(s.ownerId, input, { kind: "owner" }) };
  }));
  registerOperationHandler("agents.decisions.get", (p, input, ctx) => run(p, ctx, false, async (s) => ({ decision: await s.decisions.get(s.ownerId, input.decisionId) })));
  registerOperationHandler("agents.decisions.choose", (p, input, ctx) => run(p, ctx, true, (s) => s.decisions.choose(s.ownerId, input.decisionId, input.choice)));
  registerOperationHandler("agents.broadcast", (p, input, ctx) => run(p, ctx, false, async (s) => ({ broadcast: await s.broadcasts.send(s.ownerId, input) })));
  registerOperationHandler("agents.reviewBatches.create", (p, input, ctx) => run(p, ctx, false, async (s) => ({ batch: await s.reviewBatches.create(s.ownerId, input) })));
  registerOperationHandler("agents.reviewBatches.get", (p, input, ctx) => run(p, ctx, false, async (s) => ({ batch: await s.reviewBatches.get(s.ownerId, input.batchId) })));
  registerOperationHandler("agents.reviewBatches.add", (p, input, ctx) => run(p, ctx, false, async (s) => ({ batch: await s.reviewBatches.add(s.ownerId, input.batchId, AddReviewCommentsRequestSchema.parse({ comments: input.comments }).comments) })));
  registerOperationHandler("agents.reviewBatches.send", (p, input, ctx) => run(p, ctx, false, async (s) => ({ batch: await s.reviewBatches.send(s.ownerId, input.batchId, input.nodeIds) })));
  registerOperationHandler("agents.approvals.decide", (p, input, ctx) => run(p, ctx, true, (s) => s.approvals.decide(s.ownerId, input.approvalId, input.decision, { kind: "human", via: "studio" })));
}
