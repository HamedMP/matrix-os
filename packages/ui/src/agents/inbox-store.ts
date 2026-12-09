/**
 * One inbox controller per computer: first page from `inbox.list`, then the
 * ordered stream from that page's seq. A resnapshot buffers live events until
 * the refetch lands, then applies only those after the refetch's seq, so no
 * event is lost or applied twice. Connection loss shows "reconnecting" after
 * 800 ms and "offline" after 5 s (coyote time), never on a blip.
 */
import type { ActivityInboxItem, AgentNode, AgentsServerFrame, InboxActRequest } from "@matrix-os/contracts/agents-orchestration";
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

export interface AgentsInboxComputer {
  computerId: string;
  name: string;
  client: AgentsClient;
}

export interface AgentsInboxStore {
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
  /** "Mark all read" on every computer up to what this client has seen (INB-6). */
  markAllRead(device: string): Promise<void>;
}

type Timer = ReturnType<typeof setTimeout>;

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
  const controllers = new Map<string, { stop(): void; reload(): void }>();
  let running = false;

  function publish(): void {
    for (const listener of listeners) listener();
  }

  function update(computerId: string, change: (state: ComputerInboxState) => ComputerInboxState): void {
    states = states.map((state) => (state.computerId === computerId ? change(state) : state));
    publish();
  }

  function controller(computer: AgentsInboxComputer) {
    let socket: ReturnType<AgentsClient["stream"]["open"]> | null = null;
    let stopped = false;
    let attempt = 0;
    let reconnectTimer: Timer | null = null;
    let lostTimers: Timer[] = [];
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let buffering: AgentsServerFrame[] | null = null;
    let generation = 0;

    const set = (connection: InboxConnection) => update(computer.computerId, (state) => (state.connection === connection ? state : { ...state, connection }));
    const clearLost = () => {
      for (const timer of lostTimers) clearTimeout(timer);
      lostTimers = [];
    };

    function applyFrame(frame: AgentsServerFrame): void {
      if (frame.type !== "event") return;
      const { event } = frame;
      if (event.type === "inbox.item.upserted" || event.type === "inbox.item.resolved") {
        const item = (event.payload as { item: ActivityInboxItem }).item;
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

    /** Returns whether the page landed. */
    async function load(): Promise<boolean> {
      const mine = ++generation;
      update(computer.computerId, (state) => ({ ...state, status: state.status === "ready" ? "ready" : "loading" }));
      try {
        const [page, nodes] = await Promise.all([
          computer.client.inbox.list({ limit: FIRST_PAGE }),
          // Nodes are optional: an older gateway without them still shows the inbox.
          computer.client.nodes.list().catch((error: unknown) => {
            console.warn("[agents] nodes unavailable:", errorCode(error));
            return null;
          }),
        ]);
        if (stopped || mine !== generation) return false;
        update(computer.computerId, (state) => {
          const next = applyInboxPage(state, page.items, page.counts, now(), true);
          return nodes ? applyNodeList(next, nodes) : next;
        });
        const buffered = buffering;
        buffering = null;
        for (const frame of buffered ?? []) applyFrame(frame);
        return true;
      } catch (error: unknown) {
        if (stopped || mine !== generation) return false;
        buffering = null;
        // Cached rows stay visible (dimmed by the renderer); the error is a code, never server text.
        update(computer.computerId, (state) => ({ ...state, status: "error", errorCode: errorCode(error) }));
        return false;
      }
    }

    /** The list first, then the stream from that page's seq, so nothing between them is missed. */
    async function bootstrap(): Promise<void> {
      if (stopped) return;
      if (await load()) {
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
        onOpen() {
          attempt = 0;
        },
        onFrame(frame) {
          if (frame.type === "ready") {
            clearLost();
            set("live");
            return;
          }
          if (frame.type === "resync_required") {
            clearLost();
            set("live");
            buffering = [];
            void load();
            return;
          }
          if (frame.type === "error") {
            update(computer.computerId, (current) => ({ ...current, status: current.status === "ready" ? current.status : "error", errorCode: frame.code }));
            return;
          }
          if (frame.type === "shutdown") return;
          if (buffering) buffering.push(frame);
          else applyFrame(frame);
        },
        onClose() {
          socket = null;
          if (stopped) return;
          clearLost();
          lostTimers = [
            setTimeout(() => set("reconnecting"), RECONNECTING_AFTER_MS),
            setTimeout(() => set("offline"), OFFLINE_AFTER_MS),
          ];
          scheduleReconnect();
        },
      });
    }

    pingTimer = setInterval(() => socket?.send({ type: "ping" }), PING_MS);
    void bootstrap();
    return {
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
        clearLost();
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (pingTimer) clearInterval(pingTimer);
        socket?.close();
        socket = null;
      },
    };
  }

  return {
    getSnapshot: () => states,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (running) return;
      running = true;
      for (const computer of options.computers) controllers.set(computer.computerId, controller(computer));
    },
    stop() {
      running = false;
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
      const optimisticState = request.type === "dismiss" ? "dismissed" : request.type === "snooze" ? "snoozed" : request.type === "resolve" ? "resolved" : "open";
      update(computerId, (state) => applyInboxItem(state, { ...item, state: optimisticState, revision: item.revision }, null, now()));
      try {
        const next = await computer.client.inbox.act(item.id, request);
        update(computerId, (state) => applyInboxItem(state, next, null, now()));
        capture("agents_inbox_action", { kind: item.kind, action: request.type, latency_ms: Math.max(0, now() - started) });
        return next;
      } catch (error: unknown) {
        // Never silently revert: restore the row so the person sees it, and let the caller show why.
        update(computerId, (state) => ({ ...state, items: { ...state.items, [item.id]: state.items[item.id] ?? item } }));
        throw error;
      }
    },
    opened() {
      capture("agents_inbox_opened", {});
    },
    clientFor(computerId) {
      return options.computers.find((computer) => computer.computerId === computerId)?.client ?? null;
    },
    async markAllRead(device) {
      await Promise.allSettled(options.computers.map(async (computer) => {
        const state = states.find((candidate) => candidate.computerId === computer.computerId);
        if (!state || state.status !== "ready") return;
        const at = new Date(now()).toISOString();
        update(computer.computerId, (current) => ({
          ...current,
          items: Object.fromEntries(Object.entries(current.items).map(([id, item]) => [id, item.readAt ? item : { ...item, readAt: at, readDevice: device }])),
        }));
        await computer.client.inbox.markRead({ upToSeq: state.cursor, device });
      }));
    },
  };
}
