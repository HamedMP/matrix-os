import type { TeamTerminalOwnerEntry, TerminalRef, TerminalWorkspace } from "@matrix-os/contracts";
import { currentTerminalFolder, terminalRefKey, type AgentFactsRead, type TerminalAgentStatusSource } from "./status-source.js";
import { createNativeSidebarTopicCache, terminalSidebarFacts, type NativeSidebarTopicReader, type NativeSidebarTopicRef } from "./sidebar-facts.js";
import type { TerminalSidebarFacts } from "@matrix-os/contracts/terminal-agent-status";
import type { TerminalSeenStore } from "./seen-store.js";
import type { TerminalAgentStatus } from "./verbs.js";
import type { TerminalAgentWireFacts, TerminalCurrentFolder } from "@matrix-os/contracts/terminal-agent-status";

const NO_AGENT_FACTS: AgentFactsRead = { entries: new Map(), fresh: true };

const DEFAULT_POLL_MS = 1_000;
const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_STALE_MS = 60_000;
const MAX_SUBSCRIBERS = 64;
const MAX_BACKLOG_BYTES = 1024 * 1024;
/**
 * Most finished tabs a snapshot carries. Every live tab is always included (the
 * runtime bounds how many can run); finished history fills what is left.
 */
export const TERMINAL_EVENTS_MAX_TABS = 1_024;
/** Team entries the owner feed carries: the most shared terminals one computer hosts. */
const MAX_TEAM_TABS = 64;
/** Longest working folder a stream entry carries (about 1 KiB per tab at most). */
export const MAX_STREAM_CWD_CHARS = 256;

/** A snapshot's tabs: all live ones, then finished history up to the cap. */
function snapshotTabs(facts: Map<string, TerminalTabFacts>): TerminalTabFacts[] {
  const all = [...facts.values()];
  const live = all.filter((entry) => entry.state === "live");
  const finished = all.filter((entry) => entry.state === "finished");
  return [...live, ...finished.slice(0, Math.max(0, TERMINAL_EVENTS_MAX_TABS - live.length))];
}

/** Private input for the Agents node projection. Never part of the terminal wire shape. */
export interface TerminalNodeReport {
  incarnation: string;
  reportedAt: string | null;
}

export interface TerminalTabFacts {
  ref: TerminalRef;
  name: string;
  cwd: string;
  currentFolder?: TerminalCurrentFolder;
  projectId?: string;
  state: "live" | "finished";
  exitCode?: number | null;
  agentStatus?: TerminalAgentStatus;
  statusMessage?: string;
  statusAt?: string;
  nodeReport?: TerminalNodeReport;
  /**
   * Herdr-style agent facts (spec 2772 agent-status S1); each surface resolves
   * them itself. `observedAtMs` is null while fresh, and keeps the last read's
   * time while the runtime cannot answer, so the dot goes stale.
   */
  agentFacts?: TerminalAgentWireFacts;
  sidebar?: TerminalSidebarFacts;
}

export type TerminalEvent =
  | { kind: "agent"; ref: TerminalRef; facts: TerminalAgentWireFacts }
  | { kind: "sidebar"; ref: TerminalRef; facts: TerminalSidebarFacts | null }
  | { kind: "created"; ref: TerminalRef; tab: TerminalTabFacts }
  | { kind: "removed"; ref: TerminalRef }
  | { kind: "finished"; ref: TerminalRef; exitCode: number | null; nodeReport?: TerminalNodeReport }
  | { kind: "status"; ref: TerminalRef; status: TerminalAgentStatus | null; message?: string;
      nodeReport?: TerminalNodeReport; reportOnly?: true }
  | { kind: "title"; ref: TerminalRef; name: string }
  | { kind: "cwd"; ref: TerminalRef; currentFolder: TerminalCurrentFolder | null };

/** A done tab (finished, or reporting `done`): when it became done and whether it was opened since. */
export interface TerminalTabAttention {
  doneAt: string;
  seen: boolean;
}

