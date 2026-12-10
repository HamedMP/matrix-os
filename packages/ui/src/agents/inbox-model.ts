/**
 * Pure inbox state for one computer, plus the multi-computer derivation (INB-5).
 * Reconciliation follows the linearizability rule: an incoming item replaces the
 * local one only when its revision is at least as new.
 */
import { inboxPill, isNeedsYou, PREVENTED_WAIT_SOURCE_REF, type ActivityInboxItem, type AgentNode, type InboxCounts } from "@matrix-os/contracts/agents-orchestration";

/** Most rows a computer keeps in memory (spec: client store ≤ 1,000 rows per computer). */
export const INBOX_CLIENT_MAX_ROWS = 1_000;

export type InboxLoadStatus = "idle" | "loading" | "ready" | "error";
export type InboxConnection = "connecting" | "live" | "reconnecting" | "offline";

export interface ComputerInboxState {
  computerId: string;
  name: string;
  status: InboxLoadStatus;
  /** Allowlisted error code; anything else became "unknown". */
  errorCode: string | null;
  items: Readonly<Record<string, ActivityInboxItem>>;
  counts: InboxCounts | null;
  /** Highest stream seq applied. */
  cursor: number;
  connection: InboxConnection;
  /** When this computer last answered (ms). */
  answeredAt: number | null;
  /** First failed list in this uninterrupted period of unavailability. */
  unavailableSince?: number;
  /** Elapsed time of the last successful Activity list, including its pages. */
  latencyMs?: number;
  /** Spawned agents (A4): the same stream keeps them fresh. */
  nodesStatus: InboxLoadStatus;
  nodes: Readonly<Record<string, AgentNode>>;
}

export function emptyComputerInbox(computerId: string, name: string): ComputerInboxState {
  return { computerId, name, status: "idle", errorCode: null, items: {}, counts: null, cursor: 0, connection: "connecting", answeredAt: null, nodesStatus: "idle", nodes: {} };
}

const VISIBLE_STATES = new Set(["open"]);

function isVisible(item: ActivityInboxItem, now: number): boolean {
  if (VISIBLE_STATES.has(item.state)) return true;
  return item.state === "snoozed" && item.snoozedUntil !== null && Date.parse(item.snoozedUntil) <= now;
}

function capped(items: Record<string, ActivityInboxItem>): Record<string, ActivityInboxItem> {
  const values = Object.values(items);
  if (values.length <= INBOX_CLIENT_MAX_ROWS) return items;
  // Keep needs-you rows first, then the newest.
  const kept = values.sort(compareInboxItems).slice(0, INBOX_CLIENT_MAX_ROWS);
  return Object.fromEntries(kept.map((item) => [item.id, item]));
}

/** Applies a page from `inbox.list`: replaces what we hold for those ids. */
export function applyInboxPage(state: ComputerInboxState, items: readonly ActivityInboxItem[], counts: InboxCounts, now: number, replace: boolean): ComputerInboxState {
  const next: Record<string, ActivityInboxItem> = replace ? {} : { ...state.items };
  for (const item of items) {
    const current = next[item.id];
    if (!current || current.revision <= item.revision) next[item.id] = item;
  }
  return {
    ...state, status: "ready", errorCode: null, unavailableSince: undefined, items: capped(next), counts,
    // A replacing page is the authoritative snapshot (after resync the log may have been reset to
    // a lower seq); a merged page only moves the cursor forward.
    cursor: replace ? counts.seq : Math.max(state.cursor, counts.seq), answeredAt: now,
  };
}

/** Applies one item from the stream or an action response. Older revisions never overwrite newer ones. */
export function applyInboxItem(state: ComputerInboxState, item: ActivityInboxItem, seq: number | null, now: number): ComputerInboxState {
  const current = state.items[item.id];
  const cursor = seq === null ? state.cursor : Math.max(state.cursor, seq);
  if (current && current.revision > item.revision) return { ...state, cursor };
  const stamped = seq === null ? item : { ...item, seq };
  const items = { ...state.items };
  if (isVisible(stamped, now)) items[item.id] = stamped;
  else delete items[item.id];
  return { ...state, items: capped(items), cursor, counts: recount(state.counts, Object.keys(state.items).length, items, cursor) };
}

