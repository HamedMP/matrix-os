// Follows herdr-core's `events.subscribe` on its own plain-mode connection
// (spec 2706 layer 4): one snapshot, then every fact change in order. The
// Terminal window gets status as it changes instead of listing on a timer.
// A plain connection carries only JSON lines, so this never touches the framed
// client the attachments use.
import { StringDecoder } from "node:string_decoder";
import { z } from "zod/v4";
import { isAbsolute, relative, sep } from "node:path";
import { agentWireFactsFromHc, herdrTerminalLocationFromLabels, herdrTerminalTabDisplayLabel, terminalCurrentAction, TerminalFolderPathSchema } from "@matrix-os/contracts/terminal-agent-status";
import { StudioNativeTerminalLaunchSchema, StudioSpaceRepoKeySchema } from "@matrix-os/contracts/studio";
import {
  LOCAL_TERMINAL_ADDRESS_PATTERN, LOCAL_TERMINAL_FACTS_MAX, LocalTerminalStatusSchema, type LocalTerminalFact,
} from "../../shared/local-terminals";
import { describeError } from "./describe-error";
import type { HcSocket } from "./hc-client";
import { safeTerminalTitle, TERMINAL_TITLE_LABEL, TERMINAL_TITLE_SOURCE_LABEL } from "./hc-sessions";
import { TERMINAL_LAUNCH_REPO_LABEL } from "./launch-origin";

/** The longest line read: a snapshot of every terminal with its full argv. */
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const HANDSHAKE_TIMEOUT_MS = 5_000;
// The core sends a heartbeat every 15 s; three missed means the line is dead.
const SILENCE_MS = 45_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const CHANGE_DELAY_MS = 50;
/** Herdr's label for the turn the person last looked at. */
export const HERDR_SEEN_LABEL = "herdr.seen";
/** A finished terminal the person opened after it ended. */
export const FINISHED_SEEN_LABEL = "matrix.seen.finished";
const AGENT_LABEL = "matrix.agent";
const AGENTS = new Set(["claude", "codex", "opencode", "pi"]);
// What each agent calls itself in its OSC 7501 reports.
const AGENT_APPS: Record<string, LocalTerminalFact["agent"]> = { "claude-code": "claude", claude: "claude", codex: "codex", opencode: "opencode", pi: "pi" };

const HelloSchema = z.object({ id: z.literal(1), result: z.object({ version: z.string().max(32), generation: z.number().int() }) });
const SubscribedSchema = z.object({ id: z.literal(2), result: z.object({ terminals: z.array(z.unknown()).max(LOCAL_TERMINAL_FACTS_MAX * 4) }) });
const NotificationSchema = z.object({ method: z.string().max(32), params: z.unknown().optional() });
const EventSchema = z.object({
  type: z.string().max(32),
  terminal: z.string().regex(LOCAL_TERMINAL_ADDRESS_PATTERN),
  data: z.record(z.string(), z.unknown()).catch({}),
});
// Only what a fact needs; everything else the core says is ignored.
const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const StatusSchema = z.object({
  state: z.string().max(32),
  app: z.string().max(64).optional().catch(undefined),
  title: z.string().max(4_096).optional().catch(undefined),
  msg: z.string().max(4_096).optional().catch(undefined),
}).nullable().optional().catch(null);
// Control characters and bidirectional overrides can disguise a message.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const safeMessage = (value: string | undefined) => value?.replace(UNSAFE_CHARS, "").trim().slice(0, 200) || undefined;
const safeName = (value: string | null | undefined) => value?.replace(UNSAFE_CHARS, "").trim().slice(0, 120) || undefined;
const sessionTitle = (status: z.infer<typeof StatusSchema>) => status?.app && Object.hasOwn(AGENT_APPS, status.app)
  ? safeName(status.title) : undefined;