export type TerminalEventFrame =
  | { type: "snapshot"; seq: number; tabs: TerminalTabFacts[] }
  /**
   * Every done tab by ref key, sent after each snapshot and whenever it changes.
   * Clients that predate it ignore an unknown frame type.
   */
  | { type: "attention"; seq: number; tabs: Record<string, TerminalTabAttention> }
  | { type: "event"; seq: number; event: TerminalEvent }
  /**
   * Spec 2710: presence and who-typed-what for every shared tab someone is
   * watching, by ref key; sent after each snapshot and whenever it changes.
   * Clients that predate it ignore an unknown frame type.
   */
  | { type: "team"; seq: number; tabs: Record<string, TeamTerminalOwnerEntry> }
  | { type: "heartbeat"; seq: number }
  | { type: "missed"; seq: number }
  | { type: "shutdown"; seq: number };

export interface TerminalEventSubscriber {
  send(frame: TerminalEventFrame): void;
  close(): void;
  /** Bytes queued on the transport; above 1 MiB the subscriber misses events and resnapshots. */
  backlog?(): number;
  /** Whether this subscriber may see a tab; tabs it may not see never reach it. Default: every tab. */
  visible?(ref: TerminalRef): boolean;
  includeCwd?: boolean;
  includeSidebar?: boolean;
  includeRowAction?: boolean;
  includeLaunchRepo?: boolean;
  includeNodeReports?: boolean;
  /** Private owner WebSocket only. Preview and API subscribers receive no presence. */
  includeTeam?: boolean;
  includeTeamControlRequests?: boolean;
}

interface SubscriberState extends TerminalEventSubscriber {
  lastTouched: number;
  needsSnapshot: boolean;
  missed: boolean;
}

export interface TerminalEventSubscription {
  touch(): void;
  close(): void;
  /** The person opened this tab: every subscriber learns it is seen. False for a tab the stream does not list. */
  markSeen(ref: TerminalRef): boolean;
}

export interface TerminalEventHub {
  subscribe(subscriber: TerminalEventSubscriber): TerminalEventSubscription;
  /** Spec 2710: replaces the team terminal state the owner sees; bounded by the shared-terminal cap. */
  publishTeam(entries: readonly TeamTerminalOwnerEntry[]): void;
  /**
   * An adopted Herdr space (scope `herdr`, spec 2772 herdr-import) as of the last listing:
   * a subscriber that did not ask for `scopes=herdr` filters these out with `visible`.
   */
  isHerdrWorkspace(workspaceId: string): boolean;
  tick(): Promise<void>;
  size(): number;
  shutdown(): void;
}

interface DoneTab {
  /** When it became done (ISO): its latest `done` report, or (for an ended tab) its last saved change. */
  at: string;
  /** Its program ended; it is done for good. */
  finished: boolean;
}

interface Listed {
  facts: Map<string, TerminalTabFacts>;
  /** Every done tab. Never sent as a fact. */
  done: Map<string, DoneTab>;
}

