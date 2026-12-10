import type {
  AgentPage, Backlink, BoardGoalCreateRequest, BoardProgramCreateRequest, BoardProgram, CapacityOverview, FleetSnapshot, GoalDetail, GoalSummary, GoalsListRequest, GoalsListResponse, HeavyQueueItem, JobComputer, JobComputerQuote,
  MentionTarget, MissionActivity, Move, MoveOptionsResponse, MoveRequest, PageSendRequest, PermissionRule, PermissionRuleCreateRequest,
  PermissionRulesResponse, ReclaimProposal,
} from "@matrix-os/contracts/agents-mission";
import { HeavyQueueItemSchema, JobComputerSchema, MoveSchema, PermissionRuleSchema, ReclaimProposalSchema } from "@matrix-os/contracts/agents-mission";
import { z } from "zod/v4";
import type { GatewayNamespaces } from "../namespaces.js";
import { displayComputerName } from "@matrix-os/contracts/studio";
import { isMatrixClientError } from "../errors.js";
import type { CallOptions } from "../transport.js";

/**
 * Mission control, agent pages and capacity: the `agents.*` operations of spec 2782 mission-control.md,
 * block-model.md and capacity-and-job-computers.md. `@matrix-os/ui/mission-control` ships an in-memory
 * fixture for tests; the gateway serves the same shapes through the WS-2 operation registry.
 */
