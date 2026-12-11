/**
 * One inbox controller per computer: first page from `inbox.list`, then the
 * ordered stream from that page's seq. A resnapshot buffers live events until
 * the refetch lands, then applies only those after the refetch's seq, so no
 * event is lost or applied twice. Connection loss shows "reconnecting" after
 * 800 ms and "offline" after 5 s (coyote time), never on a blip.
 */
import type { ActivityInboxItem, AgentNode, AgentsServerFrame, InboxActRequest, InboxCounts } from "@matrix-os/contracts/agents-orchestration";
import type { FolderAgentTaskTarget } from "./folder-agent-task.js";
import { createInventoryReads } from "./inventory-reads.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import {
  applyNode, applyNodeList, applyInboxItem, applyInboxPage, applyReadMarks, emptyComputerInbox, type ComputerInboxState, type InboxConnection,
} from "./inbox-model.js";

export const RECONNECTING_AFTER_MS = 800;
export const OFFLINE_AFTER_MS = 5_000;
const RECONNECT_BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000] as const;
const PING_MS = 20_000;
const UNAVAILABLE_RETRY_MS = 5 * 60_000;
const FIRST_PAGE = 100;
/** Pages read per load (500 items), within INBOX_CLIENT_MAX_ROWS. */
const MAX_PAGES = 5;
/** Frames held while a resync reload is in flight; the resume after it replays the rest. */
const RESYNC_BUFFER_MAX = 500;
const STREAM_REVISIONS_MAX = 2_000;

export interface AgentsInboxComputer {
  computerId: string;
  name: string;
  client: AgentsClient;
}

export type ActivityReviewTarget = { computerId: string; itemId: string };
export type RunningCommand = "space-tree" | "swarm-list" | "send-to-several";
export type AgentsStatusFilter = "working" | "needs-you";
type PageCommand = RunningCommand | AgentsStatusFilter | "new-task" | "activity" | { kind: "folder-task"; target: FolderAgentTaskTarget };

export interface AgentsInboxStore {
  /** A toast can select a row before the host mounts its Agents page. Scoped to this store and owner. */
  activityReview?: { current(): ActivityReviewTarget | null; select(target: ActivityReviewTarget | null): void };
  runningCommand?: { current(): PageCommand | null; select(command: PageCommand | null): void };
  /** A stopped store retires its UI effects before a host remounts on the new runtime. */
  readonly scopeSignal?: AbortSignal;
  getSnapshot(): readonly ComputerInboxState[];
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  retry(computerId?: string): void;
  /** Optimistic action: applied at once, reconciled with the server's revision, never silently reverted. */
  act(computerId: string, item: ActivityInboxItem, request: InboxActRequest): Promise<ActivityInboxItem>;
  /** The Agents page opened (spec 2782 `agents_inbox_opened`). */
  opened(): void;
  clientFor(computerId: string): AgentsClient | null;
  workspaceProjects(computerId: string, signal: AbortSignal): Promise<ReadonlyMap<string, string | null>>;
  /** "Mark all read" up to what this client has seen on the selected computer, or all computers (INB-6). */
  markAllRead(device: string, computerId?: string): Promise<void>;
}

type Timer = ReturnType<typeof setTimeout>;

interface InboxController {
  readonly snapshot: InboxCounts | null;
  stop(): void;
  reload(): void;
}

function errorCode(error: unknown): string {
  if (error instanceof AgentsClientError) return error.code;
  return "unknown";
}

/** Spec 2782 inbox product events; properties are enums and numbers only. */
export interface InboxAnalytics {
  surface: string;
  capture(event: "agents_inbox_opened" | "agents_inbox_action", properties: Record<string, string | number | boolean>): void;
}

