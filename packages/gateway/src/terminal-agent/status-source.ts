import type { TerminalRef, TerminalTab } from "@matrix-os/contracts";
import type { TerminalAgentFactsEntry, TerminalAgentFactsOptions, TerminalAgentStatusEntry } from "@matrix-os/terminal-runtime";
import type { TerminalAgentWireFacts, TerminalCurrentFolder, TerminalSidebarBinding } from "@matrix-os/contracts/terminal-agent-status";

const DEFAULT_TTL_MS = 750;

export interface AgentFactsRead {
  entries: ReadonlyMap<string, TerminalAgentWireFacts>;
  fresh: boolean;
  folders?: ReadonlyMap<string, TerminalCurrentFolder>;
  sidebarBindings?: ReadonlyMap<string, TerminalSidebarBinding>;
}

export function currentTerminalFolder(read: AgentFactsRead, ref: TerminalRef, tab: Pick<TerminalTab, "incarnation" | "accessScope" | "status">): TerminalCurrentFolder | undefined {
  if (!read.fresh || tab.accessScope !== "owner" || (tab.status !== "running" && tab.status !== "idle") || !tab.incarnation) return undefined;
  const folder = read.folders?.get(terminalRefKey(ref));
  return folder?.incarnation === tab.incarnation ? folder : undefined;
}

export interface TerminalAgentStatusSource {
  /** Every tab's latest reported status, refreshed at most once per `ttlMs`. */
  list(): Promise<ReadonlyMap<string, TerminalAgentStatusEntry>>;
  get(ref: TerminalRef): Promise<TerminalAgentStatusEntry | undefined>;
  /** When text was last sent into this tab by a terminal verb, if recently. */
  sentAt?(ref: TerminalRef): number | undefined;
  /**
   * Record a successful send: the next read refreshes, and older reports describe
   * the previous turn. `turn` is the herdr-core turn observed before the write.
   */
  noteSent?(ref: TerminalRef, turn?: number): void;
  /**
   * A fresh read of the tab's herdr-core turn, before a send's final checks. It is
   * not recorded until `noteSent`, so a send that fails changes nothing (D58).
   */
  observeSendTurn?(ref: TerminalRef): Promise<number | undefined>;
  /** The turn recorded with the last successful send to this tab, if it was known. */
  sentTurn?(ref: TerminalRef): number | undefined;
  /**
   * Herdr-style agent facts per tab key (spec 2772 agent-status S1), refreshed
   * like `list`. `fresh` is false when the runtime could not answer and these
   * are the last facts it gave.
   */
  agentFacts?(): Promise<AgentFactsRead>;
  /** Bypass cached and in-flight observations when verifying a physical terminal action. */
  readFreshAgentFacts?(): Promise<AgentFactsRead>;
}

const MAX_SENT_TABS = 1_024;

export function terminalRefKey(ref: TerminalRef): string {
  return `${ref.workspaceId}:${ref.tabId}`;
}

/**
 * Shared, short-lived cache over the terminal runtime's per-tab status index, so
 * many waiters and event subscribers cost one socket call per refresh. A
 * runtime that predates the status operation reports no statuses.
 */
