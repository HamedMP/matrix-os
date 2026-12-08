import { z } from "zod/v4";

/**
 * Studio v2 mobile contracts (spec 2794 §5). Push actions use single-use
 * action tokens plus a device proof, so a leaked push payload alone cannot
 * decide anything.
 */

const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export const MobileCapabilitySchema = z.enum(["actions_v1", "live_activity_v1", "widget_v1", "nse_badge_v1"]);
export type MobileCapability = z.infer<typeof MobileCapabilitySchema>;

/** `PUT /api/mobile/devices/capabilities`. The secret is sent once, at registration, over TLS. */
export const MobileCapabilitiesRequestSchema = z.object({
  pushTokenHash: z.string().regex(SHA256_HEX),
  capabilities: z.array(MobileCapabilitySchema).max(8),
  appBuild: z.string().min(1).max(32).regex(/^[A-Za-z0-9._+-]+$/),
  deviceSecret: z.string().regex(BASE64URL_32_BYTES),
}).strict();
export type MobileCapabilitiesRequest = z.infer<typeof MobileCapabilitiesRequestSchema>;

export const MobileActionDecisionSchema = z.enum(["approve", "deny"]);
export type MobileActionDecision = z.infer<typeof MobileActionDecisionSchema>;

/**
 * `POST /api/mobile/actions`. `proof = HMAC-SHA256(deviceSecret, tokenHash‖decision‖clientRequestId‖issuedAt)`,
 * base64url without padding, where `tokenHash` is the hex SHA-256 of the raw token.
 */
export const MobileActionRequestSchema = z.object({
  token: z.string().regex(BASE64URL_32_BYTES),
  decision: MobileActionDecisionSchema,
  clientRequestId: z.string().uuid(),
  issuedAt: z.number().int().min(0),
  proof: z.string().regex(BASE64URL_32_BYTES),
}).strict();
export type MobileActionRequest = z.infer<typeof MobileActionRequestSchema>;

export const MobileActionResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("applied") }).strict(),
  /** `decision` is what won, when the gateway knows it (it is never guessed). */
  z.object({ result: z.literal("already_decided"), decision: MobileActionDecisionSchema.optional() }).strict(),
  z.object({ result: z.literal("expired") }).strict(),
  /** The approval was reopened after this push (answered, then undone): look again before answering. */
  z.object({ result: z.literal("changed") }).strict(),
]);
export type MobileActionResult = z.infer<typeof MobileActionResultSchema>;

/** Generic error codes the mobile routes return; the app maps them through an allowlist. */
export const MobileErrorCodeSchema = z.enum([
  "action_expired", "already_decided", "feature_disabled", "rate_limited", "invalid_request", "unavailable", "unauthorized",
]);
export type MobileErrorCode = z.infer<typeof MobileErrorCodeSchema>;

/** The `mobileAction` block a push carries for a device with `actions_v1` (category `matrix.approval`). */
export const PushApprovalPayloadSchema = z.object({
  v: z.literal(1),
  approvalId: z.string().min(1).max(128),
  revision: z.number().int().min(0),
  actionToken: z.string().regex(BASE64URL_32_BYTES),
  diffLines: z.number().int().min(0).max(1_000_000),
}).strict();
export type PushApprovalPayload = z.infer<typeof PushApprovalPayloadSchema>;

export const MOBILE_APPROVAL_CATEGORY = "matrix.approval";
/** An approval whose diff is longer than this offers only Open in Matrix. */
export const MOBILE_ACTION_MAX_DIFF_LINES = 200;
/** Action token lifetime cap; the approval's own expiry and hold end can shorten it. */
export const MOBILE_ACTION_TOKEN_TTL_MS = 30 * 60 * 1000;
/** `issuedAt` must be within this window of the gateway clock. */
export const MOBILE_ACTION_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** The message the device proof signs. */
export function mobileActionProofMessage(tokenHash: string, decision: MobileActionDecision, clientRequestId: string, issuedAt: number): string {
  return `${tokenHash}‖${decision}‖${clientRequestId}‖${issuedAt}`;
}

// ---------------------------------------------------------------------------
// Studio v2 mobile presentation model, shared by Native Mobile (apps/mobile)
// and Web Mobile (shell/src/components/mobile) so neither keeps a copy
// (spec 2794 MB-F5). DOM-free and React-free.
// swarm-stub: the Studio parts move to WS-3 @matrix-os/ui/studio/model and the
// inbox/approval shapes to WS-4 contracts when those land.
// ---------------------------------------------------------------------------

// Connection grace (MB-S4, quality bar §8 coyote time)
/** Nothing changes for this long after a missed heartbeat (spec 2794 MB-S4, quality bar §8 coyote time). */
export const RECONNECTING_AFTER_MS = 800;
/** Offline shows only after this long. */
export const OFFLINE_AFTER_MS = 5_000;
/** No Reconnecting state for this long after the app returns to the foreground. */
export const FOREGROUND_GRACE_MS = 800;

export type ConnectionView = "connected" | "reconnecting" | "offline" | "asleep";

export interface ConnectionFacts {
  /** When the current failure streak started; null while the computer answers. */
  failingSince: number | null;
  /** A sleeping free computer is never "offline". */
  asleep?: boolean;
  /** When the app last came to the foreground. */
  foregroundedAt?: number | null;
}

/**
 * When a computer's summary started failing: one interval after its last
 * success, or, if it never answered, at its first failed refresh (each failed
 * cycle is one interval). Inventory refreshes never restart it.
 */
export function summaryFailingSince(
  query: { isError: boolean; dataUpdatedAt: number; errorUpdatedAt: number; errorUpdateCount: number },
  intervalMs: number,
): number | null {
  if (!query.isError) return null;
  if (query.dataUpdatedAt > 0) return query.dataUpdatedAt + intervalMs;
  return query.errorUpdatedAt - Math.max(0, query.errorUpdateCount - 1) * intervalMs;
}

