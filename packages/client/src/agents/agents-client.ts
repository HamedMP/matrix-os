/**
 * Running uses the host’s slot-bound SDK operations when supplied.
 * swarm-stub: other calls still use contract-validated gateway HTTP. Agents
 * events use /ws/agents/stream with a cursor on the same computer.
 */
import { z } from "zod/v4";
import { AGENT_REPLY_ACCEPT, AGENT_REPLY_STREAM_QUERY, INBOX_REPING_ACCEPT, INBOX_REPING_STREAM_QUERY, StallDetailSchema, type StallDetail } from "@matrix-os/contracts/agents-orchestration";
import { listChatDefaultProjects, type ChatDefaultProject } from "../account/chat-default-projects.js";
import { MatrixClientError } from "../errors.js";
import { type CanonicalChatNavigationResponse, TerminalWorkspaceSchema } from "@matrix-os/contracts";
import { randomRequestId } from "./request-id.js";
import {
  AgentNodeSchema, ArchivedSessionsResponseSchema, RaceBenchmarkSchema, WaitGraphSchema,
  ProjectCiSchema, RerunFailedCiResponseSchema, ProjectTestsStateSchema, RunProjectTestsResponseSchema, DecisionResponseSchema, BroadcastResponseSchema, ReviewBatchResponseSchema, RaceDiffResponseSchema, MergeRaceResponseSchema, SpawnResponseSchema, RaceResponseSchema, RacesListResponseSchema, NodesListResponseSchema, NotesResponseSchema, SpaceNoteSchema, AgentApprovalSchema, AgentsErrorCodeSchema, DecideApprovalResponseSchema, InboxActResponseSchema, InboxCountsSchema, InboxListResponseSchema,
  parseAgentsServerFrame,
  type ActivityInboxItem, type AgentsErrorCode, type AgentsServerFrame, type InboxActRequest, type InboxCounts,
  type InboxFilter, type InboxListResponse, type AgentApproval, type SpawnRequest, type SpawnResponse, type AgentNode, type NodeChildrenResponse, type SpaceNote, type CreateRaceRequest, type Race, type RaceBenchmark, type WaitGraph, type ProjectCi, type RerunFailedCiResponse, type ProjectTestRun, type ProjectTestsState, type ChooseDecisionRequest, type DecisionGate, type Broadcast, type BroadcastRequest, type ReviewBatch, type ReviewCommentInput, type RaceDiff, type MergeRaceRequest, type MergeRaceResult, type DecideApprovalRequest, type DecideApprovalResponse,
} from "@matrix-os/contracts/agents-orchestration";

const WorkspaceListSchema = z.object({ workspaces: z.array(TerminalWorkspaceSchema).max(1_000) });
export const REQUEST_TIMEOUT_MS = 10_000;

/** A surface's way to reach one computer's gateway (Web: same origin; Electron: platform host + runtime slot). */

export interface AgentsTransport {
  request(path: string, init: RequestInit): Promise<Response>;
  chatNavigation?(signal: AbortSignal): Promise<CanonicalChatNavigationResponse>;
  /** Absolute ws(s) URL for a gateway path, with whatever auth the surface needs. */
  socketUrl(path: string): string | Promise<string>;
  createSocket?(url: string): AgentsSocket;
}

/** Operations implemented by both Web and Electron slot-bound SDK clients. */
export interface AgentsRunningOperations {
  agents: {
    nodes: {
      list(input: { includeLastReplyAt?: true }, options: { signal?: AbortSignal }): Promise<{ nodes: AgentNode[] }>;
      children?(input: { nodeId: string; tree: false }, options: { signal: AbortSignal }): Promise<NodeChildrenResponse>;
    };
    spawn(input: SpawnRequest): Promise<SpawnResponse>;
  };
  terminal: { tabs: {
    list(input: Record<string, never>, options: { signal: AbortSignal }): Promise<{
      workspaces: ReadonlyArray<{ id: string; scope: "main" | "project"; projectId?: string }>;
    }>;
  } };
}

/** The part of a WebSocket the client uses. Frames come only from our own gateway socket, never from postMessage. */
export interface AgentsSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "close" | "error" | "message", listener: (event: { data?: unknown; origin?: string }) => void): void;
}

