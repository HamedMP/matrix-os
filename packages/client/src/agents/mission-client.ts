import type {
  AgentPage, Backlink, CapacityOverview, FleetSnapshot, GoalDetail, GoalsListRequest, GoalsListResponse, HeavyQueueItem, MentionTarget, Move,
  MoveOption, MoveRequest, PermissionRulesResponse,
} from "@matrix-os/contracts/agents-mission";
import type { CallOptions } from "../transport.js";

/**
 * Mission control, agent pages and capacity: the `agents.*` operations of spec 2782 mission-control.md,
 * block-model.md and capacity-and-job-computers.md. The skeleton ships an in-memory fixture
 * (`@matrix-os/ui/mission-control`); the backend layer binds these to the WS-2 registry.
 */
export interface AgentsMissionClient {
  goals: {
    list(input?: GoalsListRequest, options?: CallOptions): Promise<GoalsListResponse>;
    get(input: { goalId: string }, options?: CallOptions): Promise<GoalDetail>;
  };
  fleet: { get(options?: CallOptions): Promise<FleetSnapshot> };
  moves: {
    options(input: { nodeId: string }, options?: CallOptions): Promise<MoveOption[]>;
    /** `agents.nodes.move`: idempotent on `clientRequestId`. */
    start(input: MoveRequest, options?: CallOptions): Promise<Move[]>;
    get(input: { moveId: string }, options?: CallOptions): Promise<Move>;
    cancel(input: { moveId: string; baseRevision: number }, options?: CallOptions): Promise<Move>;
  };
  permissionRules: {
    list(options?: CallOptions): Promise<PermissionRulesResponse>;
    revoke(input: { ruleId: string; baseRevision: number }, options?: CallOptions): Promise<PermissionRulesResponse>;
  };
  heavyQueue: {
    list(input: { computerId?: string }, options?: CallOptions): Promise<HeavyQueueItem[]>;
    startAnyway(input: { id: string }, options?: CallOptions): Promise<HeavyQueueItem>;
  };
  pages: {
    get(input: { lineageId: string; cursor?: string }, options?: CallOptions): Promise<AgentPage>;
  };
  refs: { search(input: { q: string }, options?: CallOptions): Promise<MentionTarget[]> };
  backlinks: { list(input: { lineageId: string }, options?: CallOptions): Promise<Backlink[]> };
  capacity: { get(options?: CallOptions): Promise<CapacityOverview> };
}