export function connectionView(facts: ConnectionFacts, now: number): ConnectionView {
  if (facts.asleep) return "asleep";
  if (facts.failingSince === null) return "connected";
  const since = Math.max(facts.failingSince, facts.foregroundedAt ?? Number.NEGATIVE_INFINITY);
  const elapsed = now - since;
  if (facts.foregroundedAt != null && now - facts.foregroundedAt < FOREGROUND_GRACE_MS) return "connected";
  if (elapsed < RECONNECTING_AFTER_MS) return "connected";
  if (now - facts.failingSince < OFFLINE_AFTER_MS) return "reconnecting";
  return "offline";
}

/** The next time `connectionView` can change, so a hook wakes once instead of polling. */
export function nextConnectionChange(facts: ConnectionFacts, now: number): number | null {
  if (facts.asleep || facts.failingSince === null) return null;
  const candidates = [
    facts.failingSince + RECONNECTING_AFTER_MS,
    facts.failingSince + OFFLINE_AFTER_MS,
    facts.foregroundedAt != null ? facts.foregroundedAt + FOREGROUND_GRACE_MS : Number.NaN,
  ].filter((at) => Number.isFinite(at) && at > now);
  return candidates.length > 0 ? Math.min(...candidates) : null;
}

// Studio computers and sessions
// DOM-free Studio derivations for the phone. When WS-3 lands its model subpath,
// these move there (spec 2794 MB-F5) and this file re-exports them.


/** How long a summary stays fresh before its dot reads "as of …" (spec 2794 §4 Liveness). */
export const STALE_AFTER_MS = 60_000;
/** At most this many summary requests in flight (spec 2794 MB-S1). */
export const SUMMARY_MAX_IN_FLIGHT = 6;