const LabelsSchema = z.record(z.string().max(128), z.string().max(1_024)).nullable().optional().catch(null);
const ForegroundSchema = z.object({
  name: z.string().max(256).optional().catch(undefined),
  cwd: z.string().max(4_096).optional().catch(undefined),
  argv: z.array(z.string().max(4_096)).max(256).optional().catch(undefined),
});
const TerminalSchema = z.object({
  address: z.string().regex(LOCAL_TERMINAL_ADDRESS_PATTERN),
  state: z.enum(["live", "finished"]),
  title: z.string().nullable().optional().catch(null),
  name: z.string().nullable().optional().catch(null),
  parent: z.string().nullable().optional().catch(null),
  status: StatusSchema,
  status_ms: Count.nullable().optional().catch(null),
  created_ms: Count.nullable().optional().catch(null),
  finished_ms: Count.nullable().optional().catch(null),
  turn: Count.optional().catch(0),
  labels: LabelsSchema,
  cwd: z.string().max(4_096).optional().catch(undefined),
  foreground: ForegroundSchema.nullable().optional().catch(null),
});

function foregroundFact(foreground: unknown): LocalTerminalFact["foreground"] {
  const resolved = agentWireFactsFromHc({ foreground }, { observedAtMs: null }).foreground;
  return resolved ? { name: resolved.name, ...(resolved.agent ? { agent: resolved.agent } : {}) } : undefined;
}
/** The last two parts of a folder, for display. */
function shortFolder(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const parts = path.replace(UNSAFE_CHARS, "").split("/").filter(Boolean);
  const short = parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : `/${parts.join("/")}`;
  return short.slice(0, 96) || undefined;
}

interface Tracked {
  title: string | null;
  name: string | null;
  createdMs: number | null;
  launch?: LocalTerminalFact["launch"];
  labels: Record<string, string>;
  status: LocalTerminalFact["status"];
  message: string | undefined;
  app: string | undefined;
  agentSessionTitle: string | undefined;
  currentAction?: LocalTerminalFact["currentAction"];
  /** Unlike the display fallback, action evidence requires a current observation. */
  actionForegroundAgent?: string;
  statusAt: number | null;
  turn: number;
  finished: boolean;
  parent: string | undefined;
  program: string | undefined;
  foreground: LocalTerminalFact["foreground"];
  folder: string | undefined;
  currentFolder: LocalTerminalFact["currentFolder"];
}

function localCurrentFolder(
  home: string | undefined, address: string, path: string | undefined, at: number,
  previous?: LocalTerminalFact["currentFolder"],
): LocalTerminalFact["currentFolder"] {
  // A homedir from this process has no meaning on an SSH machine.
  if (!home || address.includes("/") || !path || !isAbsolute(path) || path.endsWith(" (deleted)")) return undefined;
  const cwd = TerminalFolderPathSchema.safeParse(relative(home, path).split(sep).join("/")).data;
  if (cwd === undefined) return undefined;
  return previous?.cwd === cwd ? previous : { cwd, updatedAt: new Date(at).toISOString() };
}

function trackedFrom(raw: unknown, homePath: string | undefined, at: number): [string, Tracked] | null {
  const parsed = TerminalSchema.safeParse(raw);
  if (!parsed.success) return null;
  const terminal = parsed.data;
  const status = LocalTerminalStatusSchema.safeParse(terminal.status?.state);
  // The receiving core already translates mirrored parent addresses. A bare ID can be local.
  const parent = terminal.parent;
  const finished = terminal.state === "finished";
  const foreground = finished ? undefined : foregroundFact(terminal.foreground);
  const repo = StudioSpaceRepoKeySchema.safeParse(terminal.labels?.[TERMINAL_LAUNCH_REPO_LABEL]);
  const launch = StudioNativeTerminalLaunchSchema.safeParse({ cwd: terminal.cwd, ...(repo.success ? { repoKey: repo.data } : {}) });
  return [terminal.address, {
    title: terminal.title ?? null,
    name: terminal.name ?? null,
    createdMs: terminal.created_ms ?? null,
    ...(terminal.created_ms && launch.success ? { launch: launch.data } : {}),
    labels: terminal.labels ?? {},
    status: finished || !status.success ? null : status.data,
    message: finished || !status.success ? undefined : safeMessage(terminal.status?.msg),
    app: terminal.status?.app,
    agentSessionTitle: finished || !status.success ? undefined : sessionTitle(terminal.status),
    currentAction: terminalCurrentAction(terminal.status, foreground?.agent),
    actionForegroundAgent: foreground?.agent,
    statusAt: (finished ? terminal.finished_ms : terminal.status_ms) ?? terminal.created_ms ?? null,
    turn: terminal.turn ?? 0,
    finished,
    parent: parent && parent !== terminal.address && LOCAL_TERMINAL_ADDRESS_PATTERN.test(parent) ? parent : undefined,
    program: finished ? undefined : terminal.foreground?.name?.replace(UNSAFE_CHARS, "").slice(0, 64) || undefined,
    foreground,
    folder: shortFolder(terminal.foreground?.cwd ?? terminal.cwd),
    currentFolder: finished ? undefined : localCurrentFolder(homePath, terminal.address, terminal.foreground?.cwd, at),
  }];
}

