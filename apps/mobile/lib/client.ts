// swarm-stub: createMatrixClient, client.computers.list, client.computer(slot) from WS-2
// swarm-stub: studio.computerSummary from WS-3
// The React Native adapter for @matrix-os/client (spec 2794 MB-F4). Screens use
// only this module; until WS-2 ships the SDK, it reads today's endpoints.
import { randomUUID } from "expo-crypto";
import { useAuth } from "@clerk/clerk-expo";
import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from "react";
import type { MatrixComputerList } from "@matrix-os/contracts";

import { GatewayClient } from "@/lib/gateway-client";
import {
  ApprovalDecisionRequestSchema,
  ApprovalRevokeRequestSchema,
  type ApprovalDecisionRequest,
  type ApprovalDecisionResult,
  type ApprovalRevokeRequest,
  type ApprovalRevokeResult,
  type InboxListResponse,
} from "@/lib/inbox/contract";
import { MAX_INBOX_ITEMS_PER_COMPUTER } from "@/lib/inbox/model";
import {
  Ws4ApprovalSchema,
  Ws4InboxItemSchema,
  isWaitingWs4Item,
  Ws4InboxListSchema,
  decisionResultFromWs4,
  inboxItemFromWs4,
  mapWithConcurrency,
  revokeResultFromWs4,
  NodeSendRequestSchema,
  SpawnRequestSchema,
  SpawnResultSchema,
  MobileFleetSnapshotSchema,
  MobileMissionActivitySchema,
  MobileMoveOptionsSchema,
  MobileAcademyHomeSchema,
  MobileAgentPageSchema,
  MobileBrowserRunSchema,
  MobileBrowserRunsListSchema,
  MobileBrowserRunStepsSchema,
  mobileBrowserRunControlPath,
  MobileCapacitySchema,
  MobileJobComputerQuoteSchema,
  reclaimRequestFor,
  MobileMentionSearchSchema,
  pageSendRequest,
  alwaysAllowRequest,
  moveRequestFor,
  broadcastRequestFor,
  MobileRaceResponseSchema,
  pickRequestFor,
  type MobileRace,
  type MobileFleetSnapshot,
  type MobileMoveOption,
  type MobileMoveOptions,
  type MobileAcademyHome,
  type MobileAgentPage,
  type MobileBrowserRun,
  type MobileBrowserRunStep,
  type MobileCapacity,
  type MobileReclaimProposal,
  type MobileMentionTarget,
  type MobileMissionActivity,
  type MobilePendingPermission,
  Ws4NodesListSchema,
  Ws6RabbitListSchema,
  Ws8JobSchema,
  Ws8ListingSchema,
  Ws8PageSchema,
  Ws8PlanSchema,
  parseListings,
  storeCard,
  storeHomeView,
  type StoreCard,
  type StoreHomeView,
  Ws7AskResultSchema,
  Ws7CaptureSchema,
  Ws7DailySchema,
  type Ws7AskResult,
  type Ws7Capture,
  type Ws7Daily,
  Ws6RabbitSchema,
  rabbitRowFromWs6,
  sessionNodes,
  type RabbitRow,
  type AgentNode,
  type NodeSendRequest,
  type SpawnRequest,
  type SpawnResult,
} from "@matrix-os/contracts/mobile";
import { fetchComputers } from "@/lib/requests/computers";
import { createSettingsClient, type SettingsClientMembers } from "@/lib/settings-client";
import { AuthenticatedRequestError, buildGatewayRequestUrl, fetchAuthenticatedResponse } from "@/lib/requests/http";
import { createTerminalEventsClient, type TerminalEventsSocket, type TerminalEventsState } from "@matrix-os/ui/terminal-agents";
import {
  MobileTerminalClient,
  type MobileTerminalConnectOptions,
  type MobileTerminalConnection,
} from "@/lib/terminal-client";
import {
  createTerminalSession,
  fetchTerminalSessions,
  isValidTerminalSessionName,
  renameTerminalSession,
  type TerminalSession,
} from "@/lib/requests/terminals";
import {
  HOSTED_GATEWAY_URL,
  getSelectedGatewayConnection,
  isHostedGatewayUrl,
  type GatewayConnection,
} from "@/lib/storage";
import {
  SUMMARY_MAX_IN_FLIGHT,
  createRequestLimiter,
  computerDisplayName,
  computerIdOf,
  sessionStatusFromTerminal,
  type ComputerSummary,
  type StudioComputer,
  type StudioSession,
} from "@/lib/studio/model";

export interface TerminalConnector {
  connect(options: MobileTerminalConnectOptions): Promise<MobileTerminalConnection | null>;
}