export function createAgentsInboxStore(options: {
  computers: readonly AgentsInboxComputer[];
  now?: () => number;
  analytics?: InboxAnalytics;
}): AgentsInboxStore {
  const now = options.now ?? Date.now;
  const capture = (event: Parameters<InboxAnalytics["capture"]>[0], properties: Record<string, string | number | boolean>) => {
    if (!options.analytics) return;
    try {
      options.analytics.capture(event, { ...properties, surface: options.analytics.surface });
    } catch (error: unknown) {
      console.warn("[agents] analytics capture failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };
  let states: ComputerInboxState[] = options.computers.map((computer) => emptyComputerInbox(computer.computerId, computer.name));
  const listeners = new Set<() => void>();
  const controllers = new Map<string, InboxController>();
  let running = false;
  let reviewTarget: ActivityReviewTarget | null = null;
  let runningCommand: PageCommand | null = null;
  let lifecycle = new AbortController();
  const read = createInventoryReads(options.computers.length);

  function publish(): void {
    for (const listener of listeners) listener();
  }

  // Newest item revision each computer's stream delivered, so a failed action never restores a card
  // over a state the server already committed. Bounded, oldest first out.
  const streamRevisions = new Map<string, number>();
  const revisionKey = (computerId: string, itemId: string) => `${computerId}\0${itemId}`;
  function noteStreamRevision(computerId: string, item: ActivityInboxItem): void {
    const key = revisionKey(computerId, item.id);
    const next = Math.max(streamRevisions.get(key) ?? 0, item.revision);
    streamRevisions.delete(key);
    streamRevisions.set(key, next);
    while (streamRevisions.size > STREAM_REVISIONS_MAX) {
      const oldest = streamRevisions.keys().next().value;
      if (oldest === undefined) break;
      streamRevisions.delete(oldest);
    }
  }

  function update(computerId: string, change: (state: ComputerInboxState) => ComputerInboxState): void {
    states = states.map((state) => (state.computerId === computerId ? change(state) : state));
    publish();
  }

  function controller(computer: AgentsInboxComputer): InboxController {
    let socket: ReturnType<AgentsClient["stream"]["open"]> | null = null;
    let stopped = false;
    let attempt = 0;
    let reconnectTimer: Timer | null = null;
    let lostTimers: Timer[] = [];
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let buffering: AgentsServerFrame[] | null = null;
    let generation = 0;
    let listing: AbortController | null = null;
    let snapshot: InboxCounts | null = null;

    let lastFrameAt: number | null = null;
    const lastAnswer = (state: ComputerInboxState) => lastFrameAt === null
      ? state.answeredAt : Math.max(state.answeredAt ?? lastFrameAt, lastFrameAt);
    const set = (connection: InboxConnection) => update(computer.computerId, state => ({
      ...state, connection, answeredAt: lastAnswer(state),
    }));
    const clearLost = () => {
      for (const timer of lostTimers) clearTimeout(timer);
      lostTimers = [];
    };

    function applyFrame(frame: AgentsServerFrame): void {
      if (frame.type !== "event") return;
      const { event } = frame;
      if (event.type === "inbox.item.upserted" || event.type === "inbox.item.resolved") {
        const item = (event.payload as { item: ActivityInboxItem }).item;
        noteStreamRevision(computer.computerId, item);
        update(computer.computerId, (state) => (frame.seq <= state.cursor ? state : applyInboxItem(state, item, frame.seq, now())));
      } else if (event.type.startsWith("node.")) {
        const node = (event.payload as { node: AgentNode }).node;
        update(computer.computerId, (state) => (frame.seq <= state.cursor ? state : applyNode(state, node, frame.seq)));
      } else if (event.type === "inbox.read") {
        const payload = event.payload as { itemIds: string[]; readAt: string; device: string };
        update(computer.computerId, (state) => (frame.seq <= state.cursor ? state : applyReadMarks(state, payload.itemIds, payload.readAt, payload.device, frame.seq)));
      } else {
        update(computer.computerId, (state) => ({ ...state, cursor: Math.max(state.cursor, frame.seq) }));
      }
    }

    /** The first page and, following `nextCursor`, up to MAX_PAGES more, as one snapshot. */
    async function listPages(signal: AbortSignal) {
      const started = now();
      const first = await computer.client.inbox.list({ limit: FIRST_PAGE, signal, includeNextRepingAt: true });
      const items = [...first.items];
      let cursor = first.nextCursor;
      for (let pages = 1; cursor && pages < MAX_PAGES && !stopped; pages += 1) {
        const next = await computer.client.inbox.list({ limit: FIRST_PAGE, cursor, signal, includeNextRepingAt: true });
        items.push(...next.items);
        cursor = next.nextCursor;
      }
      const answeredAt = now();
      return { ...first, items, answeredAt, latencyMs: Math.max(0, answeredAt - started) };
    }

    /** Superseded loads leave subscription and retry decisions to the current load. */
    async function load(): Promise<boolean | undefined> {
      const mine = ++generation;
      listing?.abort();
      listing = new AbortController();
      const { signal } = listing;
      update(computer.computerId, (state) => ({
        ...state, status: state.status === "ready" ? "ready" : "loading", nodesStatus: "loading",
      }));
      const [activity, nodes] = await Promise.allSettled([
        read(() => listPages(signal), signal), read(() => computer.client.nodes.list(signal, true), signal),
      ]);
      if (stopped || mine !== generation) return;
      if (activity.status === "fulfilled") snapshot = activity.value.counts;
      update(computer.computerId, (state) => {
        const next: ComputerInboxState = activity.status === "fulfilled"
          ? { ...applyInboxPage(state, activity.value.items, activity.value.counts, activity.value.answeredAt, true), latencyMs: activity.value.latencyMs }
          : { ...state, status: "error", errorCode: errorCode(activity.reason), answeredAt: lastAnswer(state), unavailableSince: state.unavailableSince ?? now() };
        return nodes.status === "fulfilled" ? applyNodeList(next, nodes.value) : { ...next, nodesStatus: "error" };
      });
      const buffered = buffering;
      buffering = null;
      for (const frame of buffered ?? []) applyFrame(frame);
      return activity.status === "fulfilled";
    }

    /** The list first, then the stream from that page's seq, so nothing between them is missed. */
    async function bootstrap(): Promise<void> {
      if (stopped) return;
      const landed = await load();
      if (landed === undefined || stopped) return;
      if (landed) {
        connect();
        return;
      }
      if (stopped || reconnectTimer) return;
      // Off or not served here (flag off, older gateway): check back rarely, not every few seconds.
      const code = states.find((candidate) => candidate.computerId === computer.computerId)?.errorCode;
      const delay = code === "unavailable" || code === "not_found"
        ? UNAVAILABLE_RETRY_MS
        : RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)]!;
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void bootstrap();
      }, delay);
    }

    function scheduleReconnect(): void {
      if (stopped || reconnectTimer) return;
      const delay = RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)]!;
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    }

    function connect(): void {
      if (stopped) return;
      const state = states.find((candidate) => candidate.computerId === computer.computerId);
      const cursor = state?.cursor ?? 0;
      socket = computer.client.stream.open({
        cursor,
        includeNextRepingAt: true,
        includeLastReplyAt: true,
        onOpen() {
          attempt = 0;
        },
        onFrame(frame) {
          lastFrameAt = now();
          if (frame.type === "ready") {
            clearLost();
            set("live");
            return;
          }
          if (frame.type === "resync_required") {
            clearLost();
            set("live");
            buffering = [];
            // Refetch, then resume the stream from the snapshot's seq so everything after it replays.
            void load().then((landed) => {
              if (!landed || stopped) return;
              const cursor = states.find((candidate) => candidate.computerId === computer.computerId)?.cursor;
              if (cursor !== undefined) socket?.send({ type: "resume", cursor });
            });
            return;
          }
          if (frame.type === "error") {
            update(computer.computerId, (current) => ({ ...current, status: current.status === "ready" ? current.status : "error", errorCode: frame.code }));
            return;
          }
          if (frame.type === "shutdown") return;
          // Bounded while reloading: anything past the cap replays through the resume above.
          if (buffering) {
            if (buffering.length < RESYNC_BUFFER_MAX) buffering.push(frame);
          } else applyFrame(frame);
        },
        onClose() {
          socket = null;
          if (stopped) return;
          // Subsequent failed handshakes belong to the same outage until a ready frame arrives.
          if (lostTimers.length === 0) {
            lostTimers = [
              setTimeout(() => set("reconnecting"), RECONNECTING_AFTER_MS),
              setTimeout(() => set("offline"), OFFLINE_AFTER_MS),
            ];
          }
          scheduleReconnect();
        },
      });
    }

    pingTimer = setInterval(() => socket?.send({ type: "ping" }), PING_MS);
    void bootstrap();
    return {
      get snapshot() { return snapshot; },
      reload() {
        attempt = 0;
        if (!socket) {
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = null;
          void bootstrap();
        } else {
          buffering = [];
          void load();
        }
      },
      stop() {
        stopped = true;
        listing?.abort();
        clearLost();
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (pingTimer) clearInterval(pingTimer);
        socket?.close();
        socket = null;
      },
    };
  }

  return {
    activityReview: {
      current: () => reviewTarget,
      select(target) { if (target !== reviewTarget) { reviewTarget = target; publish(); } },
    },
    runningCommand: {
      current: () => runningCommand,
      select(command) { if (runningCommand !== command) { runningCommand = command; publish(); } },
    },
    get scopeSignal() { return lifecycle.signal; },
    getSnapshot: () => states,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (running) return;
      running = true;
      if (lifecycle.signal.aborted) lifecycle = new AbortController();
      for (const computer of options.computers) controllers.set(computer.computerId, controller(computer));
    },
    stop() {
      running = false;
      lifecycle.abort();
      for (const entry of controllers.values()) entry.stop();
      controllers.clear();
    },
    retry(computerId) {
      for (const [id, entry] of controllers) if (!computerId || id === computerId) entry.reload();
    },
    async act(computerId, item, request) {
      const computer = options.computers.find((candidate) => candidate.computerId === computerId);
      if (!computer) throw new AgentsClientError("not_found");
      const started = now();
      const initialSnapshot = controllers.get(computerId)?.snapshot;
      const replacementSnapshot = () => {
        const latest = controllers.get(computerId)?.snapshot;
        return latest === initialSnapshot ? null : latest;
      };
      const optimisticState = request.type === "dismiss" || request.type === "not_blocked" ? "dismissed" : request.type === "snooze" ? "snoozed" : request.type === "resolve" ? "resolved" : "open";
      update(computerId, (state) => applyInboxItem(state, { ...item, state: optimisticState, revision: item.revision }, null, now()));
      try {
        const next = await computer.client.inbox.act(item.id, request);
        // A replacement snapshot can already reflect an action whose event was skipped during resync.
        const snapshot = replacementSnapshot();
        if ((!snapshot || next.seq > snapshot.seq) && (streamRevisions.get(revisionKey(computerId, item.id)) ?? 0) <= next.revision) {
          update(computerId, (state) => applyInboxItem(state, next, null, now()));
        }
        capture("agents_inbox_action", { kind: item.kind, action: request.type, latency_ms: Math.max(0, now() - started) });
        return next;
      } catch (error: unknown) {
        // Restore the prior row and its count only if no snapshot or newer event reconciled the action.
        if (!replacementSnapshot() && (streamRevisions.get(revisionKey(computerId, item.id)) ?? 0) <= item.revision) {
          update(computerId, (state) => applyInboxItem(state, item, null, now()));
        }
        throw error;
      }
    },
    opened() {
      capture("agents_inbox_opened", {});
    },
    clientFor(computerId) {
      return options.computers.find((computer) => computer.computerId === computerId)?.client ?? null;
    },
    async workspaceProjects(computerId, signal) {
      const computer = options.computers.find((entry) => entry.computerId === computerId);
      if (!computer) throw new AgentsClientError("not_found");
      const scoped = AbortSignal.any([signal, lifecycle.signal]);
      return read(() => computer.client.nodes.workspaceProjects(scoped), scoped);
    },
    async markAllRead(device, computerId) {
      const computers = computerId ? options.computers.filter(computer => computer.computerId === computerId) : options.computers;
      await Promise.allSettled(computers.map(async (computer) => {
        const state = states.find((candidate) => candidate.computerId === computer.computerId);
        if (!state || state.status !== "ready") return;
        const at = new Date(now()).toISOString();
        update(computer.computerId, (current) => ({
          ...current,
          items: Object.fromEntries(Object.entries(current.items).map(([id, item]) => [id, item.readAt ? item : { ...item, readAt: at, readDevice: device, nextRepingAt: undefined }])),
        }));
        await computer.client.inbox.markRead({ upToSeq: state.cursor, device });
      }));
    },
  };
}