function factFrom(id: string, tracked: Tracked): LocalTerminalFact {
  const seen = Number.parseInt(tracked.labels[HERDR_SEEN_LABEL] ?? "", 10);
  const labelled = tracked.labels[AGENT_LABEL];
  const agent = labelled && AGENTS.has(labelled) ? labelled as LocalTerminalFact["agent"] : tracked.app && Object.hasOwn(AGENT_APPS, tracked.app) ? AGENT_APPS[tracked.app] : undefined;
  const { space, tab } = herdrTerminalLocationFromLabels(tracked.labels);
  const herdrTabLabel = tab ? null : herdrTerminalTabDisplayLabel(tracked.labels);
  const titleSource = tracked.labels[TERMINAL_TITLE_SOURCE_LABEL];
  const named = titleSource === "folder" ? undefined : safeName(tracked.labels[TERMINAL_TITLE_LABEL]);
  const terminalName = named ?? safeName(tracked.name);
  return {
    id,
    ...(tracked.createdMs && { createdAtMs: tracked.createdMs }),
    ...(tracked.launch && { launch: tracked.launch }),
    title: safeTerminalTitle(tracked.labels[TERMINAL_TITLE_LABEL], tracked.title, tracked.name),
    ...(terminalName ? { terminalName } : {}),
    ...(named && titleSource === "user" ? { terminalNameSource: "user" } : {}),
    ...(space ? { space } : {}),
    ...(tab ? { tab } : {}),
    ...(herdrTabLabel ? { herdrTabLabel } : {}),
    ...(tracked.agentSessionTitle ? { agentSessionTitle: tracked.agentSessionTitle } : {}),
    ...(tracked.currentAction ? { currentAction: tracked.currentAction } : {}),
    ...(tracked.foreground !== undefined ? { foreground: tracked.foreground } : {}),
    status: tracked.status,
    ...(tracked.status && tracked.message ? { statusMessage: tracked.message } : {}),
    statusAt: tracked.statusAt,
    turn: tracked.turn,
    seenTurn: Number.isSafeInteger(seen) && seen >= 0 ? seen : null,
    finished: tracked.finished,
    ...(tracked.finished ? { finishedSeen: tracked.labels[FINISHED_SEEN_LABEL] === "1" } : {}),
    ...(tracked.parent ? { parent: tracked.parent } : {}),
    ...(agent ? { agent } : {}),
    ...(tracked.program ? { program: tracked.program } : {}),
    ...(tracked.folder ? { folder: tracked.folder } : {}),
    ...(tracked.currentFolder ? { currentFolder: tracked.currentFolder } : {}),
  };
}

export interface LocalTerminalEventsOptions {
  /** A new connection to the core's socket. */
  open(): HcSocket;
  expectedVersion: string;
  homePath?: string;
  onChange(facts: LocalTerminalFact[]): void;
  now?: () => number;
}