export function applyReadMarks(state: ComputerInboxState, itemIds: readonly string[], readAt: string, device: string, seq: number): ComputerInboxState {
  const items = { ...state.items };
  for (const id of itemIds) {
    const item = items[id];
    if (item) items[id] = { ...item, readAt, readDevice: device, nextRepingAt: undefined };
  }
  return { ...state, items, cursor: Math.max(state.cursor, seq) };
}

function recount(previous: InboxCounts | null, previousVisible: number, items: Record<string, ActivityInboxItem>, seq: number): InboxCounts | null {
  if (!previous) return previous;
  // Counts from the server cover rows we may not hold (paging): move the open total by the change in
  // the rows we hold (an item resolved lowers it), never below what we can see.
  const visible = Object.values(items);
  const needsYou = visible.filter((item) => countsAsNeedsYou(item.kind)).length;
  const open = Math.max(visible.length, previous.open + (visible.length - previousVisible));
  return { ...previous, needsYou: Math.max(needsYou, 0), open, seq };
}

/** Figma 85.11 blocked kinds, named as WS-4's mission reader emits them. */
export const AUTH_KIND = "agents.auth";
export const OUT_OF_USAGE_KIND = "agents.out_of_usage";
export const MAYBE_INPUT_KIND = "agents.maybe_input";

/** Needs the person and counts toward badges and toasts. A guessed "maybe waiting" never does (MC-7.2: silent). */
export function countsAsNeedsYou(kind: string): boolean {
  return kind !== MAYBE_INPUT_KIND && isNeedsYou(kind);
}

/** Needs-you first (INB-11), then newest. */
export function compareInboxItems(a: ActivityInboxItem, b: ActivityInboxItem): number {
  const rank = (item: ActivityInboxItem) => (countsAsNeedsYou(item.kind) ? 0 : inboxPill(item.kind) === "failed" ? 1 : 2);
  return rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || (a.id < b.id ? 1 : -1);
}

export interface InboxRowModel {
  item: ActivityInboxItem;
  computerId: string;
  computerName: string;
  /** The last confirmed read while showing saved rows from an unavailable computer. */
  lastSeenAt?: number;
}

/** An item's UUID is local to the computer that produced it. */
export function inboxRowKey(row: { computerId: string; item: Pick<ActivityInboxItem, "id"> }): string {
  return `${row.computerId}:${row.item.id}`;
}

export function inboxComputerUnavailable(computer: ComputerInboxState): boolean {
  return computer.status === "error" || computer.connection === "offline";
}

export function isWatchdogAlert(item: ActivityInboxItem): boolean {
  return item.source === "watchdog" && (item.kind === "stalled" || item.kind === "deadlock");
}

export function isPreventedWait(item: ActivityInboxItem): boolean {
  return item.source === "watchdog" && item.kind === "info" && item.sourceRef === PREVENTED_WAIT_SOURCE_REF;
}

export function inboxRows(computers: readonly ComputerInboxState[]): InboxRowModel[] {
  return computers.flatMap((computer) => Object.values(computer.items).map(item => ({
    item, computerId: computer.computerId, computerName: computer.name,
    lastSeenAt: inboxComputerUnavailable(computer) ? computer.answeredAt ?? undefined : undefined,
  })))
    .sort((a, b) => compareInboxItems(a.item, b.item));
}

export type InboxSummary =
  | { kind: "loading" }
  | { kind: "caught_up"; scope: "single" | "all" }
  | { kind: "partial"; answered: number; total: number; unreachable: string[] }
  | { kind: "error"; code: string }
  | { kind: "items"; needsYou: number; total: number; unreachable: string[] };

/** How long a computer that missed its fan-out answer keeps cached rows before it counts as unreachable. */
export const INBOX_UNREACHABLE_GRACE_MS = 5_000;

/**
 * INB-5: "You're all caught up" only when every reachable computer answered with
 * zero items. A computer that has not answered is unreachable, never empty.
 */
