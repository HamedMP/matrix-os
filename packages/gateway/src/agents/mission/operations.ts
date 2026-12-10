import { createGoalWorkerTarget } from "./goal-workers.js";
import os from "node:os";
import type { Kysely } from "kysely";
import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import type { ProviderManagedCreditObservation } from "@matrix-os/contracts";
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
import { readFleetAccountInventory, type ReadMissionFleetAccounts } from "./fleet-accounts.js";
import { readBoardPlacements } from "./placement-inventory.js";

const APP_OS_CODE: Record<AgentsErrorCode, "not_found" | "conflict" | "busy" | "unavailable" | "denied" | "too_large" | "invalid_request"> = {
  not_found: "not_found", stale_revision: "conflict", stale_approval: "conflict", wait_cycle: "conflict", conflict: "conflict", too_deep: "conflict",
  rate_limited: "busy", unavailable: "unavailable", feature_disabled: "unavailable", forbidden: "denied", payload_too_large: "too_large", invalid_request: "invalid_request",
};

export interface MissionServices {
  ownerId: string;
  board: BoardService;
  readVerifiedGoalWorkers?: ReturnType<typeof createGoalWorkerTarget>;
  rules: RulesService;
  pages: PagesService;
}

/** This computer's health from the OS (MC-6.1 thresholds); other computers and accounts come from WS-3/WS-15 sources. */
export function localFleetSource(computerId: string | null, sample: () => { load: number; cores: number; free: number; total: number } = () => ({
  load: os.loadavg()[0] ?? 0, cores: Math.max(1, os.cpus().length), free: os.freemem(), total: os.totalmem(),
}), runtimeSlot = "primary"): FleetSource {
  return {
    local: { computerId: computerId ?? "local", runtimeSlot },
    async computers() {
      const { load, cores, free, total } = sample();
      const cpuPct = Math.min(100, Math.round((load / cores) * 100));
      const ramPct = total > 0 ? Math.min(100, Math.round(((total - free) / total) * 100)) : null;
      const top = Math.max(cpuPct, ramPct ?? 0);
      const state: FleetComputer["state"] = top >= 90 ? "saturated" : top >= 70 ? "busy" : "ok";
      return [{ computerId: computerId ?? "local", name: runtimeSlot === "primary" ? "Main computer" : "This computer", state, cpuPct, ramPct, lastSeenAt: new Date().toISOString(), queuedCount: 0, saturatedSince: null }];
    },
    async accounts() {
      return null;
    },
  };
}