export class AgentsClientError extends Error {
  constructor(readonly code: AgentsErrorCode | "network" | "timeout" | "unknown", readonly status?: number, readonly approval?: AgentApproval) {
    super(code);
    this.name = "AgentsClientError";
  }
}

export interface RunningChats {
  chats: { id: string; title: string; needsYou: boolean }[];
  truncated: boolean;
}

export interface AgentsClient {
  chatRuns?(signal: AbortSignal): Promise<RunningChats>;
  projectChoices?(signal: AbortSignal): Promise<readonly ChatDefaultProject[]>;
  inbox: {
    stall(itemId: string, signal?: AbortSignal): Promise<StallDetail>;
    list(input?: { filter?: InboxFilter; cursor?: string; limit?: number; signal?: AbortSignal; includeNextRepingAt?: boolean }): Promise<InboxListResponse>;
    counts(input?: { signal?: AbortSignal }): Promise<InboxCounts>;
    act(itemId: string, request: InboxActRequest): Promise<ActivityInboxItem>;
    markRead(input: { itemIds?: string[]; upToSeq?: number; device: string }): Promise<{ itemIds: string[] }>;
  };
  spawn(request: SpawnRequest): Promise<SpawnResponse>;
  /** BRD-2 review batches (WS-5/WS-9 diff surfaces create and add; the panel reads and sends). */
  reviewBatches: {
    create(input: { title: string; clientRequestId: string }): Promise<ReviewBatch>;
    get(batchId: string): Promise<ReviewBatch>;
    add(batchId: string, comments: ReviewCommentInput[]): Promise<ReviewBatch>;
    send(batchId: string, nodeIds: string[]): Promise<ReviewBatch>;
  };
  /** BRD-1 broadcast to many agents. */
  broadcasts: {
    send(request: BroadcastRequest): Promise<Broadcast>;
    sendAgain(broadcastId: string, nodeIds: string[]): Promise<Broadcast>;
  };
  /** ORC-3 decision gates. */
  decisions: {
    get(decisionId: string): Promise<DecisionGate>;
    choose(decisionId: string, request: ChooseDecisionRequest): Promise<DecisionGate>;
  };
  /** Tests & CI right-panel tab (83.8). */
  projectTests: {
    state(projectPath: string): Promise<ProjectTestsState>;
    run(projectPath: string, failedOnly: boolean): Promise<ProjectTestRun>;
    ci(projectPath: string): Promise<ProjectCi>;
    /** 3h.3 "Rerun failed": reruns the failed GitHub Actions runs of the project's PR. */
    rerunFailedCi(projectPath: string): Promise<RerunFailedCiResponse>;
  };
  waitGraph: {
    get(cycleId?: string): Promise<WaitGraph>;
    release(edgeId: string): Promise<void>;
  };
  sessions: {
    rename(nodeId: string, name: string, baseRevision: number): Promise<AgentNode>;
    pin(nodeId: string, pinned: boolean, baseRevision: number): Promise<AgentNode>;
    archive(nodeId: string, confirmStop: boolean): Promise<AgentNode>;
    archiveTerminal(ref: { workspaceId: string; tabId: string; incarnation: string }): Promise<AgentNode>;
    restore(nodeId: string): Promise<AgentNode>;
    remove(nodeId: string): Promise<void>;
    stop(nodeId: string): Promise<void>;
    listArchived(before?: string): Promise<{ nodes: AgentNode[]; nextBefore: string | null }>;
  };
  races: {
    create(request: CreateRaceRequest): Promise<Race>;
    list(): Promise<Race[]>;
    get(raceId: string): Promise<Race>;
    cancel(raceId: string, baseRevision: number): Promise<Race>;
    pick(raceId: string, input: { entryId: string; baseRevision: number; confirmNoTests: boolean }): Promise<Race>;
    unpick(raceId: string, baseRevision: number): Promise<Race>;
    saveBenchmark(raceId: string): Promise<RaceBenchmark>;
    rerunBenchmark(benchmarkId: string): Promise<Race>;
    /** RAC-5/RAC-7 compare diffs and merge the best parts. */
    diff(raceId: string): Promise<RaceDiff>;
    merge(raceId: string, request: MergeRaceRequest): Promise<MergeRaceResult>;
  };
  nodes: {
    list(signal?: AbortSignal, includeLastReplyAt?: boolean): Promise<AgentNode[]>;
    children?(nodeId: string, signal: AbortSignal): Promise<NodeChildrenResponse>;
    workspaceProjects(signal: AbortSignal): Promise<ReadonlyMap<string, string | null>>;
    send(nodeId: string, text: string): Promise<void>;
    stop(nodeId: string): Promise<void>;
    notes(nodeId: string): Promise<{ notes: SpaceNote[]; olderEvicted: number }>;
    appendNote(nodeId: string, text: string): Promise<SpaceNote>;
  };
  approvals: {
    get(approvalId: string): Promise<AgentApproval>;
    decide(approvalId: string, request: DecideApprovalRequest): Promise<DecideApprovalResponse>;
  };
  stream: {
    /** Opens `/ws/agents/stream`; returns a socket the caller owns. Frames are parsed and bounded. */
    open(input: { cursor: number | null; includeNextRepingAt?: boolean; includeLastReplyAt?: boolean; onFrame(frame: AgentsServerFrame): void; onOpen?(): void; onClose(): void }): { send(frame: { type: "ping" } | { type: "resume"; cursor: number }): void; close(): void };
  };
}