export interface MobileClientDeps {
  getToken: () => Promise<string | null>;
  getConnection: () => Promise<GatewayConnection>;
  isHosted: (url: string) => boolean;
  hostedUrl: string;
  listInventory: (token: string) => Promise<MatrixComputerList>;
  listTerminals: (baseUrl: string, token: () => Promise<string | null>) => Promise<TerminalSession[]>;
  renameTerminal: (baseUrl: string, token: () => Promise<string | null>, ref: { workspaceId: string; tabId: string; revision: number }, name: string) => Promise<void>;
  createTerminal: (baseUrl: string, token: () => Promise<string | null>, name: string, inWorkspace?: string) => Promise<string>;
  terminalConnector: (baseUrl: string, token: () => Promise<string | null>) => TerminalConnector;
  /** `run` schedules each HTTP read on the client's shared limit (SUMMARY_MAX_IN_FLIGHT). */
  inboxList: (baseUrl: string, token: () => Promise<string | null>, cursor: string | null, run: RequestRunner) => Promise<InboxListResponse>;
  decideApproval: (baseUrl: string, token: () => Promise<string | null>, approvalId: string, request: ApprovalDecisionRequest) => Promise<ApprovalDecisionResult>;
  agentsJson: <T>(baseUrl: string, token: () => Promise<string | null>, path: string, init: { method: "GET" | "POST"; body?: unknown; query?: Record<string, string> }, parse: (value: unknown) => T) => Promise<T>;
  revokeApproval: (baseUrl: string, token: () => Promise<string | null>, approvalId: string, request: ApprovalRevokeRequest) => Promise<ApprovalRevokeResult>;
  now: () => number;
}

/** The computer runs a Matrix without this API yet (older host bundle). */
export class FeatureUnsupportedError extends Error {
  constructor() {
    super("Not available on this computer yet.");
    this.name = "FeatureUnsupportedError";
  }
}