/** A counting semaphore: at most `limit` tasks run at once (Native and Web Mobile share it). */
export function createRequestLimiter(limit: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    // A freed slot passes straight to the oldest waiter (active is not decremented), so a caller
    // arriving between the release and the waiter's resume cannot take the same slot.
    if (active >= limit) await new Promise<void>((resolve) => queue.push(resolve));
    else active += 1;
    try {
      return await task();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

export type ComputerStatus = "online" | "working" | "reconnecting" | "offline" | "sleeping";
export type SessionStatus = "working" | "needs_you" | "done" | "failed" | "idle" | "offline";
export type SessionKind = "terminal" | "chat" | "agent";

export interface StudioComputer {
  /** `handle:slot`; unique across the owner's computers. */
  id: string;
  handle: string;
  slot: string;
  label: string;
  kind: "customer" | "preview" | "owned" | "self_hosted";
  availability: "available" | "starting" | "unavailable";
  /** Absolute gateway URL for this computer. */
  baseUrl: string;
}

export interface StudioSession {
  /** Unique within the computer (terminal ref `workspaceId:tabId`, chat id, …). */
  id: string;
  computerId: string;
  kind: SessionKind;
  name: string;
  agent?: string;
  project?: string;
  status: SessionStatus;
  /** Terminal tab revision, for revision-checked renames. */
  revision?: number;
  lastActivityAt?: number;
}

export interface ComputerSummary {
  computerId: string;
  running: number;
  needsYou: number;
  sessions: StudioSession[];
  /** When this summary was read (epoch ms). */
  asOf: number;
}

export type SummaryState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ok"; summary: ComputerSummary };

export function computerIdOf(handle: string, slot: string): string {
  return `${handle}:${slot}`;
}

export function formatBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(Math.floor(count));
}

export function computerCardStatus(
  computer: Pick<StudioComputer, "availability">,
  state: SummaryState,
  view: "connected" | "reconnecting" | "offline" | "asleep" = "connected",
): ComputerStatus {
  if (view === "asleep") return "sleeping";
  if (computer.availability === "unavailable" || view === "offline") return "offline";
  if (computer.availability === "starting" || view === "reconnecting") return "reconnecting";
  if (state.kind === "error") return "reconnecting";
  if (state.kind === "ok" && state.summary.running > 0) return "working";
  return "online";
}

export function computerCardCaption(status: ComputerStatus, state: SummaryState): string {
  if (status === "offline") return "Offline";
  if (status === "sleeping") return "Asleep";
  if (state.kind === "error") return "Can't reach";
  if (status === "reconnecting") return "Reconnecting";
  if (state.kind === "loading") return "Checking…";
  return state.summary.running > 0 ? `${state.summary.running} running` : "Nothing running";
}

export interface StudioTotals {
  running: number;
  needsYou: number;
  /** Computers whose summary answered. */
  known: number;
  /** Computers still loading or failing. */
  unknown: number;
}

export function studioTotals(states: readonly SummaryState[]): StudioTotals {
  const totals: StudioTotals = { running: 0, needsYou: 0, known: 0, unknown: 0 };
  for (const state of states) {
    if (state.kind !== "ok") {
      totals.unknown += 1;
      continue;
    }
    totals.known += 1;
    totals.running += state.summary.running;
    totals.needsYou += state.summary.needsYou;
  }
  return totals;
}

/** The Studio header line. Never claims "Nothing running" over computers that did not answer. */
export function studioSubtitle(totals: StudioTotals): string {
  if (totals.known === 0 && totals.unknown === 0) return "No computers yet";
  if (totals.known === 0) return "Checking computers…";
  const parts: string[] = [];
  if (totals.running > 0) parts.push(`${totals.running} running`);
  if (totals.needsYou > 0) parts.push(`${totals.needsYou} ${totals.needsYou === 1 ? "needs" : "need"} you`);
  if (parts.length === 0) parts.push("Nothing running");
  if (totals.unknown > 0) parts.push(`${totals.unknown} ${totals.unknown === 1 ? "computer" : "computers"} not answering`);
  return parts.join(" · ");
}

/** `null` while fresh; otherwise "as of 2m". */
export function summaryAgeLabel(asOf: number, now: number): string | null {
  const age = now - asOf;
  if (age < STALE_AFTER_MS) return null;
  const minutes = Math.floor(age / 60_000);
  if (minutes < 60) return `as of ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `as of ${hours}h`;
  return `as of ${Math.floor(hours / 24)}d`;
}

export function sessionStatusFromTerminal(terminal: {
  status: "active" | "exited" | "degraded";
  visualStatus: "running" | "waiting" | "idle";
}): SessionStatus {
  if (terminal.status === "exited") return "done";
  if (terminal.status === "degraded") return "failed";
  if (terminal.visualStatus === "running") return "working";
  if (terminal.visualStatus === "waiting") return "needs_you";
  return "idle";
}

/** Runs `fn` over `items` with at most `limit` calls in flight; results keep input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = { status: "fulfilled", value: await fn(items[index] as T, index) };
      } catch (reason: unknown) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker);
  await Promise.all(workers);
  return results;
}

export type SessionFilter = "all" | "needs_you" | "working" | "done";
export const SESSION_PAGE_SIZE = 50;

export interface SessionPrefs {
  /** `computerId/sessionId` keys. */
  pinned: ReadonlySet<string>;
  archived: ReadonlySet<string>;
}

export function sessionKey(session: Pick<StudioSession, "computerId" | "id">): string {
  return `${session.computerId}/${session.id}`;
}

const STATUS_ORDER: Record<SessionStatus, number> = {
  needs_you: 0, working: 1, failed: 2, idle: 3, offline: 4, done: 5,
};

function matches(filter: SessionFilter, status: SessionStatus): boolean {
  if (filter === "all") return true;
  if (filter === "done") return status === "done" || status === "failed";
  return status === filter;
}

export interface FilterCounts {
  needs_you: number;
  working: number;
  done: number;
}

export function filterCounts(sessions: readonly StudioSession[]): FilterCounts {
  const counts: FilterCounts = { needs_you: 0, working: 0, done: 0 };
  for (const session of sessions) {
    if (session.status === "needs_you") counts.needs_you += 1;
    else if (session.status === "working") counts.working += 1;
    else if (session.status === "done" || session.status === "failed") counts.done += 1;
  }
  return counts;
}

export function filterLabel(filter: SessionFilter, counts: FilterCounts): string {
  if (filter === "all") return "All";
  if (filter === "needs_you") return counts.needs_you > 0 ? `Needs you · ${counts.needs_you}` : "Needs you";
  if (filter === "working") return counts.working > 0 ? `Working · ${counts.working}` : "Working";
  return "Done";
}

export interface SessionSection {
  key: string;
  title: string;
  computerId: string;
  /** "loading" and "error" sections render their own state instead of rows. */
  state: "ok" | "loading" | "error" | "reconnecting" | "offline";
  data: StudioSession[];
  /** Rows beyond the first page, loaded on demand (paged 50). */
  hiddenCount: number;
}

function sortRows(rows: StudioSession[], prefs: SessionPrefs): StudioSession[] {
  return [...rows].sort((a, b) => {
    const pinA = prefs.pinned.has(sessionKey(a)) ? 0 : 1;
    const pinB = prefs.pinned.has(sessionKey(b)) ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;
    const order = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (order !== 0) return order;
    return a.name.localeCompare(b.name);
  });
}

function page(rows: StudioSession[], pages: number): { data: StudioSession[]; hiddenCount: number } {
  const limit = SESSION_PAGE_SIZE * Math.max(1, pages);
  return { data: rows.slice(0, limit), hiddenCount: Math.max(0, rows.length - limit) };
}

export interface GroupInput {
  computers: readonly StudioComputer[];
  states: Readonly<Record<string, SummaryState>>;
  selection: string;
  filter: SessionFilter;
  prefs: SessionPrefs;
  /** Pages shown per section key; 1 by default. */
  pages?: Readonly<Record<string, number>>;
  /** Grace-windowed connection per computer; missing means connected. */
  connection?: Readonly<Record<string, ConnectionView>>;
}

/**
 * Studio rows (MB-S2): grouped per computer for All, and per project then
 * chats for one computer. Archived rows are left out; pinned rows lead.
 */
export function groupSessions(input: GroupInput): SessionSection[] {
  const { computers, states, selection, filter, prefs } = input;
  const pages = input.pages ?? {};
  const visible = selection === "all" ? computers : computers.filter((computer) => computer.id === selection);
  const sections: SessionSection[] = [];
  for (const computer of visible) {
    // Without connection facts there is no grace window to apply.
    const view = input.connection ? input.connection[computer.id] ?? "connected" : null;
    const raw = states[computer.id];
    // Inside the 800 ms grace a failed refresh is not shown yet.
    const state: SummaryState | undefined = raw?.kind === "error" && view === "connected" ? { kind: "loading" } : raw;
    if (computer.availability === "unavailable" && state?.kind !== "ok") {
      sections.push({ key: computer.id, title: computer.label, computerId: computer.id, state: "offline", data: [], hiddenCount: 0 });
      continue;
    }
    if (!state || state.kind !== "ok") {
      // Past the grace window, a computer with no rows shows the same state as its card.
      const failed: SessionSection["state"] = view === "offline" ? "offline" : view === "reconnecting" ? "reconnecting" : "error";
      sections.push({ key: computer.id, title: computer.label, computerId: computer.id, state: state?.kind === "error" ? failed : "loading", data: [], hiddenCount: 0 });
      continue;
    }
    const rows = state.summary.sessions.filter((session) => !prefs.archived.has(sessionKey(session)) && matches(filter, session.status));
    const offline = computer.availability === "unavailable" || view === "offline";
    const sectionState: SessionSection["state"] = offline ? "offline" : view === "reconnecting" ? "reconnecting" : "ok";
    if (selection === "all") {
      const paged = page(sortRows(rows, prefs), pages[computer.id] ?? 1);
      sections.push({ key: computer.id, title: `${computer.label} · ${rows.length}`, computerId: computer.id, state: sectionState, ...paged });
      continue;
    }
    const byProject = new Map<string, StudioSession[]>();
    const chats: StudioSession[] = [];
    for (const row of rows) {
      if (row.kind === "chat" || !row.project) {
        chats.push(row);
        continue;
      }
      const list = byProject.get(row.project) ?? [];
      list.push(row);
      byProject.set(row.project, list);
    }
    for (const [project, list] of [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const key = `${computer.id}#${project}`;
      sections.push({ key, title: `${project} · ${list.length}`, computerId: computer.id, state: sectionState, ...page(sortRows(list, prefs), pages[key] ?? 1) });
    }
    if (chats.length > 0 || byProject.size === 0) {
      const key = `${computer.id}#other`;
      const title = byProject.size === 0 ? `${computer.label} · ${chats.length}` : `Other · ${chats.length}`;
      sections.push({ key, title, computerId: computer.id, state: sectionState, ...page(sortRows(chats, prefs), pages[key] ?? 1) });
    }
  }
  return sections;
}