async function errorFrom(response: Response): Promise<AgentsClientError> {
  try {
    const body = (await response.json()) as { error?: unknown; approval?: unknown };
    const code = AgentsErrorCodeSchema.safeParse(body.error);
    // A stale approval carries the approval as it is now ("Already answered on …").
    const approval = code.success && code.data === "stale_approval" ? AgentApprovalSchema.safeParse(body.approval) : null;
    return new AgentsClientError(code.success ? code.data : "unknown", response.status, approval?.success ? approval.data : undefined);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return new AgentsClientError("unknown", response.status);
    throw error;
  }
}

export function createAgentsClient(transport: AgentsTransport, slot?: AgentsRunningOperations): AgentsClient {
  async function request<T>(path: string, init: RequestInit, parse: (value: unknown) => T, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const headers = new Headers(init.headers);
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    if (init.body) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await transport.request(path, {
        ...init,
        headers,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error: unknown) {
      if (signal?.aborted) throw error;
      throw new AgentsClientError(timeout.aborted ? "timeout" : "network");
    }
    try {
      if (!response.ok) throw await errorFrom(response);
      return parse(await response.json());
    } catch (error: unknown) {
      if (timeout.aborted && !signal?.aborted && !(error instanceof AgentsClientError)) throw new AgentsClientError("timeout");
      throw error;
    }
  }

  function sessionWrite(nodeId: string, verb: "rename" | "pin" | "archive" | "restore", body: unknown): Promise<AgentNode> {
    return request(`/api/agents/sessions/${encodeURIComponent(nodeId)}/${verb}`, { method: "POST", body: JSON.stringify(body) },
      (value) => AgentNodeSchema.parse((value as { node?: unknown }).node));
  }

  const { chatNavigation } = transport;
  const slotNodes = slot?.agents.nodes;
  const readChildren = slotNodes?.children?.bind(slotNodes);
  return {
    projectChoices: (signal) => listChatDefaultProjects((path, method) => request(path, { method }, (value) => value, signal)),
    chatRuns: chatNavigation ? async signal => {
      const { items, truncated } = await chatNavigation(signal);
      return { chats: items.flatMap(({ chat, activeRun }) => activeRun ? [{
        id: chat.id, title: chat.title, needsYou: activeRun.status === "waiting_for_input" || activeRun.status === "waiting_for_approval"
          || chat.attention === "approval_required" || chat.attention === "input_required",
      }] : []), truncated };
    } : undefined,
    inbox: {
      stall(itemId, signal) {
        return request(`/api/agents/inbox/${encodeURIComponent(itemId)}/stall?includeCwd=1`, { method: "GET" }, value => StallDetailSchema.parse(value), signal);
      },
      list(input = {}) {
        const query = new URLSearchParams();
        if (input.filter) query.set("filter", input.filter);
        if (input.cursor) query.set("cursor", input.cursor);
        if (input.limit) query.set("limit", String(input.limit));
        const suffix = query.size ? `?${query.toString()}` : "";
        return request(`/api/agents/inbox${suffix}`, {
          method: "GET",
          // Keep the opt-in within a CORS-safelisted header for the cross-origin Electron renderer.
          headers: input.includeNextRepingAt ? { Accept: INBOX_REPING_ACCEPT } : undefined,
        }, (value) => InboxListResponseSchema.parse(value), input.signal);
      },
      counts(input = {}) {
        return request("/api/agents/inbox/counts", { method: "GET" }, (value) => InboxCountsSchema.parse(value), input.signal);
      },
      act(itemId, body) {
        return request(`/api/agents/inbox/${encodeURIComponent(itemId)}/actions`, { method: "POST", body: JSON.stringify(body) },
          (value) => InboxActResponseSchema.parse(value).item);
      },
      markRead(body) {
        return request("/api/agents/inbox/read", { method: "POST", body: JSON.stringify(body) },
          (value) => value as { itemIds: string[] });
      },
    },
    nodes: {
      children: readChildren ? (nodeId, signal) => readChildren({ nodeId, tree: false }, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      }) : undefined,
      async workspaceProjects(signal) {
        if (slot) {
          const { workspaces } = await slot.terminal.tabs.list({}, { signal });
          const projects = new Map<string, string | null>();
          for (const workspace of workspaces) {
            if (workspace.scope === "main") projects.set(workspace.id, null);
            else if (workspace.projectId) projects.set(workspace.id, workspace.projectId);
          }
          return projects;
        }
        return request("/api/terminal/workspaces", { method: "GET" }, (value) => new Map(
          WorkspaceListSchema.parse(value).workspaces.map((workspace) =>
            [workspace.id, workspace.scope === "project" ? workspace.projectId : null] as const),
        ), signal);
      },
      async list(signal, includeLastReplyAt = false) {
        if (slot) {
          if (!includeLastReplyAt) return (await slot.agents.nodes.list({}, { signal })).nodes;
          try {
            return (await slot.agents.nodes.list({ includeLastReplyAt: true }, { signal })).nodes;
          } catch (error: unknown) {
            // Previous gateways strictly reject the optional field. Keep the read on this slot.
            if (!(error instanceof MatrixClientError) || error.code !== "invalid_request") throw error;
            return (await slot.agents.nodes.list({}, { signal })).nodes;
          }
        }
        return request("/api/agents/nodes", {
          method: "GET", headers: includeLastReplyAt ? { Accept: AGENT_REPLY_ACCEPT } : undefined,
        }, (value) => NodesListResponseSchema.parse(value).nodes, signal);
      },
      async send(nodeId, text) {
        await request(`/api/agents/nodes/${encodeURIComponent(nodeId)}/send`, { method: "POST", body: JSON.stringify({ text }) }, () => undefined);
      },
      async stop(nodeId) {
        await request(`/api/agents/nodes/${encodeURIComponent(nodeId)}/stop`, { method: "POST", body: "{}" }, () => undefined);
      },
      notes(nodeId) {
        return request(`/api/agents/nodes/${encodeURIComponent(nodeId)}/notes`, { method: "GET" }, (value) => NotesResponseSchema.parse(value));
      },
      appendNote(nodeId, text) {
        return request(`/api/agents/nodes/${encodeURIComponent(nodeId)}/notes`, { method: "POST", body: JSON.stringify({ text }) },
          (value) => SpaceNoteSchema.parse((value as { note?: unknown }).note));
      },
    },
    reviewBatches: {
      async create(body) {
        return (await request("/api/agents/review-batches", { method: "POST", body: JSON.stringify(body) }, (value) => ReviewBatchResponseSchema.parse(value))).batch;
      },
      async get(batchId) {
        return (await request(`/api/agents/review-batches/${encodeURIComponent(batchId)}`, { method: "GET" }, (value) => ReviewBatchResponseSchema.parse(value))).batch;
      },
      async add(batchId, comments) {
        return (await request(`/api/agents/review-batches/${encodeURIComponent(batchId)}/comments`, { method: "POST", body: JSON.stringify({ comments }) }, (value) => ReviewBatchResponseSchema.parse(value))).batch;
      },
      async send(batchId, nodeIds) {
        return (await request(`/api/agents/review-batches/${encodeURIComponent(batchId)}/send`, { method: "POST", body: JSON.stringify({ nodeIds }) }, (value) => ReviewBatchResponseSchema.parse(value))).batch;
      },
    },
    broadcasts: {
      async send(body) {
        return (await request("/api/agents/broadcasts", { method: "POST", body: JSON.stringify(body) }, (value) => BroadcastResponseSchema.parse(value))).broadcast;
      },
      async sendAgain(broadcastId, nodeIds) {
        return (await request(`/api/agents/broadcasts/${encodeURIComponent(broadcastId)}/send-again`, { method: "POST", body: JSON.stringify({ nodeIds }) }, (value) => BroadcastResponseSchema.parse(value))).broadcast;
      },
    },
    decisions: {
      async get(decisionId) {
        return (await request(`/api/agents/decisions/${encodeURIComponent(decisionId)}`, { method: "GET" }, (value) => DecisionResponseSchema.parse(value))).decision;
      },
      async choose(decisionId, body) {
        return (await request(`/api/agents/decisions/${encodeURIComponent(decisionId)}/choose`, { method: "POST", body: JSON.stringify(body) }, (value) => DecisionResponseSchema.parse(value))).decision;
      },
    },
    projectTests: {
      state(projectPath) {
        return request(`/api/agents/project-tests?projectPath=${encodeURIComponent(projectPath)}`, { method: "GET" }, (value) => ProjectTestsStateSchema.parse(value));
      },
      async run(projectPath, failedOnly) {
        return (await request("/api/agents/project-tests/run", { method: "POST", body: JSON.stringify({ projectPath, failedOnly }) }, (value) => RunProjectTestsResponseSchema.parse(value))).run;
      },
      ci(projectPath) {
        return request(`/api/agents/project-tests/ci?projectPath=${encodeURIComponent(projectPath)}`, { method: "GET" }, (value) => ProjectCiSchema.parse(value));
      },
      rerunFailedCi(projectPath) {
        return request("/api/agents/project-tests/ci/rerun-failed", { method: "POST", body: JSON.stringify({ projectPath }) }, (value) => RerunFailedCiResponseSchema.parse(value));
      },
    },
    waitGraph: {
      get(cycleId) {
        const path = cycleId === undefined ? "/api/agents/wait-graph" : `/api/agents/wait-graph/cycles/${encodeURIComponent(cycleId)}?include=timing`;
        return request(path, { method: "GET" }, (value) => WaitGraphSchema.parse(value));
      },
      async release(edgeId) {
        await request(`/api/agents/wait-graph/edges/${encodeURIComponent(edgeId)}`, { method: "DELETE" }, () => undefined);
      },
    },
    sessions: {
      rename: (nodeId, name, baseRevision) => sessionWrite(nodeId, "rename", { name, baseRevision }),
      pin: (nodeId, pinned, baseRevision) => sessionWrite(nodeId, "pin", { pinned, baseRevision }),
      archive: (nodeId, confirmStop) => sessionWrite(nodeId, "archive", { confirmStop }),
      archiveTerminal: ref => request("/api/agents/sessions/archive-terminal",
        { method: "POST", body: JSON.stringify({ ...ref, confirmStop: true }) },
        value => AgentNodeSchema.parse((value as { node?: unknown }).node)),
      restore: (nodeId) => sessionWrite(nodeId, "restore", {}),
      async remove(nodeId) {
        await request(`/api/agents/sessions/${encodeURIComponent(nodeId)}`, { method: "DELETE" }, () => undefined);
      },
      async stop(nodeId) {
        await request(`/api/agents/sessions/${encodeURIComponent(nodeId)}/stop`, { method: "POST", body: "{}" }, () => undefined);
      },
      listArchived(before) {
        return request(`/api/agents/sessions/archived${before ? `?before=${encodeURIComponent(before)}` : ""}`, { method: "GET" },
          (value) => ArchivedSessionsResponseSchema.parse(value));
      },
    },
    races: {
      async create(body) {
        return (await request("/api/agents/races", { method: "POST", body: JSON.stringify(body) }, (value) => RaceResponseSchema.parse(value))).race;
      },
      async diff(raceId) {
        return (await request(`/api/agents/races/${encodeURIComponent(raceId)}/diff`, { method: "GET" }, (value) => RaceDiffResponseSchema.parse(value))).diff;
      },
      async merge(raceId, body) {
        return (await request(`/api/agents/races/${encodeURIComponent(raceId)}/merge`, { method: "POST", body: JSON.stringify(body) }, (value) => MergeRaceResponseSchema.parse(value))).result;
      },
      list() {
        return request("/api/agents/races", { method: "GET" }, (value) => RacesListResponseSchema.parse(value).races);
      },
      async get(raceId) {
        return (await request(`/api/agents/races/${encodeURIComponent(raceId)}`, { method: "GET" }, (value) => RaceResponseSchema.parse(value))).race;
      },
      async pick(raceId, body) {
        return (await request(`/api/agents/races/${encodeURIComponent(raceId)}/pick`, { method: "POST", body: JSON.stringify(body) }, (value) => RaceResponseSchema.parse(value))).race;
      },
      async unpick(raceId, baseRevision) {
        return (await request(`/api/agents/races/${encodeURIComponent(raceId)}/unpick`, { method: "POST", body: JSON.stringify({ baseRevision }) }, (value) => RaceResponseSchema.parse(value))).race;
      },
      saveBenchmark(raceId) {
        return request(`/api/agents/races/${encodeURIComponent(raceId)}/benchmark`, { method: "POST", body: "{}" },
          (value) => RaceBenchmarkSchema.parse((value as { benchmark?: unknown }).benchmark));
      },
      async rerunBenchmark(benchmarkId) {
        return (await request(`/api/agents/benchmarks/${encodeURIComponent(benchmarkId)}/rerun`, { method: "POST", body: JSON.stringify({ clientRequestId: randomRequestId() }) },
          (value) => RaceResponseSchema.parse(value))).race;
      },
      async cancel(raceId, baseRevision) {
        return (await request(`/api/agents/races/${encodeURIComponent(raceId)}/cancel`, { method: "POST", body: JSON.stringify({ baseRevision }) }, (value) => RaceResponseSchema.parse(value))).race;
      },
    },
    spawn(body) {
      if (slot) return slot.agents.spawn(body);
      return request("/api/agents/spawn", { method: "POST", body: JSON.stringify(body) }, (value) => SpawnResponseSchema.parse(value));
    },
    approvals: {
      get(approvalId) {
        return request(`/api/agents/approvals/${encodeURIComponent(approvalId)}`, { method: "GET" },
          (value) => AgentApprovalSchema.parse((value as { approval?: unknown }).approval));
      },
      decide(approvalId, body) {
        return request(`/api/agents/approvals/${encodeURIComponent(approvalId)}/decision`, { method: "POST", body: JSON.stringify(body) },
          (value) => DecideApprovalResponseSchema.parse(value));
      },
    },
    stream: {
      open({ cursor, includeNextRepingAt, includeLastReplyAt, onFrame, onOpen, onClose }) {
        const path = `/ws/agents/stream${cursor === null ? "" : `?after=${cursor}`}`;
        let socket: AgentsSocket | null = null;
        let closed = false;
        const finish = () => {
          if (closed) return;
          closed = true;
          onClose();
        };
        void Promise.resolve().then(() => transport.socketUrl(path)).then((boundUrl) => {
          if (closed) return;
          // The slot transport accepts only the base path and resume cursor. Add the response
          // capability after it binds the destination and credential.
          const url = new URL(boundUrl);
          if (includeNextRepingAt) url.searchParams.set(INBOX_REPING_STREAM_QUERY, "1");
          if (includeLastReplyAt) url.searchParams.set(AGENT_REPLY_STREAM_QUERY, "1");
          const opened = transport.createSocket ? transport.createSocket(url.href) : (new WebSocket(url) as unknown as AgentsSocket);
          socket = opened;
          opened.addEventListener("open", () => { if (!closed) onOpen?.(); });
          const socketOrigin = url.origin;
          opened.addEventListener("message", (event) => {
            if (closed) return;
            // Only frames from the socket we opened; an empty origin is what some runtimes report for WebSockets.
            if (event.origin && event.origin !== socketOrigin) return;
            if (typeof event.data !== "string") return;
            const frame = parseAgentsServerFrame(event.data);
            if (frame) onFrame(frame);
          });
          opened.addEventListener("close", finish);
        }, (error: unknown) => {
          console.warn("[agents] stream URL unavailable:", error instanceof Error ? error.name : "unknown_error");
          finish();
        });
        return {
          send(frame) {
            if (socket?.readyState === 1) socket.send(JSON.stringify(frame));
          },
          close() {
            closed = true;
            socket?.close(1000, "done");
          },
        };
      },
    },
  };
}