export interface ComputerClient {
  // swarm-stub: WS-8 client.store.{catalog,search,listing,install} (REST /api/store/* on hamed/ws8-store)
  store: {
    home(): Promise<StoreHomeView>;
    search(query: string): Promise<StoreCard[]>;
    listing(listingId: string): Promise<StoreCard>;
    /** Plans and starts the install, skipping optional connections; returns the job id. */
    install(listingId: string): Promise<{ jobId: string; skippedOptional: string[] }>;
  };
  // swarm-stub: WS-7 brain.{ask,captures,daily} REST under /api/brain (hamed/ws7-brain)
  brain: {
    ask(question: string): Promise<Ws7AskResult>;
    capture(input: { clientCaptureId: string; text: string; channel: "app" | "share_sheet" | "voice"; localDate: string; localTime: string }): Promise<Ws7Capture>;
    undoCapture(captureId: string): Promise<void>;
    daily(date: string): Promise<Ws7Daily>;
  };
  // swarm-stub: WS-6 client.computer(slot).rabbits.{list,pause,resume,archive} (REST on hamed/ws6-rabbits)
  rabbits: {
    list(): Promise<RabbitRow[]>;
    pause(rabbitId: string, baseRevision: number): Promise<void>;
    resume(rabbitId: string, baseRevision: number): Promise<void>;
    archive(rabbitId: string, baseRevision: number): Promise<void>;
  };
  // swarm-stub: agents.inbox.list and agents.approvals.decide from WS-4 (spec 2782 INB-1, APR-2/3)
  agents: {
    inbox: { list(): Promise<InboxListResponse> };
    // swarm-stub: WS-4 agents.spawn and agents.nodes.{children,send} (spec 2782 SPN-1, SPN-6, BRD-1 send verb)
    spawn(request: SpawnRequest): Promise<SpawnResult>;
    // swarm-stub: WS-4 mission control `agents.fleet.get` (draft #4264), `POST /api/v1/agents.fleet.get`.
    fleet(): Promise<MobileFleetSnapshot>;
    // swarm-stub: WS-4 `agents.activity.get` (draft #4264): Needs-you items and pending permissions, `POST /api/v1/agents.activity.get`.
    activity(): Promise<MobileMissionActivity>;
    // swarm-stub: WS-4 `agents.rules.create` (draft #4264). Native adds the mobile_action proof when WS-4 specifies it.
    createRule(pending: MobilePendingPermission, scope: "agent" | "project"): Promise<void>;
    // swarm-stub: WS-4 `agents.pages.{get,send}` and `agents.refs.search` (draft #4264).
    page(lineageId: string): Promise<MobileAgentPage>;
    sendOnPage(lineageId: string, text: string, refs: readonly MobileMentionTarget[]): Promise<void>;
    searchMentions(query: string, lineageId: string): Promise<MobileMentionTarget[]>;
    // swarm-stub: WS-4 `agents.capacity.{get,reclaim,quoteJobComputer,createJobComputer}` (draft #4264).
    capacity(): Promise<MobileCapacity>;
    reclaim(proposal: MobileReclaimProposal, itemIds: readonly string[] | null): Promise<void>;
    approveJobComputer(goalId: string, jobLabel: string): Promise<void>;
    // swarm-stub: WS-4 `agents.moves.{options,start}` (draft #4264).
    moveOptions(nodeId: string): Promise<MobileMoveOptions>;
    startMove(nodeId: string, option: MobileMoveOption): Promise<void>;
    nodes: {
      /** This session's agent node and its children (WS-4 `GET /api/agents/nodes`). */
      forSession(sessionId: string, labelOf: (computerId: string | null) => string): Promise<{ nodeId: string | null; children: AgentNode[] }>;
      send(nodeId: string, request: NodeSendRequest): Promise<void>;
      // swarm-stub: WS-4 `agents.broadcast` (spec 2782 BRD-1, draft #4264): one note to the live children (M3.7).
      broadcast(children: readonly AgentNode[], text: string): Promise<void>;
    };
    // swarm-stub: WS-4 `agents.races.{get,pick}` (spec 2782 RAC-6, draft #4264): M4.7 Pick a winner.
    races: {
      get(raceId: string): Promise<MobileRace>;
      pick(race: MobileRace, entryId: string): Promise<MobileRace>;
    };
    approvals: {
      decide(approvalId: string, request: ApprovalDecisionRequest): Promise<ApprovalDecisionResult>;
      revoke(approvalId: string, request: ApprovalRevokeRequest): Promise<ApprovalRevokeResult>;
    };
  };
  // swarm-stub: browser use `browser.runs.*` (draft #4267), `POST /api/v1/<operation>`.
  browser: {
    runs(): Promise<MobileBrowserRun[]>;
    run(runId: string): Promise<MobileBrowserRun>;
    steps(runId: string): Promise<MobileBrowserRunStep[]>;
    decide(runId: string, approvalId: string, decision: "allow_once" | "allow_in_chat" | "not_now" | "cancel"): Promise<MobileBrowserRun>;
    control(run: Pick<MobileBrowserRun, "runId" | "revision">, action: "takeControl" | "handBack" | "stop"): Promise<MobileBrowserRun>;
  };
  // swarm-stub: Academy `academy.*` (cloud-86 draft #4266), `POST /api/v1/<operation>`.
  academy: {
    home(): Promise<MobileAcademyHome>;
    startLesson(lessonId: string, project: string | null): Promise<void>;
    dismissPick(id: string): Promise<void>;
  };
  studio: { computerSummary(): Promise<ComputerSummary> };
  sessions: {
    /**
     * Revision-checked rename of a terminal tab. With `gateway`, it is sent only
     * to that gateway: a queued edit never lands on another one listed under the
     * same computer id (`self:primary`).
     */
    rename(session: Pick<StudioSession, "id" | "revision">, name: string, options?: { gateway?: string }): Promise<void>;
  };
  terminals: {
    /** Watch owner-scoped terminal facts for the same gateway that supplied the inventory. */
    watchAgentPresence(baseUrl: string, onState: (state: TerminalEventsState) => void): () => void;
    /** Creates a terminal tab in `inWorkspace`, or the computer's `main` workspace; returns its session id. */
    create(name: string, inWorkspace?: string): Promise<string>;
    // swarm-stub: WS-1 tab attach over JSON frames (`/ws/terminal/tab`) and the warm-attach manager.
    /** Attaches to a tab; Studio v2 attaches as an observer first (MB-V1). */
    connect(options: MobileTerminalConnectOptions): Promise<MobileTerminalConnection | null>;
  };
}

/** Settings members (lib/settings-client.ts) are optional: a screen handles a client without them. */
export interface MobileMatrixClient extends Partial<SettingsClientMembers> {
  computers: { list(): Promise<StudioComputer[]> };
  computer(computerId: string): ComputerClient;
}

const COMPUTER_UNAVAILABLE = "Computer unavailable.";
const UNSUPPORTED = Symbol("unsupported");

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error: unknown) {
    console.warn("[mobile-client] reply body unreadable", error instanceof Error ? error.name : typeof error);
    return null;
  }
}
const AGENTS_UNAVAILABLE = "Agents unavailable. Try again.";
const INBOX_UNAVAILABLE = "Inbox unavailable. Try again.";
const DECISION_UNAVAILABLE = "Couldn't send your answer. Try again.";

/** The computer said a definite "no" to a session edit (stale revision, gone, invalid): retrying cannot help. */
export class SessionRefusedError extends Error {
  constructor() {
    super("Session edit refused.");
    this.name = "SessionRefusedError";
  }
}