function factsFrom(workspaces: TerminalWorkspace[], statuses: ReadonlyMap<string, {
  status: TerminalAgentStatus; message?: string; reportedAt?: string;
}>, agentFacts: AgentFactsRead, parents: ReadonlyMap<string, string>, includeSidebar: boolean, topics: ReadonlyMap<string, string>, launchRepos?: ReadonlyMap<string, string>): Listed {
  const facts = new Map<string, TerminalTabFacts>();
  const done = new Map<string, DoneTab>();
  // Every owner tab, so lifecycle changes (an exit and its code) are diffed before any
  // history is trimmed; only snapshots trim finished history.
  const ordered = workspaces.flatMap((workspace) => workspace.tabs.map((tab) => ({ workspace, tab })))
    .filter(({ tab }) => tab.accessScope === "owner");
  const liveIncarnations = new Map<string, string>();
  if (includeSidebar) {
    for (const { workspace, tab } of ordered) {
      if (tab.incarnation && (tab.status === "running" || tab.status === "idle")) {
        liveIncarnations.set(`${workspace.id}:${tab.id}`, tab.incarnation);
      }
    }
  }
  for (const { workspace, tab } of ordered) {
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const finished = tab.status === "exited" || tab.status === "failed";
    const status = finished ? undefined : statuses.get(terminalRefKey(ref));
    const herdrFacts = finished ? undefined : agentFacts.entries.get(terminalRefKey(ref));
    // Children started through the agent registry (agents/run, `matrix shell run`) have
    // no herdr-core parent; the registry's parent is the same relation (S3).
    const registryParent = parents.get(terminalRefKey(ref));
    const agent = herdrFacts && !herdrFacts.parentKey && registryParent ? { ...herdrFacts, parentKey: registryParent } : herdrFacts;
    if (finished) done.set(terminalRefKey(ref), { at: tab.updatedAt, finished: true });
    // An untimed `done` is dated by the tab's last saved change, a stable time, never the read.
    else if (status?.status === "done") done.set(terminalRefKey(ref), { at: status.reportedAt ?? tab.updatedAt, finished: false });
    const currentFolder = currentTerminalFolder(agentFacts, ref, tab);
    const sidebar = includeSidebar ? terminalSidebarFacts(workspace, tab, agentFacts, liveIncarnations, topics.get(terminalRefKey(ref))) : undefined;
    if (sidebar && workspace.scope !== "herdr") {
      const repo = launchRepos?.get(`${terminalRefKey(ref)}:${sidebar.incarnation}`);
      if (repo) sidebar.launchRepoKey = repo;
    }
    facts.set(terminalRefKey(ref), {
      ref,
      name: tab.name,
      // Bounded so a snapshot of every live tab stays small; full folders come from `get`.
      cwd: tab.cwd.slice(0, MAX_STREAM_CWD_CHARS),
      ...(currentFolder ? { currentFolder } : {}),
      ...(workspace.scope === "project" ? { projectId: workspace.projectId } : {}),
      state: finished ? "finished" : "live",
      ...(finished ? { exitCode: tab.exitCode ?? null } : {}),
      ...(tab.incarnation ? { nodeReport: {
        incarnation: tab.incarnation, reportedAt: (finished ? tab.updatedAt : status?.reportedAt) ?? null,
      } } : {}),
      ...(status ? { agentStatus: status.status, ...(status.reportedAt ? { statusAt: status.reportedAt } : {}) } : {}),
      ...(status?.message ? { statusMessage: status.message } : {}),
      ...(agent ? { agentFacts: agentFacts.fresh ? { ...agent, observedAtMs: null } : agent } : {}),
      ...(sidebar ? { sidebar } : {}),
    });
  }
  return { facts, done };
}

/** Older clients validate terminal facts strictly. Project only the fields this subscriber requested. */
function projectTab(tab: TerminalTabFacts, subscriber: TerminalEventSubscriber): TerminalTabFacts {
  const { currentFolder, nodeReport, sidebar, ...base } = tab;
  return {
    ...base,
    ...(subscriber.includeCwd && currentFolder ? { currentFolder } : {}),
    ...(subscriber.includeNodeReports && nodeReport ? { nodeReport } : {}),
    ...(subscriber.includeSidebar && sidebar ? { sidebar: visibleSidebarFacts(sidebar, subscriber) } : {}),
  };
}

function visibleSidebarFacts(facts: TerminalSidebarFacts, subscriber: TerminalEventSubscriber): TerminalSidebarFacts {
  const { parent, currentAction, launchRepoKey, ...base } = facts;
  const [workspaceId, tabId] = parent?.key.split(":") ?? [];
  const showParent = parent && (!subscriber.visible || (workspaceId && tabId && subscriber.visible({ workspaceId, tabId })));
  return {
    ...base,
    ...(showParent ? { parent } : {}),
    ...(subscriber.includeRowAction && currentAction ? { currentAction } : {}),
    ...(subscriber.includeLaunchRepo && launchRepoKey ? { launchRepoKey } : {}),
  };
}

/** Most attention entries sent: as many tabs as a client keeps (live tabs plus finished history). */
export const TERMINAL_ATTENTION_MAX_TABS = 10_240;

/**
 * Every done tab a client can show, from a snapshot or a later event, so each
 * can be marked seen: live ones first, then the most recently done. An ended
 * tab is seen once it was opened after its program ended; a tab reporting
 * `done` once it was opened since that report.
 */