export function allSessions(states: Readonly<Record<string, SummaryState>>): StudioSession[] {
  return Object.values(states).flatMap((state) => (state.kind === "ok" ? state.summary.sessions : []));
}

// Inbox and approvals (WS-4 shapes)
// (@matrix-os/contracts/agents-orchestration/{inbox,approvals}.ts, spec 2782
// INB-1..6, APR-2..4). Shapes follow the spec; the integrator swaps this file
// for the WS-4 contract when it lands.

export const APPROVAL_OPTIONS = ["allow_once", "allow_session", "deny"] as const;
export type ApprovalOption = (typeof APPROVAL_OPTIONS)[number];

export const InboxApprovalSchema = z.object({
  approvalId: z.string().min(1).max(128),
  revision: z.number().int().min(0),
  actionDigest: z.string().regex(/^[0-9a-f]{64}$/),
  sessionGeneration: z.string().min(1).max(64),
  actionSummary: z.string().max(500),
  options: z.array(z.enum(APPROVAL_OPTIONS)).min(1).max(3),
  expiresAt: z.number().int(),
  /** Lines in the diff, when the approval carries one (> 200 opens the app only). */
  diffLines: z.number().int().min(0).optional(),
});
export type InboxApproval = z.infer<typeof InboxApprovalSchema>;

