import type {
  AgentPage, Backlink, BoardGoalCreateRequest, CapacityOverview, FleetSnapshot, GoalDetail, GoalSummary, GoalsListRequest, GoalsListResponse, HeavyQueueItem, JobComputer, JobComputerQuote,
  MentionTarget, MissionActivity, Move, MoveOptionsResponse, MoveRequest, PageSendRequest, PermissionRule, PermissionRuleCreateRequest,
  PermissionRulesResponse, ReclaimProposal,
} from "@matrix-os/contracts/agents-mission";
import type { GatewayNamespaces } from "../namespaces.js";
import type { CallOptions } from "../transport.js";

/**
 * Mission control, agent pages and capacity: the `agents.*` operations of spec 2782 mission-control.md,
 * block-model.md and capacity-and-job-computers.md. `@matrix-os/ui/mission-control` ships an in-memory
 * fixture for tests; the gateway serves the same shapes through the WS-2 operation registry.
 */
export interface AgentsMissionClient {
  goals: {
    create(input: BoardGoalCreateRequest, options?: CallOptions): Promise<GoalSummary>;
    list(input?: GoalsListRequest, options?: CallOptions): Promise<GoalsListResponse>;
    get(input: { goalId: string }, options?: CallOptions): Promise<GoalDetail>;
  };
  fleet: { get(options?: CallOptions): Promise<FleetSnapshot> };
  moves: {
    list(options?: CallOptions): Promise<Move[]>;
    options(input: { nodeId: string }, options?: CallOptions): Promise<MoveOptionsResponse>;
    /** `agents.nodes.move`: idempotent on `clientRequestId`. */
    start(input: MoveRequest, options?: CallOptions): Promise<Move[]>;
    get(input: { moveId: string }, options?: CallOptions): Promise<Move>;
    cancel(input: { moveId: string; baseRevision: number }, options?: CallOptions): Promise<Move>;
  };
  permissionRules: {
    list(options?: CallOptions): Promise<PermissionRulesResponse>;
    /** Always allow…: creates the rule and approves the current prompt once, in one transaction. */
    create(input: PermissionRuleCreateRequest, options?: CallOptions): Promise<PermissionRule>;
    revoke(input: { ruleId: string; baseRevision: number }, options?: CallOptions): Promise<PermissionRulesResponse>;
  };
  activity: {
    get(options?: CallOptions): Promise<MissionActivity>;
    /** A person's answer to a permission card; the gateway resolves digest and revision server-side (human-only scope). */
    decide(input: { approvalId: string; decision: "allow_once" | "allow_session" | "deny" }, options?: CallOptions): Promise<{ decided: true }>;
  };
  heavyQueue: {
    list(input: { computerId?: string }, options?: CallOptions): Promise<HeavyQueueItem[]>;
    /** Respects the computer's slot limit: refused with `slot_limit` when every slot is busy. */
    startAnyway(input: { id: string }, options?: CallOptions): Promise<HeavyQueueItem>;
    /** Spawns only: re-queues the spawn on `runOnComputerName`, a computer of the same owner with headroom. */
    runElsewhere(input: { id: string }, options?: CallOptions): Promise<HeavyQueueItem>;
  };
  pages: {
    get(input: { lineageId: string; cursor?: string }, options?: CallOptions): Promise<AgentPage>;
    send(input: PageSendRequest, options?: CallOptions): Promise<{ sent: true; blockId: string }>;
  };
  refs: { search(input: { q: string; lineageId?: string }, options?: CallOptions): Promise<MentionTarget[]> };
  backlinks: { list(input: { lineageId: string }, options?: CallOptions): Promise<Backlink[]> };
  capacity: {
    get(options?: CallOptions): Promise<CapacityOverview>;
    reclaim(input: { proposalId: string; itemIds: string[]; baseRevision: number }, options?: CallOptions): Promise<ReclaimProposal>;
    dismiss(input: { proposalId: string; baseRevision: number }, options?: CallOptions): Promise<ReclaimProposal>;
    quoteJobComputer(input: { goalId: string; jobLabel: string }, options?: CallOptions): Promise<JobComputerQuote>;
    /** Owner-only: records the approved request; provisioning is WS-15's and is never started by an agent. */
    createJobComputer(input: { quoteId: string; clientRequestId: string }, options?: CallOptions): Promise<JobComputer>;
    /** Owner-only: restores the archived worktree bundle and agent pages on one of the owner's computers (JC-5). */
    resumeArchive(input: { jobComputerId: string; computerId: string; clientRequestId: string }, options?: CallOptions): Promise<{ queued: true }>;
    /** Owner-only: drops the archive's expiry ("Keep forever"). */
    keepArchive(input: { jobComputerId: string }, options?: CallOptions): Promise<JobComputer>;
  };
}

const adapters = new WeakMap<object, AgentsMissionClient>();

/**
 * The transport-backed `AgentsMissionClient` over a computer's generated `agents.*` namespace
 * (`client.computer(slot)` or the root client for this computer). One adapter per client.
 */
export function createAgentsMissionClient(computer: Pick<GatewayNamespaces, "agents">): AgentsMissionClient {
  const cached = adapters.get(computer);
  if (cached) return cached;
  const a = computer.agents;
  const client: AgentsMissionClient = {
    goals: {
      list: (input, o) => a.goals.list(input ?? {}, o),
      get: (input, o) => a.goals.get(input, o),
      create: (input, o) => a.goals.create(input, o),
    },
    fleet: { get: (o) => a.fleet.get({}, o) },
    moves: {
      list: async (o) => (await a.moves.list({}, o)).moves,
      options: (input, o) => a.moves.options(input, o),
      start: async (input, o) => (await a.moves.start(input, o)).moves,
      get: (input, o) => a.moves.get(input, o),
      cancel: (input, o) => a.moves.cancel(input, o),
    },
    permissionRules: { list: (o) => a.rules.list({}, o), create: (input, o) => a.rules.create(input, o), revoke: (input, o) => a.rules.revoke(input, o) },
    activity: { get: (o) => a.activity.get({}, o), decide: (input, o) => a.activity.decide(input, o) },
    heavyQueue: {
      list: async (input, o) => (await a.heavyQueue.list(input, o)).items,
      startAnyway: (input, o) => a.heavyQueue.startAnyway(input, o),
      runElsewhere: (input, o) => a.heavyQueue.runElsewhere(input, o),
    },
    pages: { get: (input, o) => a.pages.get(input, o), send: (input, o) => a.pages.send(input, o) },
    refs: { search: async (input, o) => (await a.refs.search(input, o)).targets },
    backlinks: { list: async (input, o) => (await a.backlinks.list(input, o)).backlinks },
    capacity: {
      get: (o) => a.capacity.get({}, o),
      reclaim: (input, o) => a.capacity.reclaim(input, o),
      dismiss: (input, o) => a.capacity.dismiss(input, o),
      quoteJobComputer: (input, o) => a.capacity.quoteJobComputer(input, o),
      createJobComputer: (input, o) => a.capacity.createJobComputer(input, o),
      resumeArchive: (input, o) => a.capacity.resumeArchive(input, o),
      keepArchive: (input, o) => a.capacity.keepArchive(input, o),
    },
  };
  adapters.set(computer, client);
  return client;
}