export function createTerminalAgentStatusSource(options: {
  runtime: { listAgentStatuses?(): Promise<TerminalAgentStatusEntry[]>; listAgentFacts?(options?: TerminalAgentFactsOptions): Promise<TerminalAgentFactsEntry[]> };
  now?: () => number;
  ttlMs?: number;
}): TerminalAgentStatusSource {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  let cached: { at: number; value: ReadonlyMap<string, TerminalAgentStatusEntry> } | null = null;
  let inFlight: Promise<ReadonlyMap<string, TerminalAgentStatusEntry>> | null = null;
  let warned = false;
  // Bounded: least recently sent tabs drop out past MAX_SENT_TABS.
  const sent = new Map<string, number>();
  const sentTurns = new Map<string, number>();
  /** The turn each tab's last successful send sampled, ambiguous or not. */
  const sampledTurns = new Map<string, number>();

  async function load(): Promise<ReadonlyMap<string, TerminalAgentStatusEntry>> {
    if (!options.runtime.listAgentStatuses) return new Map();
    try {
      const entries = await options.runtime.listAgentStatuses();
      warned = false;
      return new Map(entries.map((entry) => [terminalRefKey(entry.ref), entry]));
    } catch (error: unknown) {
      // Status is advisory: an older or restarting runtime must not fail verbs.
      if (!warned) console.warn("[gateway] terminal agent status unavailable", error instanceof Error ? error.name : "unknown_error");
      warned = true;
      return cached?.value ?? new Map();
    }
  }

  async function list() {
    if (cached && now() - cached.at < ttlMs) return cached.value;
    inFlight ??= load().then((value) => {
      cached = { at: now(), value };
      return value;
    }).finally(() => { inFlight = null; });
    return inFlight;
  }

  let factsCached: { at: number; value: AgentFactsRead } | null = null;
  let factsInFlight: Promise<AgentFactsRead> | null = null;
  let factsWarned = false;

  async function loadFacts(): Promise<AgentFactsRead> {
    if (!options.runtime.listAgentFacts) return { entries: new Map(), fresh: true };
    try {
      const entries = await options.runtime.listAgentFacts({ includeCwd: true, includeSidebar: true });
      const folders = new Map<string, TerminalCurrentFolder>();
      const sidebarBindings = new Map<string, TerminalSidebarBinding>();
      for (const { ref, folder, sidebarBinding } of entries) {
        const key = terminalRefKey(ref);
        if (sidebarBinding) sidebarBindings.set(key, sidebarBinding);
        if (!folder) continue;
        const previous = factsCached?.value.folders?.get(key);
        folders.set(key, previous?.cwd === folder.cwd && previous.incarnation === folder.incarnation
          ? previous
          : { ...folder, updatedAt: new Date(now()).toISOString() });
      }
      factsWarned = false;
      return {
        entries: new Map(entries.map((entry) => [terminalRefKey(entry.ref), entry.facts])),
        fresh: true,
        ...(folders.size ? { folders } : {}),
        ...(sidebarBindings.size ? { sidebarBindings } : {}),
      };
    } catch (error: unknown) {
      // Advisory like statuses: keep the last facts, marked not fresh, so they go stale on screen.
      if (!factsWarned) console.warn("[gateway] terminal agent facts unavailable", error instanceof Error ? error.name : "unknown_error");
      factsWarned = true;
      return { ...factsCached?.value, entries: factsCached?.value.entries ?? new Map(), fresh: false };
    }
  }

  return {
    list,
    readFreshAgentFacts: loadFacts,
    async agentFacts() {
      if (factsCached && now() - factsCached.at < ttlMs) return factsCached.value;
      factsInFlight ??= loadFacts().then((value) => {
        factsCached = { at: now(), value };
        return value;
      }).finally(() => { factsInFlight = null; });
      return factsInFlight;
    },
    async get(ref) {
      return (await list()).get(terminalRefKey(ref));
    },
    sentAt(ref) {
      return sent.get(terminalRefKey(ref));
    },
    noteSent(ref, turn) {
      // The send's time and the turn observed before it are one baseline, set together
      // only after the write succeeded; a failed send leaves the last good one.
      const key = terminalRefKey(ref);
      sent.delete(key);
      sent.set(key, now());
      sentTurns.delete(key);
      // Two successful sends that sampled the same turn cannot be told apart by the turn
      // that follows: untimed completion stays suppressed until a send samples a newer turn.
      const ambiguous = turn !== undefined && sampledTurns.get(key) === turn;
      sampledTurns.delete(key);
      if (turn !== undefined) sampledTurns.set(key, turn);
      if (turn !== undefined && !ambiguous) sentTurns.set(key, turn);
      for (const map of [sent, sentTurns, sampledTurns] as const) {
        while (map.size > MAX_SENT_TABS) {
          const oldest = map.keys().next().value;
          if (oldest === undefined) break;
          map.delete(oldest);
        }
      }
      cached = null;
    },
    async observeSendTurn(ref) {
      // A read already in flight may predate the send; only one started now counts.
      await inFlight?.catch((error: unknown) => {
        console.warn("[gateway] previous terminal status refresh failed", error instanceof Error ? error.name : "unknown_error");
      });
      cached = null;
      return (await list()).get(terminalRefKey(ref))?.turn;
    },
    sentTurn(ref) {
      return sentTurns.get(terminalRefKey(ref));
    },
  };
}

/** How long a timed report from before a send still counts as the previous turn. */
export const SEND_TURN_GRACE_MS = 15_000;

/**
 * Whether a status report predates the latest send, and so belongs to the
 * previous turn. Reports carry milliseconds. A whole-second report from an older
 * reporter in the send's second also counts as the previous turn: the wait may
 * hold for the grace period, but never ends on the previous task's result.
 */
export function reportPredatesSend(entry: Pick<TerminalAgentStatusEntry, "reportedAt">, sentAt: number): boolean {
  // An untimed report cannot show it came after the send, so it counts as the previous turn (D58).
  if (!entry.reportedAt) return true;
  return Date.parse(entry.reportedAt) < sentAt;
}

/**
 * Whether a status read after a send still describes the turn before it, so a
 * wait must not end on it (D58).
 * - Timed report: from before the send, and the send is under the grace period old.
 * - Untimed report: unless herdr-core's turn is verifiably past the turn recorded
 *   at the send. The grace period never applies, since an untimed report can
 *   never show it is newer.
 */
export function reportIsPreviousTurn(
  entry: Pick<TerminalAgentStatusEntry, "reportedAt" | "turn">,
  send: { at: number; turn?: number | undefined },
  nowMs: number,
): boolean {
  if (!entry.reportedAt) {
    return !(entry.turn !== undefined && send.turn !== undefined && entry.turn > send.turn);
  }
  return reportPredatesSend(entry, send.at) && nowMs - send.at < SEND_TURN_GRACE_MS;
}