export const InboxItemKindSchema = z.string().min(1).max(64);
export const InboxItemSchema = z.object({
  id: z.string().min(1).max(128),
  source: z.string().min(1).max(32),
  kind: InboxItemKindSchema,
  state: z.enum(["needs_you", "failed", "stalled", "done"]),
  title: z.string().min(1).max(200),
  preview: z.string().max(180).optional(),
  actor: z.object({ name: z.string().min(1).max(80), harness: z.string().max(40).optional() }),
  sessionRef: z.string().max(260).optional(),
  createdAt: z.number().int(),
  revision: z.number().int().min(0),
  approval: InboxApprovalSchema.optional(),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const InboxListResponseSchema = z.object({
  items: z.array(InboxItemSchema).max(100),
  nextCursor: z.string().max(256).nullable(),
});
export type InboxListResponse = z.infer<typeof InboxListResponseSchema>;

/** REST body of `POST /api/agents/approvals/:id/decision`, as WS-4 DecideApprovalRequestSchema (APR-2, APR-8). */
export const ApprovalDecisionRequestSchema = z.object({
  decision: z.enum(APPROVAL_OPTIONS),
  actionDigest: z.string().regex(/^[0-9a-f]{64}$/),
  sessionGeneration: z.string().min(1).max(64),
  /** The base revision this surface saw. */
  revision: z.number().int().min(1),
  clientRequestId: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
  /** Shown to other surfaces: "Already answered on iPhone". */
  device: z.string().min(1).max(64),
}).strict();
export type ApprovalDecisionRequest = z.infer<typeof ApprovalDecisionRequestSchema>;

/** `{ outcome, revision, decidedAt, replayed }` (APR-8); a 409 `stale_approval` carries the real outcome. */
export const ApprovalDecisionResultSchema = z.object({
  /** "changed": the approval moved to a new revision and is still pending; it needs a fresh look and a new tap. */
  outcome: z.enum(["applied", "stale", "expired", "resolved_elsewhere", "changed"]),
  revision: z.number().int().min(0).optional(),
  decidedAt: z.number().int().optional(),
  /** A retry with the same clientRequestId got the stored result; nothing applied again. */
  replayed: z.boolean().optional(),
  /** Names the applied decision for Undo (`agents.approvals.revoke`, D16). */
  decisionId: z.string().min(1).max(128).optional(),
  /** The decision that won, when another surface answered first. */
  decision: z.enum(APPROVAL_OPTIONS).optional(),
  decidedVia: z.string().max(40).optional(),
});
export type ApprovalDecisionResult = z.infer<typeof ApprovalDecisionResultSchema>;

export const ApprovalRevokeRequestSchema = z.object({
  decisionId: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
  revision: z.number().int().min(1),
  device: z.string().min(1).max(64),
}).strict();
export type ApprovalRevokeRequest = z.infer<typeof ApprovalRevokeRequestSchema>;
/** `conflict`: the agent already acted on it, so it cannot be undone ("Already applied"). */
export const ApprovalRevokeResultSchema = z.object({ outcome: z.enum(["revoked", "conflict"]) });
export type ApprovalRevokeResult = z.infer<typeof ApprovalRevokeResultSchema>;

/** Items kept in memory per computer (spec 2794 §9). */
export const MAX_INBOX_ITEMS_PER_COMPUTER = 2_000;
/** A computer counts as answered only when its list is this fresh (MB-I2). */
export const INBOX_FRESH_MS = 60_000;

export type ComputerInboxState =
  | { kind: "loading" }
  | { kind: "error" }
  /** The computer runs a Matrix without the agents inbox (older bundle). */
  | { kind: "unsupported" }
  /** `complete: false`: the list was cut at the memory cap and more items exist. */
  | { kind: "ok"; items: InboxItem[]; asOf: number; complete?: boolean };

export interface MergedInboxItem extends InboxItem {
  computerId: string;
  computerLabel: string;
}

export interface MergedInbox {
  needsYou: MergedInboxItem[];
  earlier: MergedInboxItem[];
  /** Computers that answered within 60 s. */
  answered: number;
  /** Computers that did not (loading, failing, stale). */
  unreachable: string[];
  unsupported: string[];
  /** Computers whose list was cut at the memory cap: later items may need you. */
  partial: string[];
  /** The account has more computers than its list returned: those were not checked. */
  listIncomplete?: boolean;
}

/** Needs-you first, oldest first, across every computer (MB-I1); the rest newest first under "Earlier". */
export function mergeInbox(
  computers: readonly { id: string; label: string }[],
  states: Readonly<Record<string, ComputerInboxState>>,
  now: number,
  options: { listIncomplete?: boolean } = {},
): MergedInbox {
  const needsYou: MergedInboxItem[] = [];
  const earlier: MergedInboxItem[] = [];
  const unreachable: string[] = [];
  const unsupported: string[] = [];
  const partial: string[] = [];
  let answered = 0;
  for (const computer of computers) {
    const state = states[computer.id];
    if (state?.kind === "unsupported") {
      unsupported.push(computer.label);
      continue;
    }
    if (state?.kind !== "ok") {
      unreachable.push(computer.label);
      continue;
    }
    if (now - state.asOf > INBOX_FRESH_MS) unreachable.push(computer.label);
    else answered += 1;
    if (state.complete === false) partial.push(computer.label);
    for (const item of state.items.slice(0, MAX_INBOX_ITEMS_PER_COMPUTER)) {
      const merged = { ...item, computerId: computer.id, computerLabel: computer.label };
      if (item.state === "needs_you" || item.state === "stalled" || item.state === "failed") needsYou.push(merged);
      else earlier.push(merged);
    }
  }
  needsYou.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  earlier.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  return { needsYou, earlier, answered, unreachable, unsupported, partial, ...(options.listIncomplete ? { listIncomplete: true } : {}) };
}

/**
 * The empty state says only what is true now (MB-I2): "All caught up" needs
 * every computer to have answered within 60 s; otherwise it names who did not.
 */
export function inboxEmptyMessage(merged: MergedInbox): { title: string; detail: string; caughtUp: boolean } | null {
  if (merged.needsYou.length > 0) return null;
  const silent = [...merged.unreachable, ...merged.unsupported];
  if (merged.answered === 0 && silent.length === 0) {
    return { title: "No computers yet", detail: "Add a computer to see what your agents need.", caughtUp: false };
  }
  if (silent.length > 0) {
    const names = silent.slice(0, 2).join(", ") + (silent.length > 2 ? ` and ${silent.length - 2} more` : "");
    return {
      title: `${silent.length} ${silent.length === 1 ? "computer" : "computers"} unreachable: can't confirm`,
      detail: `Nothing needs you on ${merged.answered} of ${merged.answered + silent.length}. Not heard from: ${names}.`,
      caughtUp: false,
    };
  }
  if (merged.listIncomplete) {
    return {
      title: "Can't confirm every computer",
      detail: `Nothing needs you on the ${merged.answered === 1 ? "computer" : `${merged.answered} computers`} checked. Your other computers were not listed.`,
      caughtUp: false,
    };
  }
  if (merged.partial.length > 0) {
    return {
      title: `Can't confirm everything on ${merged.partial.slice(0, 2).join(", ")}${merged.partial.length > 2 ? ` and ${merged.partial.length - 2} more` : ""}`,
      detail: `Showing the newest ${MAX_INBOX_ITEMS_PER_COMPUTER.toLocaleString("en-US")} items. Open the computer to see the rest.`,
      caughtUp: false,
    };
  }
  return { title: "All caught up", detail: `Nothing needs you on ${merged.answered === 1 ? "your computer" : `all ${merged.answered} computers`}.`, caughtUp: true };
}

/** The row's one primary action (M/Inbox row `3212:226785`). */
export function primaryAction(item: InboxItem): "Review" | "Allow" | "Answer" | "Pick" | "Retry" | "Stop" | "Open" {
  const kind = item.kind.split(".").pop() ?? item.kind;
  if (kind === "wait_cycle") return "Stop";
  if (kind === "approval") return "Review";
  if (kind === "permission") return "Allow";
  if (kind === "question") return "Answer";
  if (kind === "race") return "Pick";
  if (item.state === "failed" || kind === "failed") return "Retry";
  return "Open";
}

export function needsYouCount(merged: MergedInbox): number {
  return merged.needsYou.filter((item) => item.state === "needs_you").length;
}

/** Whether Approve/Deny can still apply: before expiry and with a structured approval (APR-4). */
export function canDecide(item: InboxItem, now: number): boolean {
  return Boolean(item.approval) && (item.approval?.expiresAt ?? 0) > now;
}

export function ageLabel(createdAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - createdAt) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/** The settle before a decided row collapses (quality bar §8 hitstop, 60-80 ms). */
export const HITSTOP_MS = 70;

export type DecisionView =
  | { phase: "sending"; option: ApprovalOption }
  | { phase: "applied"; option: ApprovalOption; decisionId: string | null; revision: number | null; undo: "available" | "undoing" | "gone" }
  /** Another surface answered first (M4.9): calm notice with the real outcome. */
  | { phase: "elsewhere"; option: ApprovalOption | null; via: string | null }
  | { phase: "expired" }
  /** The request changed (another device decided and undid): show it again and ask for a new tap. */
  | { phase: "changed" }
  | { phase: "failed"; option: ApprovalOption };

/** Decisions kept per Inbox (MB-I4): the newest stay; an in-flight one is never evicted. */
export const MAX_DECISION_VIEWS = 64;

/** Adds `view` at `key` and evicts the oldest settled views past the cap. */
export function withDecisionView(current: Record<string, DecisionView>, key: string, view: DecisionView): Record<string, DecisionView> {
  const next: Record<string, DecisionView> = { ...current };
  delete next[key];
  next[key] = view;
  const keys = Object.keys(next);
  let excess = keys.length - MAX_DECISION_VIEWS;
  for (const candidate of keys) {
    if (excess <= 0) break;
    if (candidate === key || next[candidate]?.phase === "sending") continue;
    delete next[candidate];
    excess -= 1;
  }
  return next;
}

/** The approval a decision answered: its id and the revision the request carried. */
export type DecisionScope = { approvalId: string; revision: number };

export function decisionScopeOf(item: InboxItem): DecisionScope | null {
  return item.approval ? { approvalId: item.approval.approvalId, revision: item.approval.revision } : null;
}

/**
 * Whether a decision view still describes the item's approval. A different
 * approval, or the same one pending again past the revision answered
 * (decided and undone elsewhere), is a new question: its controls show again.
 */
export function decisionViewApplies(view: DecisionView, scope: DecisionScope | null | undefined, item: InboxItem): boolean {
  if (view.phase === "sending" || !scope || !item.approval || item.state !== "needs_you") return true;
  if (item.approval.approvalId !== scope.approvalId) return false;
  const answered = view.phase === "applied" && view.revision !== null ? Math.max(view.revision, scope.revision) : scope.revision;
  return item.approval.revision <= answered;
}

/** The key one clientRequestId belongs to: a retry of the same revision reuses it, a new revision gets its own. */
export function decisionRequestKey(key: string, scope: DecisionScope): string {
  return `${key}#${scope.approvalId}@${scope.revision}`;
}

/** Insertion order is the decision order: keep the newest `count`. */
export function keepNewest<T>(record: Record<string, T>, count: number): Record<string, T> {
  const keys = Object.keys(record);
  return keys.length <= count ? record : Object.fromEntries(keys.slice(keys.length - count).map((key) => [key, record[key] as T]));
}

export function decisionRequest(item: InboxItem, option: ApprovalOption, clientRequestId: string, device = "phone"): ApprovalDecisionRequest {
  const approval = item.approval;
  if (!approval) throw new Error("Not an approval");
  return {
    decision: option,
    actionDigest: approval.actionDigest,
    sessionGeneration: approval.sessionGeneration,
    revision: approval.revision,
    clientRequestId,
    device,
  };
}

export function viewForResult(option: ApprovalOption, result: ApprovalDecisionResult): DecisionView {
  switch (result.outcome) {
    case "applied":
      return { phase: "applied", option, decisionId: result.decisionId ?? null, revision: result.revision ?? null, undo: result.decisionId && result.revision ? "available" : "gone" };
    case "expired":
      return { phase: "expired" };
    case "changed":
      return { phase: "changed" };
    case "stale":
    case "resolved_elsewhere":
      return { phase: "elsewhere", option: result.decision ?? null, via: result.decidedVia ?? null };
    default: {
      const never: never = result.outcome;
      return never;
    }
  }
}

export function optionLabel(option: ApprovalOption): string {
  return option === "deny" ? "Denied" : option === "allow_session" ? "Approved for this chat" : "Approved";
}

/** M4.9 copy: never an error, always the outcome that won. */
export function elsewhereMessage(view: Extract<DecisionView, { phase: "elsewhere" }>): string {
  const where = view.via ? `on ${view.via}` : "elsewhere";
  return view.option ? `Already answered ${where} · ${optionLabel(view.option)}` : `Already answered ${where}`;
}

// ---------------------------------------------------------------------------
// Studio v2 mobile flags and the terminal list, shared by both mobile shells.
// ---------------------------------------------------------------------------

/** swarm-stub: WS-2 parseMatrixFlagsEnv. A flag is on only when it and its parents are on. */
const MOBILE_FLAG_PARENTS: Record<string, string | null> = {
  studio_v2: null,
  studio_v2_mobile: "studio_v2",
  ws17_push_actions: "studio_v2_mobile",
  ws17_live_activities: "studio_v2_mobile",
  ws17_widgets: "studio_v2_mobile",
  ws17_watch: "studio_v2_mobile",
};
export const MOBILE_FLAG_NAMES = Object.keys(MOBILE_FLAG_PARENTS);

/** `MATRIX_FLAGS` syntax: a comma list, `all`, and `-name` to force one off. Unknown names are dropped. */
export function parseMobileFlagOverrides(raw: string | undefined): Record<string, boolean> {
  const values: Record<string, boolean> = {};
  for (const part of (raw ?? "").slice(0, 4096).split(",")) {
    const item = part.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    // D19: `all` never turns on a kill switch (`*_kill`); those need their explicit name.
    if (name === "all") for (const flag of MOBILE_FLAG_NAMES) { if (!flag.endsWith("_kill")) values[flag] = !off; }
    else if (Object.hasOwn(MOBILE_FLAG_PARENTS, name)) values[name] = !off;
  }
  return values;
}

export function mobileFlagEnabled(flag: string, values: Readonly<Record<string, boolean | undefined>>): boolean {
  let current: string | null = flag;
  let guard = 0;
  while (current !== null && guard < 8) {
    if (values[current] !== true) return false;
    current = MOBILE_FLAG_PARENTS[current] ?? null;
    guard += 1;
  }
  return current === null;
}

const TerminalTabWireSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(512),
  status: z.string().max(32),
  revision: z.number().int().min(0),
  agent: z.object({ providerId: z.string().max(80) }).optional(),
  /** "chat": a tab owned by a Chat; it opens through its Chat, not as a Studio session. */
  accessScope: z.string().max(32).optional(),
});
const TerminalWorkspaceWireSchema = z.object({
  id: z.string().min(1).max(128),
  projectId: z.string().min(1).max(160).optional(),
  tabs: z.array(z.unknown()).max(10_000),
});
const TerminalWorkspacesWireSchema = z.object({ workspaces: z.array(z.unknown()).max(1_000) });