export function summarizeInbox(computers: readonly ComputerInboxState[]): InboxSummary {
  if (computers.length === 0) return { kind: "loading" };
  const rows = inboxRows(computers);
  const answered = computers.filter((computer) => computer.status === "ready" && computer.connection !== "offline");
  const unreachable = computers.filter(computer => computer.status !== "ready" || computer.connection === "offline").map(computer => computer.name);
  if (rows.length > 0) {
    return { kind: "items", needsYou: rows.filter((row) => countsAsNeedsYou(row.item.kind)).length, total: rows.length, unreachable };
  }
  if (computers.every(computer => computer.status === "loading" || computer.status === "idle")) return { kind: "loading" };
  if (computers.length === 1 && computers[0]?.status === "error") return { kind: "error", code: computers[0].errorCode ?? "unknown" };
  // An answer from a computer that has since gone offline is stale: it is unreachable, not empty.
  if (unreachable.length > 0) {
    // A computer still loading has not answered: it never counts as empty.
    const empty = answered.filter(computer => computer.counts?.open === 0);
    return { kind: "partial", answered: empty.length, total: computers.length, unreachable };
  }
  // The server says items are open that we have not loaded: never "caught up".
  if (answered.some((computer) => (computer.counts?.open ?? 0) > 0)) return { kind: "loading" };
  return { kind: "caught_up", scope: computers.length === 1 ? "single" : "all" };
}

const ERROR_COPY: Record<string, string> = {
  feature_disabled: "Activity is turned off on this computer.",
  unavailable: "Activity unavailable",
  network: "Can't reach this computer",
  timeout: "The computer didn’t answer in time. Select Retry to check again.",
  not_found: "Activity unavailable",
};

/** Client stores show only allowlisted codes mapped to copy; anything else is generic. */
export function inboxErrorCopy(code: string | null): string {
  return (code && ERROR_COPY[code]) || "Something went wrong";
}

const MINUTE = 60_000;
export function formatAge(iso: string, now: number): string {
  const elapsed = Math.max(0, now - Date.parse(iso));
  if (elapsed < MINUTE) return "now";
  if (elapsed < 60 * MINUTE) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < 24 * 60 * MINUTE) return `${Math.floor(elapsed / (60 * MINUTE))}h`;
  return `${Math.floor(elapsed / (24 * 60 * MINUTE))}d`;
}

/** The one "just now" rule: formatAge's "now" reads "just now", anything else "<age> ago" (never "now ago"). */
export function formatActivityTime(timestamp: Date): string {
  return timestamp.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function agoText(age: string): string {
  return age === "now" ? "just now" : `${age} ago`;
}

export function inboxLastSeen(timestamp: number, now: number): string {
  return `Last seen ${agoText(formatAge(new Date(timestamp).toISOString(), now))}`;
}

/** Applies a node from the list or the stream; an older revision never overwrites a newer one. */
export function applyNode(state: ComputerInboxState, node: AgentNode, seq: number | null): ComputerInboxState {
  const cursor = seq === null ? state.cursor : Math.max(state.cursor, seq);
  const current = state.nodes[node.id];
  if (current && current.revision > node.revision) return { ...state, cursor };
  const nodes = { ...state.nodes };
  if (node.state === "removed" || node.archived) delete nodes[node.id];
  else nodes[node.id] = node;
  return { ...state, nodes, cursor };
}

export function applyNodeList(state: ComputerInboxState, nodes: readonly AgentNode[]): ComputerInboxState {
  return { ...state, nodesStatus: "ready", nodes: Object.fromEntries(nodes.slice(0, INBOX_CLIENT_MAX_ROWS).map((node) => [node.id, node])) };
}

export function runningInventory(computers: readonly ComputerInboxState[]) {
  const unavailable = computers.filter((computer) => computer.nodesStatus === "error" || computer.connection === "offline" || computer.connection === "reconnecting");
  const complete = computers.length > 0 && unavailable.length === 0 && computers.every((computer) => computer.nodesStatus === "ready");
  const shown = computers.reduce((total, computer) => total + Object.keys(computer.nodes).length, 0);
  return { count: complete ? shown : null, shown, unavailable };
}
