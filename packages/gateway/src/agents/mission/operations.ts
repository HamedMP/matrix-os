import { createReports } from "./reports.js";
import { createConductor } from "./conductor.js";
import os from "node:os";
import type { Kysely } from "kysely";
import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import type { FleetComputer } from "@matrix-os/contracts/agents-mission";
import type { AgentsErrorCode } from "@matrix-os/contracts/agents-orchestration";
import { registerOperationHandler, type OperationContext } from "../../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../../request-principal.js";
import { AgentsError } from "../errors.js";
import type { AgentOrchestrationServices } from "../services.js";
import { createBoardService, type BoardService, type FleetSource, type JobComputerPricer, type MoveRunner } from "./board-service.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "./database.js";
import { createPagesService, type PagesService } from "./pages-service.js";
import { createRulesService, type RulesService } from "./rules-service.js";

const APP_OS_CODE: Record<AgentsErrorCode, "not_found" | "conflict" | "busy" | "unavailable" | "denied" | "too_large" | "invalid_request"> = {
  not_found: "not_found", stale_revision: "conflict", stale_approval: "conflict", wait_cycle: "conflict", conflict: "conflict", too_deep: "conflict",
  rate_limited: "busy", unavailable: "unavailable", feature_disabled: "unavailable", forbidden: "denied", payload_too_large: "too_large", invalid_request: "invalid_request",
};

export interface MissionServices {
  ownerId: string;
  computerId?: string;
  reports?: ReturnType<typeof createReports>;
  conductor?: ReturnType<typeof createConductor>;
  board: BoardService;
  rules: RulesService;
  pages: PagesService;
}

/** This computer's health from the OS (MC-6.1 thresholds); other computers and accounts come from WS-3/WS-15 sources. */
export function localFleetSource(computerId: string | null, sample: () => { load: number; cores: number; free: number; total: number } = () => ({
  load: os.loadavg()[0] ?? 0, cores: Math.max(1, os.cpus().length), free: os.freemem(), total: os.totalmem(),
})): FleetSource {
  return {
    async computers() {
      const { load, cores, free, total } = sample();
      const cpuPct = Math.min(100, Math.round((load / cores) * 100));
      const ramPct = total > 0 ? Math.min(100, Math.round(((total - free) / total) * 100)) : null;
      const top = Math.max(cpuPct, ramPct ?? 0);
      const state: FleetComputer["state"] = top >= 90 ? "saturated" : top >= 70 ? "busy" : "ok";
      return [{ computerId: computerId ?? "local", name: "This computer", state, cpuPct, ramPct, lastSeenAt: new Date().toISOString(), queuedCount: 0, saturatedSince: null }];
    },
    async accounts() {
      return [];
    },
  };
}

/** Builds the mission services over the owner database once WS-4 has started; the schema bootstraps on first use. */
export function missionServicesFactory(deps: {
  db: Kysely<unknown> | null;
  homePath?: string;
  agents: () => Promise<AgentOrchestrationServices | null>;
  fleet?: FleetSource;
  moveRunner?: MoveRunner | null;
  pricer?: JobComputerPricer | null;
  provisioner?: import("@matrix-os/contracts/work-computers").WorkComputerProvisioner | null;
}): () => Promise<MissionServices | null> {
  let ready: Promise<MissionServices | null> | null = null;
  return async () => {
    const agents = await deps.agents();
    if (!agents || !deps.db) return null;
    ready ??= (async () => {
      const db = deps.db as Kysely<MissionDatabase>;
      await bootstrapMissionDatabase(db);
      return {
        ownerId: agents.ownerId, computerId: agents.computerId ?? "local",
        conductor: createConductor(db), reports: createReports(db, agents, deps.homePath),
        board: createBoardService({ db, fleet: deps.fleet ?? localFleetSource(agents.computerId), moveRunner: deps.moveRunner ?? null, provisioner: deps.provisioner, pricer: deps.pricer ?? null }),
        rules: createRulesService({ db, decisions: agents.approvalDecisions }),
        pages: createPagesService({ db, decisions: agents.approvalDecisions, send: (ownerId, nodeId, text) => agents.nodes.send(ownerId, nodeId, text, { name: "you", tabId: "owner" }) }),
      };
    })().catch((error: unknown) => {
      ready = null;
      throw error;
    });
    return ready;
  };
}

/**
 * Serves the mission-control operations (public-api/domains/agents-mission.ts). Same gate as WS-4's operations plus
 * `agents_mission_control`; `agents.approve` operations need an interactive owner session (human-only scope).
 */