/** The computer id now names another gateway than the one an edit was made for. */
export class GatewayChangedError extends Error {
  constructor() {
    super("Gateway changed.");
    this.name = "GatewayChangedError";
  }
}

export function isPermanentRefusal(error: unknown): boolean {
  return error instanceof AuthenticatedRequestError && error.status !== undefined && [400, 404, 409, 410, 422].includes(error.status);
}

/** Runs one HTTP read on the client's shared request limit. */
export type RequestRunner = <T>(task: () => Promise<T>) => Promise<T>;

function toSession(computerId: string, terminal: TerminalSession): StudioSession {
  return {
    id: terminal.id,
    computerId,
    kind: "terminal",
    name: terminal.name,
    agent: terminal.agent,
    project: terminal.projectId,
    status: sessionStatusFromTerminal(terminal),
    revision: terminal.revision,
  };
}

function connectorKey(computer: Pick<StudioComputer, "id" | "baseUrl">): string {
  return `${computer.id}@${computer.baseUrl}`;
}

export function createMobileMatrixClient(deps: MobileClientDeps): MobileMatrixClient {
  const limit = createRequestLimiter(SUMMARY_MAX_IN_FLIGHT);
  // Bounded by the inventory limit (20) plus one self-hosted entry.
  let known = new Map<string, { computer: StudioComputer; token: () => Promise<string | null> }>();
  // One terminal connector per listed computer; cleared when the list changes.
  const connectors = new Map<string, TerminalConnector>();
  let inventoryRead: Promise<StudioComputer[]> | undefined;

  function list(): Promise<StudioComputer[]> {
    inventoryRead ??= loadInventory().finally(() => { inventoryRead = undefined; });
    return inventoryRead;
  }

  /**
   * A screen restored from the launch cache can ask for a computer before this
   * client listed any: list once, then look again (still unknown → rejected).
   */
  async function knownEntry(computerId: string) {
    const entry = known.get(computerId);
    if (entry) return entry;
    try {
      await list();
    } catch (error: unknown) {
      console.warn("[mobile-client] inventory unavailable", error instanceof Error ? error.name : typeof error);
      return undefined;
    }
    return known.get(computerId);
  }

  async function loadInventory(): Promise<StudioComputer[]> {
    const connection = await deps.getConnection();
    const next = new Map<string, { computer: StudioComputer; token: () => Promise<string | null> }>();
    if (!deps.isHosted(connection.url)) {
      const computer: StudioComputer = {
        id: computerIdOf("self", "primary"),
        handle: "self",
        slot: "primary",
        label: connection.name || "My computer",
        kind: "self_hosted",
        availability: "available",
        baseUrl: connection.url,
      };
      next.set(computer.id, { computer, token: async () => connection.token ?? null });
    } else {
      const token = await deps.getToken();
      if (!token) throw new Error(COMPUTER_UNAVAILABLE);
      const inventory = await deps.listInventory(token);
      for (const item of inventory.items) {
        const computer: StudioComputer = {
          id: computerIdOf(item.handle, item.runtimeSlot),
          handle: item.handle,
          slot: item.runtimeSlot,
          label: computerDisplayName(item.label, item.kind),
          kind: item.kind,
          availability: item.availability,
          baseUrl: `${deps.hostedUrl}${item.gatewayPath}`,
        };
        next.set(computer.id, { computer, token: deps.getToken });
      }
    }
    // Connectors are keyed by computer and address: a new self-hosted gateway (also self:primary) never reuses the old one.
    const live = new Set([...next.values()].map((entry) => connectorKey(entry.computer)));
    for (const key of connectors.keys()) if (!live.has(key)) connectors.delete(key);
    known = next;
    return [...next.values()].map((entry) => entry.computer);
  }

  function computer(computerId: string): ComputerClient {
    const entryOf = async () => {
      const entry = await knownEntry(computerId);
      if (!entry) throw new Error(COMPUTER_UNAVAILABLE);
      return entry;
    };
    const rabbitAction = (verb: "pause" | "resume" | "archive") => async (rabbitId: string, baseRevision: number) => {
      const entry = await entryOf();
      await deps.agentsJson(entry.computer.baseUrl, entry.token, `/api/rabbits/${encodeURIComponent(rabbitId)}/${verb}`, { method: "POST", body: { baseRevision } }, () => undefined);
    };
    const brainCall = async <T,>(path: string, init: { method: "GET" | "POST"; body?: unknown }, parse: (value: unknown) => T) => {
      const entry = await entryOf();
      return deps.agentsJson(entry.computer.baseUrl, entry.token, `/api/brain${path}`, init, parse);
    };
    const storeCall = async <T,>(path: string, init: { method: "GET" | "POST"; body?: unknown; query?: Record<string, string> }, parse: (value: unknown) => T) => {
      const entry = await entryOf();
      return deps.agentsJson(entry.computer.baseUrl, entry.token, `/api/store${path}`, init, parse);
    };
    return {
      store: {
        home: () => storeCall("/catalog/home", { method: "GET" }, storeHomeView),
        search: (query) => storeCall("/search", { method: "GET", query: { q: query.slice(0, 120) } }, (value) => parseListings(Ws8PageSchema.parse(value).items)),
        listing: (listingId) => storeCall(`/listings/${encodeURIComponent(listingId)}`, { method: "GET" }, (value) => storeCard(Ws8ListingSchema.parse(value))),
        install: async (listingId) => {
          const plan = await storeCall("/installs/plan", { method: "POST", body: { listingId } }, (value) => Ws8PlanSchema.parse(value));
          // Optional connections are skipped up front; the app runs in limited mode until they are connected (MB-T2).
          const skipped = plan.integrations.filter((item) => item.optional).map((item) => item.service);
          const job = await storeCall("/installs", { method: "POST", body: { type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped, shareWithOrg: false } }, (value) => Ws8JobSchema.parse(value));
          return { jobId: job.id, skippedOptional: plan.integrations.filter((item) => item.optional).map((item) => item.name) };
        },
      },
      brain: {
        ask: (question) => brainCall("/ask", { method: "POST", body: { question } }, (value) => Ws7AskResultSchema.parse(value)),
        capture: (input) => brainCall("/captures", { method: "POST", body: input }, (value) => Ws7CaptureSchema.parse(value)),
        undoCapture: async (captureId) => {
          await brainCall(`/captures/${encodeURIComponent(captureId)}/undo`, { method: "POST", body: {} }, () => undefined);
        },
        daily: (date) => brainCall(`/daily/${encodeURIComponent(date)}`, { method: "GET" }, (value) => Ws7DailySchema.parse(value)),
      },
      rabbits: {
        list: () => limit(async () => {
          const entry = await entryOf();
          const body = await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/rabbits", { method: "GET" }, (value) => Ws6RabbitListSchema.parse(value));
          return body.rabbits.map((raw) => Ws6RabbitSchema.safeParse(raw)).flatMap((parsed) => (parsed.success ? [rabbitRowFromWs6(computerId, parsed.data)] : []));
        }),
        pause: rabbitAction("pause"),
        resume: rabbitAction("resume"),
        archive: rabbitAction("archive"),
      },
      agents: {
        spawn: async (request) => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/agents/spawn", { method: "POST", body: SpawnRequestSchema.parse(request) }, (value) => SpawnResultSchema.parse(value));
        },
        fleet: async () => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.fleet.get", { method: "POST", body: {} }, (value) => MobileFleetSnapshotSchema.parse(value));
        },
        activity: async () => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.activity.get", { method: "POST", body: {} }, (value) => MobileMissionActivitySchema.parse(value));
        },
        createRule: async (pending, scope) => {
          const entry = await entryOf();
          await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.rules.create", { method: "POST", body: alwaysAllowRequest(pending, scope) }, () => undefined);
        },
        page: async (lineageId) => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.pages.get", { method: "POST", body: { lineageId } }, (value) => MobileAgentPageSchema.parse(value));
        },
        sendOnPage: async (lineageId, text, refs) => {
          const entry = await entryOf();
          await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.pages.send", { method: "POST", body: pageSendRequest(lineageId, text, refs, randomUUID()) }, () => undefined);
        },
        searchMentions: async (query, lineageId) => {
          const entry = await entryOf();
          const body = await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.refs.search", { method: "POST", body: { q: query.slice(0, 80), lineageId } }, (value) => MobileMentionSearchSchema.parse(value));
          return body.targets.filter((target) => !target.archived);
        },
        capacity: async () => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.capacity.get", { method: "POST", body: {} }, (value) => MobileCapacitySchema.parse(value));
        },
        reclaim: async (proposal, itemIds) => {
          const entry = await entryOf();
          await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.capacity.reclaim", { method: "POST", body: reclaimRequestFor(proposal, itemIds) }, () => undefined);
        },
        approveJobComputer: async (goalId, jobLabel) => {
          const entry = await entryOf();
          const quote = await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.capacity.quoteJobComputer", { method: "POST", body: { goalId, jobLabel } }, (value) => MobileJobComputerQuoteSchema.parse(value));
          await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.capacity.createJobComputer", { method: "POST", body: { quoteId: quote.quoteId, clientRequestId: randomUUID() } }, () => undefined);
        },
        moveOptions: async (nodeId) => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.moves.options", { method: "POST", body: { nodeId } }, (value) => MobileMoveOptionsSchema.parse(value));
        },
        startMove: async (nodeId, option) => {
          const entry = await entryOf();
          await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.moves.start", { method: "POST", body: moveRequestFor(nodeId, option, randomUUID()) }, () => undefined);
        },
        nodes: {
          forSession: async (sessionId, labelOf) => {
            const entry = await entryOf();
            const list = await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/agents/nodes", { method: "GET" }, (value) => Ws4NodesListSchema.parse(value));
            return sessionNodes(list.nodes, sessionId, labelOf);
          },
          send: async (nodeId, request) => {
            const entry = await entryOf();
            await deps.agentsJson(entry.computer.baseUrl, entry.token, `/api/agents/nodes/${encodeURIComponent(nodeId)}/send`, { method: "POST", body: NodeSendRequestSchema.parse(request) }, () => undefined);
          },
          broadcast: async (children, text) => {
            const entry = await entryOf();
            await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.broadcast", { method: "POST", body: broadcastRequestFor(children, text, randomUUID()) }, () => undefined);
          },
        },
        races: {
          get: async (raceId) => {
            const entry = await entryOf();
            return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.races.get", { method: "POST", body: { raceId } }, (value) => MobileRaceResponseSchema.parse(value).race);
          },
          pick: async (race, entryId) => {
            const entry = await entryOf();
            return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/agents.races.pick", { method: "POST", body: pickRequestFor(race, entryId) }, (value) => MobileRaceResponseSchema.parse(value).race);
          },
        },
        inbox: {
          // Follows the cursor up to the memory cap; a non-null nextCursor means the list was cut there.
          // Each HTTP read takes its own slot (`limit` is handed in), so no slot is held around nested reads.
          list: async () => {
            const entry = await entryOf();
            let page = await deps.inboxList(entry.computer.baseUrl, entry.token, null, limit);
            const items = [...page.items];
            while (page.nextCursor !== null && items.length < MAX_INBOX_ITEMS_PER_COMPUTER) {
              page = await deps.inboxList(entry.computer.baseUrl, entry.token, page.nextCursor, limit);
              items.push(...page.items);
            }
            return { items: items.slice(0, MAX_INBOX_ITEMS_PER_COMPUTER), nextCursor: page.nextCursor };
          },
        },
        approvals: {
          decide: async (approvalId, request) => {
            const entry = await entryOf();
            return deps.decideApproval(entry.computer.baseUrl, entry.token, approvalId, ApprovalDecisionRequestSchema.parse(request));
          },
          revoke: async (approvalId, request) => {
            const entry = await entryOf();
            return deps.revokeApproval(entry.computer.baseUrl, entry.token, approvalId, ApprovalRevokeRequestSchema.parse(request));
          },
        },
      },
      browser: {
        runs: async () => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/browser.runs.list", { method: "POST", body: { limit: 50 } }, (value) => MobileBrowserRunsListSchema.parse(value).runs);
        },
        run: async (runId) => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/browser.runs.get", { method: "POST", body: { runId } }, (value) => MobileBrowserRunSchema.parse(value));
        },
        steps: async (runId) => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/browser.runs.steps", { method: "POST", body: { runId } }, (value) => MobileBrowserRunStepsSchema.parse(value).steps);
        },
        // swarm-stub: Native decides after local Face ID; `via: "mobile_action"` joins with the proof format.
        decide: async (runId, approvalId, decision) => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/browser.runs.decide", { method: "POST", body: { runId, approvalId, decision, via: "studio" } }, (value) => MobileBrowserRunSchema.parse(value));
        },
        control: async (run, action) => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, mobileBrowserRunControlPath(action), { method: "POST", body: { runId: run.runId, baseRevision: run.revision } }, (value) => MobileBrowserRunSchema.parse(value));
        },
      },
      academy: {
        home: async () => {
          const entry = await entryOf();
          return deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/academy.home", { method: "POST", body: {} }, (value) => MobileAcademyHomeSchema.parse(value));
        },
        startLesson: async (lessonId, project) => {
          const entry = await entryOf();
          await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/academy.lessons.start", { method: "POST", body: { lessonId, computerId: entry.computer.id, project } }, () => undefined);
        },
        dismissPick: async (id) => {
          const entry = await entryOf();
          await deps.agentsJson(entry.computer.baseUrl, entry.token, "/api/v1/academy.picks.dismiss", { method: "POST", body: { id } }, () => undefined);
        },
      },
      studio: {
        computerSummary: () => limit(async () => {
          const entry = await knownEntry(computerId);
          if (!entry) throw new Error(COMPUTER_UNAVAILABLE);
          const terminals = await deps.listTerminals(entry.computer.baseUrl, entry.token);
          const sessions = terminals.map((terminal) => toSession(computerId, terminal));
          return {
            computerId,
            running: sessions.filter((session) => session.status === "working").length,
            needsYou: sessions.filter((session) => session.status === "needs_you").length,
            sessions,
            asOf: deps.now(),
          };
        }),
      },
      sessions: {
        rename: async (session, name, options) => {
          const entry = await knownEntry(computerId);
          const [workspaceId, tabId] = session.id.split(":");
          if (!entry || !workspaceId || !tabId || session.revision === undefined) throw new Error(COMPUTER_UNAVAILABLE);
          if (options?.gateway !== undefined && entry.computer.baseUrl !== options.gateway) throw new GatewayChangedError();
          // A name the computer would reject is refused here, before it can be queued or sent.
          if (!isValidTerminalSessionName(name)) throw new SessionRefusedError();
          try {
            await deps.renameTerminal(entry.computer.baseUrl, entry.token, { workspaceId, tabId, revision: session.revision }, name);
          } catch (error: unknown) {
            if (isPermanentRefusal(error)) throw new SessionRefusedError();
            throw error;
          }
        },
      },
      terminals: {
        watchAgentPresence: (baseUrl, onState) => {
          let gateway: GatewayClient | undefined;
          const controller = new AbortController();
          const events = createTerminalEventsClient({
            url: async () => {
              if (controller.signal.aborted) return null;
              // A restored Studio can show cached computers before the client loads its inventory.
              const entry = await knownEntry(computerId);
              if (controller.signal.aborted || entry?.computer.baseUrl !== baseUrl || entry.computer.availability !== "available") return null;
              gateway = new GatewayClient(baseUrl, entry.token);
              return gateway.getTerminalEventsUrl(entry.computer, controller.signal);
            },
            createSocket: (url) => {
              if (!gateway) throw new Error(COMPUTER_UNAVAILABLE);
              return gateway.openTerminalEventsWebSocket(url) as unknown as TerminalEventsSocket;
            },
            onState,
          });
          events.start();
          return () => { controller.abort(); events.stop(); };
        },
        create: async (name, inWorkspace) => {
          const entry = await knownEntry(computerId);
          if (!entry) throw new Error(COMPUTER_UNAVAILABLE);
          return deps.createTerminal(entry.computer.baseUrl, entry.token, name, inWorkspace);
        },
        connect: async (options) => {
          const entry = await knownEntry(computerId);
          if (!entry) throw new Error(COMPUTER_UNAVAILABLE);
          const key = connectorKey(entry.computer);
          let connector = connectors.get(key);
          if (!connector) {
            connector = deps.terminalConnector(entry.computer.baseUrl, entry.token);
            connectors.set(key, connector);
          }
          return connector.connect(options);
        },
      },
    };
  }

  return { computers: { list }, computer, ...createSettingsClient(deps, list) };
}