export function createLocalTerminalEvents(options: LocalTerminalEventsOptions) {
  const now = options.now ?? Date.now;
  // Bounded: replaced by each snapshot, trimmed to LOCAL_TERMINAL_FACTS_MAX (live first).
  let terminals = new Map<string, Tracked>();
  let socket: HcSocket | null = null;
  let running = false;
  let backoff = RECONNECT_MIN_MS;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let silence: ReturnType<typeof setTimeout> | null = null;
  let changed: ReturnType<typeof setTimeout> | null = null;

  const facts = (): LocalTerminalFact[] => {
    const all = [...terminals].map(([id, tracked]) => factFrom(id, tracked));
    const live = all.filter((fact) => !fact.finished);
    const finished = all.filter((fact) => fact.finished).sort((left, right) => (right.statusAt ?? 0) - (left.statusAt ?? 0));
    return [...live, ...finished].slice(0, LOCAL_TERMINAL_FACTS_MAX);
  };

  const announce = () => {
    if (changed || !running) return;
    changed = setTimeout(() => {
      changed = null;
      if (running) options.onChange(facts());
    }, CHANGE_DELAY_MS);
  };

  const clearTimers = () => {
    if (silence) clearTimeout(silence);
    silence = null;
  };

  const drop = (opened: HcSocket, delay: number) => {
    if (socket !== opened) return;
    socket = null;
    clearTimers();
    opened.destroy();
    for (const [id, tracked] of terminals) {
      if (!tracked.finished) {
        terminals.set(id, { ...tracked, currentFolder: undefined, foreground: null, agentSessionTitle: undefined, currentAction: undefined, actionForegroundAgent: undefined });
      }
    }
    announce();
    if (!running || retry) return;
    retry = setTimeout(() => { retry = null; connect(); }, delay);
    if (delay > 0) backoff = Math.min(backoff * 2, RECONNECT_MAX_MS);
  };

  const apply = (event: z.infer<typeof EventSchema>) => {
    const { type, terminal: id, data } = event;
    if (type === "created" || type === "restarted") {
      const entry = trackedFrom(data, options.homePath, now());
      if (entry && entry[0] === id) terminals.set(id, entry[1]);
      return;
    }
    if (type === "removed") { terminals.delete(id); return; }
    const tracked = terminals.get(id);
    if (!tracked) return;
    switch (type) {
      case "status": {
        const status = StatusSchema.parse(data.status);
        const word = LocalTerminalStatusSchema.safeParse(status?.state);
        terminals.set(id, {
          ...tracked, status: word.success ? word.data : null, message: word.success ? safeMessage(status?.msg) : undefined,
          agentSessionTitle: !tracked.finished && word.success ? sessionTitle(status) : undefined,
          currentAction: tracked.finished ? undefined : terminalCurrentAction(status, tracked.actionForegroundAgent),
          app: status?.app ?? tracked.app, statusAt: now(),
        });
        return;
      }
      case "turn": {
        const turn = Count.safeParse(data.turn);
        if (turn.success) terminals.set(id, { ...tracked, turn: turn.data });
        return;
      }
      case "labels":
        terminals.set(id, { ...tracked, labels: LabelsSchema.parse(data.labels) ?? {} });
        return;
      case "title": {
        const title = z.string().nullable().catch(null).parse(data.title);
        terminals.set(id, { ...tracked, title });
        return;
      }
      case "foreground": {
        const foreground = ForegroundSchema.catch({}).parse(data);
        const observed = tracked.finished ? undefined : foregroundFact(foreground);
        terminals.set(id, {
          ...tracked,
          program: foreground.name?.replace(UNSAFE_CHARS, "").slice(0, 64) || tracked.program,
          foreground: tracked.finished ? undefined : observed ?? null,
          currentAction: observed?.agent && observed.agent === tracked.actionForegroundAgent ? tracked.currentAction : undefined,
          actionForegroundAgent: observed?.agent,
          folder: shortFolder(foreground.cwd) ?? tracked.folder,
          currentFolder: tracked.finished ? undefined : localCurrentFolder(options.homePath, id, foreground.cwd, now(), tracked.currentFolder),
        });
        return;
      }
      case "lost":
        terminals.set(id, { ...tracked, currentFolder: undefined, foreground: null, agentSessionTitle: undefined, currentAction: undefined, actionForegroundAgent: undefined });
        return;
      case "finished": {
        const at = Count.nullable().catch(null).parse(data.finished_ms);
        terminals.set(id, { ...tracked, finished: true, status: null, message: undefined, program: undefined,
          foreground: undefined, agentSessionTitle: undefined, currentAction: undefined, actionForegroundAgent: undefined, currentFolder: undefined, statusAt: at ?? now() });
        return;
      }
      default:
        return;
    }
  };

  function connect(): void {
    if (!running || socket) return;
    let opened: HcSocket;
    try {
      opened = options.open();
    } catch (error: unknown) {
      console.warn("[local-terminals] events connect failed:", describeError(error));
      retry = setTimeout(() => { retry = null; connect(); }, backoff);
      backoff = Math.min(backoff * 2, RECONNECT_MAX_MS);
      return;
    }
    socket = opened;
    let buffered = "";
    // A character can be split across reads.
    const decoder = new StringDecoder("utf8");
    let stage: "hello" | "subscribe" | "events" = "hello";
    const quiet = (ms: number) => {
      if (silence) clearTimeout(silence);
      silence = setTimeout(() => {
        console.warn("[local-terminals] events went silent; reconnecting");
        drop(opened, backoff);
      }, ms);
    };
    quiet(HANDSHAKE_TIMEOUT_MS);

    const onLine = (line: string) => {
      const message: unknown = JSON.parse(line);
      if (stage === "hello") {
        const hello = HelloSchema.safeParse(message);
        if (!hello.success || hello.data.result.generation !== 1 || hello.data.result.version !== options.expectedVersion) {
          throw new Error("local terminal runtime refused for events");
        }
        stage = "subscribe";
        opened.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "events.subscribe", params: {} })}\n`);
        return;
      }
      if (stage === "subscribe") {
        const subscribed = SubscribedSchema.safeParse(message);
        if (!subscribed.success) throw new Error("local terminal events refused");
        stage = "events";
        backoff = RECONNECT_MIN_MS;
        const next = new Map<string, Tracked>();
        for (const raw of subscribed.data.result.terminals) {
          const entry = trackedFrom(raw, options.homePath, now());
          if (!entry) continue;
          const [id, tracked] = entry;
          const previous = terminals.get(id);
          // A snapshot can restore a terminal's labels before it has a new foreground observation.
          if (!tracked.finished && tracked.foreground === undefined && previous?.foreground === null
            && previous.createdMs === tracked.createdMs) tracked.foreground = null;
          next.set(id, tracked);
        }
        terminals = next;
        quiet(SILENCE_MS);
        announce();
        return;
      }
      const notification = NotificationSchema.safeParse(message);
      if (!notification.success) return;
      quiet(SILENCE_MS);
      if (notification.data.method === "missed") {
        // A fresh subscription brings a fresh snapshot.
        drop(opened, 0);
        return;
      }
      if (notification.data.method !== "event") return;
      const event = EventSchema.safeParse(notification.data.params);
      if (!event.success) return;
      apply(event.data);
      if (terminals.size > LOCAL_TERMINAL_FACTS_MAX * 2) {
        terminals = new Map(facts().map((fact) => [fact.id, terminals.get(fact.id)!]));
      }
      announce();
    };

    opened.on("data", (chunk) => {
      if (socket !== opened) return;
      try {
        buffered += decoder.write(chunk);
        let newline = buffered.indexOf("\n");
        while (newline >= 0 && socket === opened) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          if (line.trim()) onLine(line);
          newline = buffered.indexOf("\n");
        }
        if (buffered.length > MAX_LINE_BYTES) throw new Error("local terminal event line too long");
      } catch (error: unknown) {
        console.warn("[local-terminals] events failed:", describeError(error));
        drop(opened, backoff);
      }
    });
    opened.on("error", (error) => {
      console.warn("[local-terminals] events connection error:", describeError(error));
      drop(opened, backoff);
    });
    opened.on("close", () => drop(opened, backoff));
    opened.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: {} })}\n`);
  }

  return {
    /** Starts following, if not already. */
    start(): void {
      if (running) return;
      running = true;
      backoff = RECONNECT_MIN_MS;
      connect();
    },
    /** Stops following and forgets every fact. */
    stop(): void {
      running = false;
      if (retry) clearTimeout(retry);
      if (changed) clearTimeout(changed);
      retry = null;
      changed = null;
      clearTimers();
      const open = socket;
      socket = null;
      open?.destroy();
      terminals = new Map();
    },
    facts,
    /** The facts of one terminal, if listed. */
    fact(id: string): LocalTerminalFact | undefined {
      const tracked = terminals.get(id);
      return tracked ? factFrom(id, tracked) : undefined;
    },
  };
}

export type LocalTerminalEvents = ReturnType<typeof createLocalTerminalEvents>;