function attentionFrom(facts: Map<string, TerminalTabFacts>, done: ReadonlyMap<string, DoneTab>, seen: TerminalSeenStore | undefined): Record<string, TerminalTabAttention> {
  const entries = [...done].filter(([key]) => facts.has(key))
    .map(([key, entry]) => ({ key, entry, time: Date.parse(entry.at) }))
    .sort((left, right) => Number(left.entry.finished) - Number(right.entry.finished) || (right.time || 0) - (left.time || 0))
    .slice(0, TERMINAL_ATTENTION_MAX_TABS);
  const tabs: Record<string, TerminalTabAttention> = {};
  for (const { key, entry, time } of entries) {
    const opened = seen?.get(key);
    tabs[key] = {
      doneAt: entry.at,
      seen: opened !== undefined && (entry.finished ? opened.finished : Number.isFinite(time) && opened.at >= time),
    };
  }
  return tabs;
}

function diff(previous: Map<string, TerminalTabFacts>, next: Map<string, TerminalTabFacts>): TerminalEvent[] {
  const events: TerminalEvent[] = [];
  for (const [key, tab] of next) {
    const before = previous.get(key);
    if (!before) {
      events.push({ kind: "created", ref: tab.ref, tab });
      continue;
    }
    if (before.currentFolder?.cwd !== tab.currentFolder?.cwd
      || before.currentFolder?.incarnation !== tab.currentFolder?.incarnation
      || before.currentFolder?.updatedAt !== tab.currentFolder?.updatedAt) {
      events.push({ kind: "cwd", ref: tab.ref, currentFolder: tab.currentFolder ?? null });
    }
    if (before.name !== tab.name) events.push({ kind: "title", ref: tab.ref, name: tab.name });
    if (JSON.stringify(before.sidebar) !== JSON.stringify(tab.sidebar)) {
      events.push({ kind: "sidebar", ref: tab.ref, facts: tab.sidebar ?? null });
    }
    const statusChanged = before.agentStatus !== tab.agentStatus || before.statusMessage !== tab.statusMessage;
    const evidenceChanged = before.nodeReport?.incarnation !== tab.nodeReport?.incarnation
      || (tab.agentStatus && tab.agentStatus !== "working" && before.nodeReport?.reportedAt !== tab.nodeReport?.reportedAt);
    if (tab.state === "live" && (statusChanged || evidenceChanged)) {
      events.push({
        kind: "status", ref: tab.ref, status: tab.agentStatus ?? null,
        ...(tab.statusMessage ? { message: tab.statusMessage } : {}),
        ...(tab.nodeReport ? { nodeReport: tab.nodeReport } : {}),
        ...(!statusChanged ? { reportOnly: true } : {}),
      });
    }
    if (tab.state === "live" && tab.agentFacts && JSON.stringify(before.agentFacts) !== JSON.stringify(tab.agentFacts)) {
      events.push({ kind: "agent", ref: tab.ref, facts: tab.agentFacts });
    }
    if (before.state === "live" && tab.state === "finished") {
      events.push({
        kind: "finished", ref: tab.ref, exitCode: tab.exitCode ?? null,
        ...(tab.nodeReport ? { nodeReport: tab.nodeReport } : {}),
      });
    }
  }
  for (const [key, tab] of previous) {
    if (!next.has(key)) events.push({ kind: "removed", ref: tab.ref });
  }
  return events;
}

/**
 * Herdr's `events.subscribe` for canonical terminals: a snapshot, then ordered
 * fact changes, a heartbeat, and `missed` + resnapshot for a slow subscriber.
 * One shared poll serves every subscriber; it runs only while someone listens.
 */