/**
 * `GET /api/terminal/workspaces` → Studio rows. Read leniently (a newer
 * computer may add fields); a malformed entry is skipped, never fatal.
 */
export function studioSessionsFromWorkspaces(computerId: string, body: unknown): StudioSession[] {
  const parsed = TerminalWorkspacesWireSchema.safeParse(body);
  if (!parsed.success) return [];
  const sessions: StudioSession[] = [];
  for (const rawWorkspace of parsed.data.workspaces) {
    const workspace = TerminalWorkspaceWireSchema.safeParse(rawWorkspace);
    if (!workspace.success) continue;
    for (const rawTab of workspace.data.tabs) {
      const tab = TerminalTabWireSchema.safeParse(rawTab);
      if (!tab.success || tab.data.accessScope === "chat") continue;
      const status = tab.data.status === "exited" ? "exited" : tab.data.status === "failed" || tab.data.status === "unavailable" ? "degraded" : "active";
      const visual = tab.data.status === "idle" || status === "exited" ? "idle" : status === "degraded" ? "waiting" : "running";
      sessions.push({
        id: `${workspace.data.id}:${tab.data.id}`,
        computerId,
        kind: "terminal",
        name: tab.data.name.slice(0, 120),
        agent: tab.data.agent?.providerId,
        project: workspace.data.projectId,
        status: sessionStatusFromTerminal({ status, visualStatus: visual }),
        revision: tab.data.revision,
      });
    }
  }
  return sessions;
}