/**
 * `getLive` is the app's live gateway connection: for a self-hosted computer it
 * holds the Basic Auth value, which storage deliberately never keeps.
 */
export function defaultMobileClientDeps(getToken: () => Promise<string | null>, getLive: () => GatewayConnection | null = () => null): MobileClientDeps {
  return {
    getToken,
    getConnection: async () => getLive() ?? getSelectedGatewayConnection(),
    isHosted: isHostedGatewayUrl,
    hostedUrl: HOSTED_GATEWAY_URL,
    listInventory: (token) => fetchComputers(token, { includeOwned: true }),
    listTerminals: (baseUrl, token) => fetchTerminalSessions(token, baseUrl),
    renameTerminal: (baseUrl, token, ref, name) => renameTerminalSession(token, baseUrl, ref, name),
    createTerminal: (baseUrl, token, name, inWorkspace) => createTerminalSession(token, baseUrl, name, inWorkspace),
    terminalConnector: (baseUrl, token) => new MobileTerminalClient(new GatewayClient(baseUrl, token)),
    inboxList: async (baseUrl, token, cursor, run) => {
      // Each read (the page and every approval) takes its own slot on the shared limit.
      // The request helper wraps errors thrown while reading, so "unsupported" travels as a value.
      const read = async <T,>(path: string, parse: (value: unknown) => T, query?: Record<string, string>): Promise<T | typeof UNSUPPORTED> => run(() => fetchAuthenticatedResponse(
        { url: buildGatewayRequestUrl(baseUrl, path, query), token, errorMessage: INBOX_UNAVAILABLE, timeoutMs: 10_000, expectedStatuses: [404] },
        async (response) => (response.status === 404 ? UNSUPPORTED : parse(await response.json())),
      ));
      const list = await read("/api/agents/inbox", (value) => Ws4InboxListSchema.parse(value), cursor ? { limit: "100", cursor } : { limit: "100" });
      if (list === UNSUPPORTED) throw new FeatureUnsupportedError();
      const wires = list.items.map((item) => Ws4InboxItemSchema.safeParse(item)).flatMap((parsed) => (parsed.success && isWaitingWs4Item(parsed.data) ? [parsed.data] : []));
      // The card needs the approval itself (digest, generation, hold); at most 4 reads at a time.
      const approvals = await mapWithConcurrency(wires, 4, async (wire) => {
        const id = wire.target.kind === "approval" ? wire.target.approvalId : undefined;
        if (!id) return null;
        const approval = await read(`/api/agents/approvals/${encodeURIComponent(id)}`, (value) => Ws4ApprovalSchema.parse((value as { approval?: unknown }).approval));
        return approval === UNSUPPORTED ? null : approval;
      });
      const items = wires.flatMap((wire, index) => {
        const approval = approvals[index];
        const mapped = inboxItemFromWs4(wire, approval?.status === "fulfilled" ? approval.value : null);
        return mapped ? [mapped] : [];
      });
      return { items, nextCursor: list.nextCursor };
    },
    decideApproval: async (baseUrl, token, approvalId, request) => {
      const result = await fetchAuthenticatedResponse(
        {
          url: buildGatewayRequestUrl(baseUrl, `/api/agents/approvals/${encodeURIComponent(approvalId)}/decision`),
          token,
          errorMessage: DECISION_UNAVAILABLE,
          timeoutMs: 10_000,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          expectedStatuses: [404, 409],
        },
        async (response): Promise<ApprovalDecisionResult | typeof UNSUPPORTED> => {
          if (response.status === 404) return UNSUPPORTED;
          return decisionResultFromWs4(response.status, await readBody(response), request.decision);
        },
      );
      if (result === UNSUPPORTED) throw new FeatureUnsupportedError();
      return result;
    },
    agentsJson: async (baseUrl, token, path, init, parse) => {
      const result = await fetchAuthenticatedResponse(
        {
          url: buildGatewayRequestUrl(baseUrl, path, init.query),
          token,
          errorMessage: AGENTS_UNAVAILABLE,
          timeoutMs: 10_000,
          method: init.method,
          ...(init.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
          expectedStatuses: [404],
        },
        async (response) => (response.status === 404 ? UNSUPPORTED : parse(await response.json())),
      );
      if (result === UNSUPPORTED) throw new FeatureUnsupportedError();
      return result;
    },
    revokeApproval: async (baseUrl, token, approvalId, request) => {
      const result = await fetchAuthenticatedResponse(
        {
          url: buildGatewayRequestUrl(baseUrl, `/api/agents/approvals/${encodeURIComponent(approvalId)}/revoke`),
          token,
          errorMessage: DECISION_UNAVAILABLE,
          timeoutMs: 10_000,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          expectedStatuses: [404, 409],
        },
        async (response): Promise<ApprovalRevokeResult | typeof UNSUPPORTED> => {
          if (response.status === 404) return UNSUPPORTED;
          return revokeResultFromWs4(response.status, await readBody(response));
        },
      );
      if (result === UNSUPPORTED) throw new FeatureUnsupportedError();
      return result;
    },
    now: Date.now,
  };
}

/** The latest Clerk token getter; set by the provider after each render that changes it. */
const clerkTokenSource: { get: () => Promise<string | null> } = { get: async () => null };
/** The live gateway connection; set by the provider from the app's gateway context. */
const liveConnectionSource: { get: () => GatewayConnection | null } = { get: () => null };

const MobileClientContext = createContext<MobileMatrixClient | null>(null);

/** Holds the app's one client for the Studio v2 screens; it always asks the latest Clerk session for a token. */
export function MobileClientProvider({ children, liveConnection = null }: { children: ReactNode; liveConnection?: GatewayConnection | null }) {
  const { getToken } = useAuth();
  useEffect(() => {
    clerkTokenSource.get = getToken;
  }, [getToken]);
  useEffect(() => {
    liveConnectionSource.get = () => liveConnection;
  }, [liveConnection]);
  const [client] = useState(() => createMobileMatrixClient(defaultMobileClientDeps(() => clerkTokenSource.get(), () => liveConnectionSource.get())));
  return createElement(MobileClientContext.Provider, { value: client }, children);
}

export function useMobileClient(): MobileMatrixClient {
  const client = useContext(MobileClientContext);
  if (!client) throw new Error("useMobileClient needs MobileClientProvider");
  return client;
}