export function createTerminalEventHub(options: {
  runtime: { listWorkspaces(options?: { includeHerdr?: boolean }): Promise<TerminalWorkspace[]> };
  status: TerminalAgentStatusSource;
  now?: () => number;
  pollMs?: number;
  heartbeatMs?: number;
  staleMs?: number;
  autoStart?: boolean;
  /** When each tab was last opened. Without it the hub sends no attention frames and accepts no marks. */
  seen?: TerminalSeenStore;
  /** Child tab key → parent tab key from the agent registry, for children herdr-core has no parent for. */
  parents?: () => Promise<ReadonlyMap<string, string>>;
  nativeTopic?: NativeSidebarTopicReader;
  nativeTopicCandidates?: () => readonly NativeSidebarTopicRef[];
  launchRepos?: () => Promise<ReadonlyMap<string, string>>;
}): TerminalEventHub {
  const now = options.now ?? Date.now;
  const nativeTopics = createNativeSidebarTopicCache({ read: options.nativeTopic, candidates: options.nativeTopicCandidates, now });
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const subscribers = new Set<SubscriberState>();
  let facts: Map<string, TerminalTabFacts> | null = null;
  let launchRepos: ReadonlyMap<string, string> | undefined;
  let readingLaunchRepos = false;
  // Bounded by the listing (at most 1,000 workspaces); replaced on every tick.
  let herdrWorkspaces: ReadonlySet<string> = new Set();
  let previousHerdr: ReadonlySet<string> = new Set();
  let done: Map<string, DoneTab> = new Map();
  let attention: { tabs: Record<string, TerminalTabAttention>; json: string } | null = null;
  let team: { tabs: Record<string, TeamTerminalOwnerEntry>; json: string } = { tabs: {}, json: "{}" };
  const teamFrame = (): TerminalEventFrame => ({ type: "team", seq: ++seq, tabs: team.tabs });
  let seq = 0;
  let pollTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let ticking: Promise<void> | null = null;
  let stopped = false;

  function deliver(subscriber: SubscriberState, frame: TerminalEventFrame): boolean {
    try {
      subscriber.send(frame);
      return true;
    } catch (error: unknown) {
      console.warn("[gateway] terminal event send failed", error instanceof Error ? error.name : "unknown_error");
      return false;
    }
  }

  function evict(subscriber: SubscriberState) {
    subscribers.delete(subscriber);
    try { subscriber.close(); }
    catch (error: unknown) { console.warn("[gateway] terminal event close failed", error instanceof Error ? error.name : "unknown_error"); }
    if (subscribers.size === 0) stopTimers();
  }

  function stopTimers() {
    if (pollTimer) clearInterval(pollTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    pollTimer = null;
    heartbeatTimer = null;
    facts = null;
    done = new Map();
    attention = null;
  }

  /** Recomputes attention; true when it changed. */
  function refreshAttention(): boolean {
    const tabs = facts ? attentionFrom(facts, done, options.seen) : {};
    const json = JSON.stringify(tabs);
    if (attention?.json === json) return false;
    attention = { tabs, json };
    return true;
  }

  const attentionFrame = (): TerminalEventFrame => ({ type: "attention", seq: ++seq, tabs: attention?.tabs ?? {} });
  // Attention names tabs too: a subscriber only learns about the tabs it may see.
  const visibleTo = (subscriber: SubscriberState, frame: TerminalEventFrame): TerminalEventFrame => {
    const visible = subscriber.visible;
    if (frame.type === "team") {
      const tabs: Record<string, TeamTerminalOwnerEntry> = {};
      for (const [key, entry] of Object.entries(frame.tabs)) {
        if (visible && !visible(entry.ref)) continue;
        if (entry.controlRequest && !subscriber.includeTeamControlRequests) {
          const { controlRequest, ...legacy } = entry;
          void controlRequest;
          tabs[key] = legacy;
        } else tabs[key] = entry;
      }
      return { ...frame, tabs };
    }
    if (!visible || frame.type !== "attention") return frame;
    return {
      ...frame,
      tabs: Object.fromEntries(Object.entries(frame.tabs).filter(([key]) => {
        const tab = facts?.get(key);
        return tab !== undefined && visible(tab.ref);
      })),
    };
  };

  function startTimers() {
    if (options.autoStart === false || pollTimer) return;
    pollTimer = setInterval(() => { void tick(); }, options.pollMs ?? DEFAULT_POLL_MS);
    pollTimer.unref();
    heartbeatTimer = setInterval(() => {
      const dead = [...subscribers].filter((subscriber) => !deliver(subscriber, { type: "heartbeat", seq }));
      dead.forEach(evict);
    }, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
    heartbeatTimer.unref();
  }

  async function tickNow() {
    for (const subscriber of [...subscribers]) {
      if (now() - subscriber.lastTouched > staleMs) evict(subscriber);
    }
    if (subscribers.size === 0) return;
    const includeLaunchRepo = [...subscribers].some(({ includeSidebar, includeLaunchRepo }) => includeSidebar && includeLaunchRepo);
    if (includeLaunchRepo && options.launchRepos && !readingLaunchRepos) {
      readingLaunchRepos = true;
      // Launch metadata is advisory. Let the next tick publish it without holding live status.
      void options.launchRepos().then((repos) => { launchRepos = repos; }).catch((error: unknown) => {
        console.warn("[gateway] terminal launch repository facts unavailable", error instanceof Error ? error.name : "unknown_error");
      }).finally(() => { readingLaunchRepos = false; });
    }
    const [workspaces, statuses, agentFacts, parents] = await Promise.all([
      options.runtime.listWorkspaces({ includeHerdr: true }), options.status.list(), options.status.agentFacts?.() ?? NO_AGENT_FACTS,
      options.parents?.().catch((error: unknown) => {
        // Advisory: without it, registry children only lose their parent link on screen.
        console.warn("[gateway] terminal agent parents unavailable", error instanceof Error ? error.name : "unknown_error");
        return new Map<string, string>();
      }) ?? new Map<string, string>(),
    ]);
    // Known before any frame of this tick is built, so a filter never sees an unknown herdr tab.
    // A removed adopted space keeps its classification for this tick, so its `removed` events
    // stay hidden from subscribers that never saw it.
    const listedHerdr = workspaces.filter((workspace) => workspace.scope === "herdr").map((workspace) => workspace.id);
    herdrWorkspaces = new Set([...listedHerdr, ...previousHerdr]);
    previousHerdr = new Set(listedHerdr);
    const includeSidebar = [...subscribers].some(subscriber => subscriber.includeSidebar);
    const topics = nativeTopics.lookup(workspaces, includeSidebar);
    const listed = factsFrom(workspaces, statuses, agentFacts, parents, includeSidebar, topics, includeLaunchRepo ? launchRepos : undefined);
    const next = listed.facts;
    const events = facts ? diff(facts, next) : [];
    facts = next;
    done = listed.done;
    options.seen?.retain(new Set(next.keys()));
    const frames = events.map((event): TerminalEventFrame => ({ type: "event", seq: ++seq, event }));
    if (options.seen && refreshAttention()) frames.push(attentionFrame());
    const dead: SubscriberState[] = [];
    for (const subscriber of subscribers) {
      const backedUp = (subscriber.backlog?.() ?? 0) > MAX_BACKLOG_BYTES;
      if (backedUp) {
        if (!subscriber.missed && frames.length > 0) {
          subscriber.missed = true;
          if (!deliver(subscriber, { type: "missed", seq: ++seq })) dead.push(subscriber);
        }
        continue;
      }
      if (subscriber.needsSnapshot || subscriber.missed) {
        subscriber.needsSnapshot = false;
        subscriber.missed = false;
        const tabs = snapshotTabs(next).filter((tab) => subscriber.visible?.(tab.ref) ?? true);
        const projected = tabs.map((tab) => projectTab(tab, subscriber));
        if (!deliver(subscriber, { type: "snapshot", seq: ++seq, tabs: projected })
          || (options.seen && !deliver(subscriber, visibleTo(subscriber, attentionFrame())))
          || (subscriber.includeTeam && team.json !== "{}" && !deliver(subscriber, visibleTo(subscriber, teamFrame())))) dead.push(subscriber);
        continue;
      }
      for (const frame of frames) {
        if (frame.type === "event" && subscriber.visible && !subscriber.visible(frame.event.ref)) continue;
        if (frame.type === "event") {
          const { event } = frame;
          if (event.kind === "cwd" && !subscriber.includeCwd) continue;
          if (event.kind === "sidebar") {
            if (!subscriber.includeSidebar) continue;
            if (!deliver(subscriber, { ...frame, event: { ...event, facts: event.facts && visibleSidebarFacts(event.facts, subscriber) } })) {
              dead.push(subscriber);
              break;
            }
            continue;
          }
          if (event.kind === "created") {
            if (!deliver(subscriber, { ...frame, event: { ...event, tab: projectTab(event.tab, subscriber) } })) { dead.push(subscriber); break; }
            continue;
          }
          if (event.kind === "status" && !subscriber.includeNodeReports) {
            const { nodeReport, reportOnly, ...legacy } = event;
            void nodeReport;
            if (reportOnly) continue;
            if (!deliver(subscriber, { ...frame, event: legacy })) { dead.push(subscriber); break; }
            continue;
          }
          if (event.kind === "finished" && !subscriber.includeNodeReports) {
            const { nodeReport, ...legacy } = event;
            void nodeReport;
            if (!deliver(subscriber, { ...frame, event: legacy })) { dead.push(subscriber); break; }
            continue;
          }
        }
        if (!deliver(subscriber, visibleTo(subscriber, frame))) {
          dead.push(subscriber);
          break;
        }
      }
    }
    dead.forEach(evict);
  }

  function tick(): Promise<void> {
    ticking ??= tickNow().catch((error: unknown) => {
      console.warn("[gateway] terminal event poll failed", error instanceof Error ? error.name : "unknown_error");
    }).finally(() => { ticking = null; });
    return ticking;
  }

  return {
    isHerdrWorkspace(workspaceId) {
      return herdrWorkspaces.has(workspaceId);
    },
    subscribe(subscriber) {
      if (stopped) throw new Error("Terminal events are shutting down");
      if (subscribers.size >= MAX_SUBSCRIBERS) throw new Error("Terminal event capacity reached");
      const state: SubscriberState = { ...subscriber, lastTouched: now(), needsSnapshot: true, missed: false };
      subscribers.add(state);
      startTimers();
      void tick();
      return {
        touch: () => { state.lastTouched = now(); },
        close: () => {
          if (subscribers.delete(state) && subscribers.size === 0) {
            nativeTopics.clear();
            stopTimers();
          }
        },
        markSeen: (ref) => {
          const key = terminalRefKey(ref);
          if (!options.seen || !facts?.has(key) || (state.visible && !state.visible(ref))) return false;
          options.seen.mark(key, now(), done.get(key)?.finished === true);
          if (refreshAttention()) {
            const frame = attentionFrame();
            const dead: SubscriberState[] = [];
            for (const subscriber of subscribers) {
              if (subscriber.needsSnapshot || subscriber.missed) continue;
              // A backed-up subscriber gets a fresh snapshot (and attention) once it drains.
              if ((subscriber.backlog?.() ?? 0) > MAX_BACKLOG_BYTES) subscriber.missed = true;
              else if (!deliver(subscriber, visibleTo(subscriber, frame))) dead.push(subscriber);
            }
            dead.forEach(evict);
          }
          return true;
        },
      };
    },
    publishTeam(entries) {
      const tabs: Record<string, TeamTerminalOwnerEntry> = {};
      for (const entry of entries.slice(0, MAX_TEAM_TABS)) tabs[terminalRefKey(entry.ref)] = entry;
      const json = JSON.stringify(tabs);
      if (json === team.json) return;
      team = { tabs, json };
      const frame = teamFrame();
      const dead: SubscriberState[] = [];
      for (const subscriber of subscribers) {
        if (!subscriber.includeTeam || subscriber.needsSnapshot || subscriber.missed) continue;
        if ((subscriber.backlog?.() ?? 0) > MAX_BACKLOG_BYTES) subscriber.missed = true;
        else if (!deliver(subscriber, visibleTo(subscriber, frame))) dead.push(subscriber);
      }
      dead.forEach(evict);
    },
    tick,
    size: () => subscribers.size,
    shutdown() {
      stopped = true;
      nativeTopics.clear();
      for (const subscriber of [...subscribers]) {
        deliver(subscriber, { type: "shutdown", seq: ++seq });
        evict(subscriber);
      }
      stopTimers();
    },
  };
}