// ---------------------------------------------------------------------------
// Push permission at the value moment (MB-A7, M1.12-M1.13; Web Push 83.10).
// ---------------------------------------------------------------------------

export const NATIVE_PROMPT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const WEB_PROMPT_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;

export type PushPermission = "granted" | "denied" | "undetermined" | "unsupported";

export interface PushPromptFacts {
  surface: "native" | "web";
  permission: PushPermission;
  /** growth.getFirstRun reports `agent_started` (WS-16). */
  agentStarted: boolean;
  /** Something needs the user right now. */
  needsYouNow: boolean;
  /** When "Not now" was last chosen; null if never. */
  lastDismissedAt: number | null;
}

/**
 * Never at launch: the pre-prompt shows after the first agent ran. After
 * "Not now" it asks again only when something needs the user, at most once
 * per 7 days (native) or 14 days (web). A decided permission never prompts.
 */
export function shouldShowPushPrePrompt(facts: PushPromptFacts, now: number): boolean {
  if (facts.permission !== "undetermined" || !facts.agentStarted) return false;
  if (facts.lastDismissedAt === null) return true;
  const cooldown = facts.surface === "web" ? WEB_PROMPT_COOLDOWN_MS : NATIVE_PROMPT_COOLDOWN_MS;
  return facts.needsYouNow && now - facts.lastDismissedAt >= cooldown;
}

/** The Inbox and Settings row for a phone or browser that blocked notifications (honest state, not a dead toggle). */
export function pushBlockedRow(permission: PushPermission, surface: "native" | "web"): { title: string; detail: string } | null {
  if (permission === "denied") {
    return surface === "web"
      ? { title: "This browser blocks notifications", detail: "Allow notifications for app.matrix-os.com in the browser's site settings. Needs-you still reaches your Matrix inbox." }
      : { title: "Turn on notifications", detail: "Notifications are off for Matrix in Settings. Needs-you still shows here in the Inbox." };
  }
  if (permission === "unsupported") {
    return { title: "This browser can't show notifications", detail: "Add Matrix to your Home Screen, or use the app. Needs-you still reaches your Matrix inbox." };
  }
  return null;
}

// ---------------------------------------------------------------------------
// WS-4 wire shapes (hamed/ws4-agents @ 0be8a03e35) and their mapping onto the
// mobile view model. swarm-stub: replace the replicas with imports from
// @matrix-os/contracts/agents-orchestration when it reaches main.
// ---------------------------------------------------------------------------

const Ws4TargetSchema = z.object({
  kind: z.string().max(32),
  approvalId: z.string().max(64).optional(),
  workspaceId: z.string().max(128).optional(),
  tabId: z.string().max(128).optional(),
}).passthrough();