export function registerMissionOperations(deps: { services: () => Promise<MissionServices | null>; ownerIds: readonly string[]; env?: Record<string, string | undefined> }): void {
  const owners = [...new Set(deps.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const env = deps.env ?? process.env;

  async function run(principal: RequestPrincipal, ctx: OperationContext, human: boolean, operation: (s: MissionServices) => Promise<unknown>): Promise<AppOsCallReply> {
    try {
      if (!(await ctx.isEnabled("studio_v2_agents")) || !(await ctx.isEnabled("agents_mission_control"))) return appOsFailure("unavailable");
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
      console.warn("[mission] operation failed:", error instanceof Error ? error.name : "unknown_error");
      return appOsFailure("unavailable");
    }
  }

  registerOperationHandler("agents.goals.list", (p, input, ctx) => run(p, ctx, false, (s) => s.board.listGoals(s.ownerId, input)));
  registerOperationHandler("agents.goals.get", (p, input, ctx) => run(p, ctx, false, async (s) => {
    const detail = await s.board.getGoal(s.ownerId, input.goalId);
    if (!detail.plan || !s.conductor) return detail;
    return { ...detail, orchestration: await s.conductor.status(s.ownerId, input.goalId, detail.goal.revision) };
  }));
  registerOperationHandler("agents.goals.create", (p, input, ctx) => run(p, ctx, false, (s) => s.board.createGoal(s.ownerId, input)));
  registerOperationHandler("agents.fleet.get", (p, _input, ctx) => run(p, ctx, false, (s) => s.board.fleet(s.ownerId)));
  registerOperationHandler("agents.moves.list", (p, _input, ctx) => run(p, ctx, false, async (s) => ({ moves: await s.board.listMoves(s.ownerId) })));
  registerOperationHandler("agents.moves.options", (p, input, ctx) => run(p, ctx, false, (s) => s.board.moveOptions(s.ownerId, input.nodeId)));
  registerOperationHandler("agents.moves.start", (p, input, ctx) => run(p, ctx, true, async (s) => ({ moves: await s.board.startMoves(s.ownerId, input) })));
  registerOperationHandler("agents.moves.get", (p, input, ctx) => run(p, ctx, false, (s) => s.board.getMove(s.ownerId, input.moveId)));
  registerOperationHandler("agents.moves.cancel", (p, input, ctx) => run(p, ctx, false, (s) => s.board.cancelMove(s.ownerId, input.moveId, input.baseRevision)));
  registerOperationHandler("agents.rules.list", (p, _input, ctx) => run(p, ctx, false, (s) => s.rules.list(s.ownerId)));
  registerOperationHandler("agents.rules.create", (p, input, ctx) => run(p, ctx, true, (s) => s.rules.create(s.ownerId, input, "studio")));
  registerOperationHandler("agents.rules.revoke", (p, input, ctx) => run(p, ctx, false, (s) => s.rules.revoke(s.ownerId, input)));
  registerOperationHandler("agents.activity.get", (p, _input, ctx) => run(p, ctx, false, async (s) => {
    const { rules } = await s.rules.list(s.ownerId);
    return s.pages.activity(s.ownerId, { count: rules.length, uses: rules.reduce((sum, rule) => sum + rule.useCount, 0) });
  }));
  registerOperationHandler("agents.activity.decide", (p, input, ctx) => run(p, ctx, true, (s) => s.pages.decide(s.ownerId, input.approvalId, input.decision)));
  registerOperationHandler("agents.report", (p, input, ctx) => run(p, ctx, false, (s) => {
    if (!s.reports) throw new AgentsError("unavailable");
    return s.reports.record(s.ownerId, input);
  }));
  registerOperationHandler("agents.heavy", (p, input, ctx) => run(p, ctx, false, (s) => s.board.heavy(s.ownerId, s.computerId ?? "local", input)));
  registerOperationHandler("agents.heavyQueue.list", (p, input, ctx) => run(p, ctx, false, async (s) => ({ items: await s.board.queued(s.ownerId, input.computerId) })));
  registerOperationHandler("agents.heavyQueue.startAnyway", (p, input, ctx) => run(p, ctx, true, (s) => s.board.startAnyway(s.ownerId, input.id)));
  registerOperationHandler("agents.heavyQueue.runElsewhere", (p, input, ctx) => run(p, ctx, true, (s) => s.board.runElsewhere(s.ownerId, input.id)));
  registerOperationHandler("agents.pages.get", (p, input, ctx) => run(p, ctx, false, (s) => s.pages.page(s.ownerId, input.lineageId)));
  registerOperationHandler("agents.pages.send", (p, input, ctx) => run(p, ctx, false, (s) => s.pages.send(s.ownerId, input)));
  registerOperationHandler("agents.refs.search", (p, input, ctx) => run(p, ctx, false, async (s) => ({ targets: await s.pages.search(s.ownerId, input.q) })));
  registerOperationHandler("agents.backlinks.list", (p, input, ctx) => run(p, ctx, false, async (s) => ({ backlinks: await s.pages.backlinks(s.ownerId, input.lineageId) })));
  registerOperationHandler("agents.capacity.get", (p, _input, ctx) => run(p, ctx, false, (s) => s.board.capacity(s.ownerId)));
  registerOperationHandler("agents.capacity.reclaim", (p, input, ctx) => run(p, ctx, true, (s) => s.board.reclaim(s.ownerId, input)));
  registerOperationHandler("agents.capacity.dismiss", (p, input, ctx) => run(p, ctx, false, (s) => s.board.dismissReclaim(s.ownerId, input.proposalId, input.baseRevision)));
  registerOperationHandler("agents.capacity.quoteJobComputer", (p, input, ctx) => run(p, ctx, false, (s) => s.board.quoteJobComputer(s.ownerId, input)));
  registerOperationHandler("agents.capacity.createJobComputer", (p, input, ctx) => run(p, ctx, true, (s) => s.board.createJobComputer(s.ownerId, input)));
  registerOperationHandler("agents.capacity.resumeArchive", (p, input, ctx) => run(p, ctx, true, (s) => s.board.resumeArchive(s.ownerId, input)));
  registerOperationHandler("agents.capacity.keepArchive", (p, input, ctx) => run(p, ctx, false, (s) => s.board.keepArchive(s.ownerId, input.jobComputerId)));
}