/** Builds the mission services over the owner database once WS-4 has started; the schema bootstraps on first use. */
export function missionServicesFactory(deps: {
  db: Kysely<unknown> | null;
  agents: () => Promise<AgentOrchestrationServices | null>;
  fleet?: FleetSource;
  runtimeSlot?: string;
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
        ownerId: agents.ownerId,
        readVerifiedGoalWorkers: createGoalWorkerTarget(db, { ownerId: agents.ownerId, computerId: agents.computerId, runtimeSlot: deps.runtimeSlot ?? "primary" }),
        board: createBoardService({ db, fleet: deps.fleet ?? localFleetSource(agents.computerId, undefined, deps.runtimeSlot), moveRunner: deps.moveRunner ?? null, provisioner: deps.provisioner, pricer: deps.pricer ?? null }),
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

/** The existing read-only Settings observation is bound to the funding runtime's owner. */
export interface MissionCreditSource {
  ownerId: string;
  read(options: { signal?: AbortSignal }): Promise<ProviderManagedCreditObservation>;
}

async function remainingCreditMinor(source: MissionCreditSource, signal?: AbortSignal): Promise<number | null> {
  try {
    const { usage } = await source.read({ signal });
    return usage.state === "current" ? Math.floor(usage.remainingMicrousd / 10_000) : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn("[mission] Fleet credit unavailable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/**
 * Serves the mission-control operations (public-api/domains/agents-mission.ts). Same gate as WS-4's operations plus
 * `agents_mission_control`; `agents.approve` operations need an interactive owner session (human-only scope).
 */
export function registerMissionOperations(deps: { services: () => Promise<MissionServices | null>; ownerIds: readonly string[]; managedCredit?: MissionCreditSource; readFleetAccounts?: ReadMissionFleetAccounts; env?: Record<string, string | undefined> }): void {
  const owners = [...new Set(deps.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const env = deps.env ?? process.env;

  async function run(principal: RequestPrincipal, ctx: OperationContext, human: boolean, operation: (s: MissionServices) => Promise<unknown>): Promise<AppOsCallReply> {
    try {
      if (!(await ctx.isEnabled("studio_v2_agents")) || !(await ctx.isEnabled("agents_mission_control"))) return appOsFailure("unavailable");
      if (owners.length !== 1) return appOsFailure("unavailable");
      if (owners[0] !== principal.userId) return appOsFailure("not_found");
      // Human-only acts need browser proof the App OS path cannot see (a CLI device-flow JWT looks the same): they are
      // served on /api/agents/mission/* (human-routes.ts). Only local dev with auth off may use them here.
      if (human && !(principal.source === "dev-default" && env.NODE_ENV !== "production")) {
        return appOsFailure("denied");
      }
      const services = await deps.services();
      if (!services) return appOsFailure("unavailable");
      if (services.ownerId !== principal.userId) return appOsFailure("not_found");
      return { ok: true, result: await operation(services) };
    } catch (error: unknown) {
      if (error instanceof AgentsError) return appOsFailure(APP_OS_CODE[error.code] ?? "unavailable");
      console.warn("[mission] operation failed:", error instanceof Error ? error.name : "unknown_error");
      return appOsFailure("unavailable");
    }
  }

  registerOperationHandler("agents.goals.list", (p, input, ctx) => run(p, ctx, false, s => s.board.listGoals(s.ownerId, input,
    () => readBoardPlacements(p, ctx, env.NODE_ENV !== "production"), ctx.readMissionGoalWorkers ? { read: ctx.readMissionGoalWorkers, signal: ctx.signal } : undefined)));
  registerOperationHandler("agents.goals.get", (p, input, ctx) => run(p, ctx, false, async s => {
    const result = await s.board.getGoal(s.ownerId, input.goalId, () => readBoardPlacements(p, ctx, env.NODE_ENV !== "production"),
      ctx.readMissionGoalWorkers ? { read: ctx.readMissionGoalWorkers, signal: ctx.signal } : undefined);
    if (input.includeWorkerSlots) return result;
    return { ...result, children: result.children.map(({ runtimeSlot: _slot, ...child }) => child) };
  }));
  registerOperationHandler("agents.programs.create", (p, input, ctx) => run(p, ctx, false, s => s.board.createProgram(s.ownerId, input)));
  registerOperationHandler("agents.goals.create", (p, input, ctx) => run(p, ctx, false, async (s) =>
    s.board.createGoal(s.ownerId, input, await readBoardPlacements(p, ctx, env.NODE_ENV !== "production"))));
  registerOperationHandler("agents.fleet.get", (p, input, ctx) => run(p, ctx, false, async (s) => {
    const placements = await readBoardPlacements(p, ctx, env.NODE_ENV !== "production");
    const credit = deps.managedCredit;
    const ownerRead = s.ownerId === p.userId && ctx.caller.kind === "owner"
      && (p.source === "jwt" || p.source === "platform-verified");
    const read = deps.readFleetAccounts;
    const accounts = ownerRead && read ? () => readFleetAccountInventory(read, s.ownerId, ctx.signal) : undefined;
    const [fleet, remaining] = await Promise.all([s.board.fleet(s.ownerId, placements, accounts),
      ownerRead && credit?.ownerId === p.userId ? remainingCreditMinor(credit, ctx.signal) : null]);
    if (!input.includeNullableAgentCounts && fleet.accounts.some(account => account.agentCount === null)) throw new AgentsError("unavailable");
    // The ledger reports a monthly spending cap, but does not report the pool's starting balance.
    const snapshot = remaining === null ? fleet : { ...fleet, creditMinor: remaining };
    if (input.includeAccountsSource) return snapshot;
    // Previously shipped Studio clients reject additional response fields.
    const { accountsSource: _accountsSource, ...legacy } = snapshot;
    return legacy;
  }));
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
  registerOperationHandler("agents.heavyQueue.list", (p, input, ctx) => run(p, ctx, false, async (s) => ({ items: await s.board.queued(s.ownerId, input.computerId) })));
  registerOperationHandler("agents.heavyQueue.startAnyway", (p, input, ctx) => run(p, ctx, true, (s) => s.board.startAnyway(s.ownerId, input.id)));
  registerOperationHandler("agents.heavyQueue.runElsewhere", (p, input, ctx) => run(p, ctx, true, (s) => s.board.runElsewhere(s.ownerId, input.id)));
  registerOperationHandler("agents.pages.get", (p, input, ctx) => run(p, ctx, false, (s) => s.pages.page(s.ownerId, input.lineageId, input.cursor)));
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