export const Ws4InboxItemSchema = z.object({
  id: z.string().min(1).max(128),
  source: z.string().min(1).max(32),
  kind: z.string().min(1).max(80),
  state: z.string().max(16),
  revision: z.number().int().min(1),
  title: z.string().min(1).max(200),
  preview: z.string().max(180).nullable(),
  harness: z.string().max(32).nullable(),
  computerId: z.string().max(128).nullable(),
  target: Ws4TargetSchema,
  createdAt: z.string().max(64),
}).passthrough();
export type Ws4InboxItem = z.infer<typeof Ws4InboxItemSchema>;

export const Ws4InboxListSchema = z.object({
  items: z.array(z.unknown()).max(100),
  nextCursor: z.string().max(256).nullable(),
}).passthrough();

export const Ws4ApprovalSchema = z.object({
  id: z.string().min(1).max(64),
  workspaceId: z.string().max(128),
  tabId: z.string().max(128),
  harness: z.string().max(32),
  sessionGeneration: z.string().min(1).max(64),
  actionSummary: z.string().min(1).max(240),
  actionDigest: z.string().regex(/^[0-9a-f]{64}$/),
  options: z.array(z.object({ decision: z.enum(APPROVAL_OPTIONS), label: z.string().max(60) }).passthrough()).min(1).max(3),
  state: z.string().max(32),
  decision: z.enum(APPROVAL_OPTIONS).nullable(),
  decidedVia: z.string().max(64).nullable(),
  decisionId: z.string().max(64).nullable(),
  revision: z.number().int().min(1),
  holdUntil: z.string().max(64),
}).passthrough();
export type Ws4Approval = z.infer<typeof Ws4ApprovalSchema>;

const NEEDS_YOU_KINDS = new Set(["approval", "question", "decision", "deadlock"]);

/** WS-4 `inboxPill` onto the mobile row state. */
export function ws4ItemState(kind: string): InboxItem["state"] {
  if (NEEDS_YOU_KINDS.has(kind)) return "needs_you";
  if (kind === "failed") return "failed";
  if (kind === "stalled") return "stalled";
  if (kind === "done" || kind === "info") return "done";
  return kind.includes(".") ? "needs_you" : "done";
}

/**
 * Whether a WS-4 item waits on the person: open, or snoozed with its snooze already
 * due (WS-4 lists due snoozes with state "snoozed"). One predicate for Native and Web.
 */
export function isWaitingWs4Item(wire: { state: string; snoozedUntil?: unknown }, now: number = Date.now()): boolean {
  if (wire.state === "open") return true;
  if (wire.state !== "snoozed" || typeof wire.snoozedUntil !== "string") return false;
  const due = Date.parse(wire.snoozedUntil);
  return Number.isFinite(due) && due <= now;
}

/** Waiting WS-4 items become rows; an approval target brings its approval for the card (null when unreadable). */
export function inboxItemFromWs4(wire: Ws4InboxItem, approval: Ws4Approval | null, now: number = Date.now()): InboxItem | null {
  if (!isWaitingWs4Item(wire, now)) return null;
  const createdAt = Date.parse(wire.createdAt);
  const target = wire.target;
  const sessionRef = target.workspaceId && target.tabId ? `${target.workspaceId}:${target.tabId}` : undefined;
  const kind = target.kind === "approval" ? "approval" : wire.kind;
  return {
    id: wire.id,
    source: wire.source,
    kind,
    state: ws4ItemState(kind),
    title: wire.title,
    ...(wire.preview ? { preview: wire.preview } : {}),
    actor: { name: wire.source, ...(wire.harness ? { harness: wire.harness } : {}) },
    ...(sessionRef ? { sessionRef } : {}),
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    revision: wire.revision,
    ...(approval && approval.state === "pending" ? {
      approval: {
        approvalId: approval.id,
        revision: approval.revision,
        actionDigest: approval.actionDigest,
        sessionGeneration: approval.sessionGeneration,
        actionSummary: approval.actionSummary,
        options: approval.options.map((option) => option.decision),
        expiresAt: Date.parse(approval.holdUntil) || 0,
      },
    } : {}),
  };
}

/** `POST …/decision` reply onto the mobile result: 200 `{approval, replayed}` or 409 `{error:"stale_approval", approval}`. */
export function decisionResultFromWs4(status: number, body: unknown, requested: ApprovalOption): ApprovalDecisionResult {
  const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const approval = Ws4ApprovalSchema.safeParse(record.approval);
  if (status === 409) {
    // Still pending at a newer revision (decided and undone elsewhere): nothing won; look again.
    if (approval.success && approval.data.state === "pending") return { outcome: "changed" };
    return {
      outcome: approval.success && approval.data.state === "expired" ? "expired" : "stale",
      ...(approval.success && approval.data.decision ? { decision: approval.data.decision } : {}),
      ...(approval.success && approval.data.decidedVia ? { decidedVia: approval.data.decidedVia } : {}),
    };
  }
  if (!approval.success) throw new Error("Unreadable decision reply");
  if (approval.data.decision && approval.data.decision !== requested) {
    return { outcome: "resolved_elsewhere", decision: approval.data.decision, ...(approval.data.decidedVia ? { decidedVia: approval.data.decidedVia } : {}) };
  }
  return {
    outcome: "applied",
    revision: approval.data.revision,
    replayed: record.replayed === true,
    ...(approval.data.decisionId ? { decisionId: approval.data.decisionId } : {}),
  };
}

/** `POST …/revoke`: 200 with a pending approval is revoked; 409 or a moved-on approval is a conflict. */
export function revokeResultFromWs4(status: number, body: unknown): ApprovalRevokeResult {
  if (status === 409) return { outcome: "conflict" };
  const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const approval = Ws4ApprovalSchema.safeParse(record.approval);
  return approval.success && approval.data.state === "pending" ? { outcome: "revoked" } : { outcome: "conflict" };
}