export interface AgentsMissionClient {
  conductor?: {
    approve(input: { goalId: string; revision: number; tokenCap: number; costMinor: number }): Promise<{ approved: true; revision: number }>;
    pauseAll(input: { paused: boolean }): Promise<{ paused: boolean }>;
  };
  programs: { create(input: BoardProgramCreateRequest, options?: CallOptions): Promise<BoardProgram> };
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

type LocalInventoryRow = { handle: string; label: string };
type LocalComputerLookup = () => LocalInventoryRow | null;
const noInventory: LocalComputerLookup = () => null;
const adapters = new WeakMap<object, WeakMap<LocalComputerLookup, AgentsMissionClient>>();

/** Posts one human-only act to `/api/agents/mission/<act>` with the host's session, returning the parsed `result`. */
export type MissionHumanTransport = (act: string, body: unknown, options?: CallOptions) => Promise<unknown>;

const MovesResultSchema = z.object({ moves: z.array(MoveSchema).max(10) });
const DecidedSchema = z.object({ decided: z.literal(true) });
const QueuedSchema = z.object({ queued: z.literal(true) });
const HUMAN_TIMEOUT_MS = 10_000;
const ERROR_CODES = new Set<string>(["invalid_request", "denied", "not_found", "conflict", "busy", "unavailable", "too_large"]);
const STATUS_CODE: Record<number, string> = { 400: "invalid_request", 403: "denied", 404: "not_found", 409: "conflict", 413: "too_large", 429: "busy" };

/**
 * The human-only acts (Move, Always allow, answering a prompt, Start anyway, Run elsewhere, Reclaim, job computers,
 * resume) need a browser session the App OS path cannot prove, so they go to the agents routes. `fetch` is the
 * host's session-carrying fetch; every request times out.
 */
export function createMissionHumanTransport(options: { baseUrl?: string; fetch?: typeof fetch } = {}): MissionHumanTransport {
  const send = options.fetch ?? fetch;
  return async (act, body, call) => {
    const timeout = AbortSignal.timeout(Math.min(call?.timeoutMs ?? HUMAN_TIMEOUT_MS, HUMAN_TIMEOUT_MS * 6));
    const response = await send(`${options.baseUrl ?? ""}/api/agents/mission/${act}`, {
      method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      signal: call?.signal ? AbortSignal.any([call.signal, timeout]) : timeout,
    });
    let payload: { result?: unknown; error?: unknown } | null = null;
    try {
      payload = await response.json() as { result?: unknown; error?: unknown };
    } catch (error: unknown) {
      // A non-JSON body (proxy error page) is reported by status below, never shown.
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (!response.ok || !payload) {
      const named = typeof payload?.error === "string" && ERROR_CODES.has(payload.error) ? payload.error : null;
      throw new Error(named ?? STATUS_CODE[response.status] ?? "unavailable");
    }
    return payload.result;
  };
}

/**
 * The transport-backed `AgentsMissionClient` over a computer's generated `agents.*` namespace
 * (`client.computer(slot)` or the root client for this computer) plus the human-act transport.
 * One adapter per client; without a human transport the human-only acts fail closed.
 */
export function createAgentsMissionClient(computer: Pick<GatewayNamespaces, "agents">, humanTransport?: MissionHumanTransport,
  localComputer: LocalComputerLookup = noInventory): AgentsMissionClient {
  const clients = adapters.get(computer) ?? new WeakMap<LocalComputerLookup, AgentsMissionClient>();
  const cached = clients.get(localComputer);
  if (cached) return cached;
  const a = computer.agents;
  const human = async <T>(act: string, input: unknown, o: CallOptions | undefined, schema: z.ZodType<T>): Promise<T> => {
    if (!humanTransport) throw new Error("unavailable");
    // A drifting gateway fails closed here instead of rendering unknown shapes.
    return schema.parse(await humanTransport(act, input, o));
  };
  const client: AgentsMissionClient = {
    ...(humanTransport ? { conductor: {
      approve: (input) => human("goals/approve-plan", input, undefined, z.strictObject({ approved: z.literal(true), revision: z.number().int().nonnegative() })),
      pauseAll: (input) => human("conductor/pause-all", input, undefined, z.strictObject({ paused: z.boolean() })),
    } } : {}),
    programs: { create: (input, o) => a.programs.create(input, o) },
    goals: {
      list: (input, o) => a.goals.list(input ?? {}, o),
      async get(input, o) {
        try {
          return await a.goals.get({ ...input, includeWorkerSlots: true }, o);
        } catch (error) {
          if (!isMatrixClientError(error) || error.code !== "invalid_request" || o?.signal?.aborted) throw error;
          return a.goals.get(input, o);
        }
      },
      create: (input, o) => a.goals.create(input, o),
    },
    fleet: {
      async get(o) {
        const bound = localComputer();
        const read = async (input: { includeAccountsSource?: true; includeNullableAgentCounts?: true }) => {
          try {
            return await a.fleet.get(input, o);
          } catch (error) {
            if (!isMatrixClientError(error) || error.code !== "invalid_request" || o?.signal?.aborted) throw error;
            return undefined;
          }
        };
        const snapshot = await read({ includeAccountsSource: true, includeNullableAgentCounts: true })
          ?? await read({ includeAccountsSource: true }) ?? await a.fleet.get({}, o);
        const fleet: FleetSnapshot = { ...snapshot,
          accountsSource: snapshot.accountsSource ?? (snapshot.accounts.length > 0 ? "ok" : "unavailable"),
        };
        const [row] = fleet.computers;
        // The current gateway sampler emits one row keyed by MATRIX_HANDLE. Preserve fleet
        // providers' named rows and the standalone sampler when no matching inventory row exists.
        if (!bound || localComputer() !== bound || fleet.computers.length !== 1 || row?.computerId !== bound.handle) return fleet;
        if (row.name !== "This computer" && row.name !== "Main computer") return fleet;
        return { ...fleet, computers: [{ ...row, name: displayComputerName(bound.label) }] };
      },
    },
    moves: {
      list: async (o) => (await a.moves.list({}, o)).moves,
      options: (input, o) => a.moves.options(input, o),
      start: async (input, o) => (await human<{ moves: Move[] }>("moves/start", input, o, MovesResultSchema)).moves,
      get: (input, o) => a.moves.get(input, o),
      cancel: (input, o) => a.moves.cancel(input, o),
    },
    permissionRules: { list: (o) => a.rules.list({}, o), create: (input, o) => human("rules/create", input, o, PermissionRuleSchema), revoke: (input, o) => a.rules.revoke(input, o) },
    activity: { get: (o) => a.activity.get({}, o), decide: (input, o) => human("activity/decide", input, o, DecidedSchema) },
    heavyQueue: {
      list: async (input, o) => (await a.heavyQueue.list(input, o)).items,
      startAnyway: (input, o) => human("heavy-queue/start-anyway", input, o, HeavyQueueItemSchema),
      runElsewhere: (input, o) => human("heavy-queue/run-elsewhere", input, o, HeavyQueueItemSchema),
    },
    pages: { get: (input, o) => a.pages.get(input, o), send: (input, o) => a.pages.send(input, o) },
    refs: { search: async (input, o) => (await a.refs.search(input, o)).targets },
    backlinks: { list: async (input, o) => (await a.backlinks.list(input, o)).backlinks },
    capacity: {
      get: (o) => a.capacity.get({}, o),
      reclaim: (input, o) => human("capacity/reclaim", input, o, ReclaimProposalSchema),
      dismiss: (input, o) => a.capacity.dismiss(input, o),
      quoteJobComputer: (input, o) => a.capacity.quoteJobComputer(input, o),
      createJobComputer: (input, o) => human("capacity/job-computers", input, o, JobComputerSchema),
      resumeArchive: (input, o) => human("capacity/resume-archive", input, o, QueuedSchema),
      keepArchive: (input, o) => a.capacity.keepArchive(input, o),
    },
  };
  clients.set(localComputer, client);
  adapters.set(computer, clients);
  return client;
}
