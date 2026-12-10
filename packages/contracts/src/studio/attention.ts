import { z } from "zod/v4";
import { StudioComputerIdSchema } from "#studio/computer-id";
import { SIDEBAR_IDLE_SHELF_DEFAULT_DAYS } from "#studio/ui-config";

/**
 * Attention shelves (Hamed 14:3x research decisions; Figma 97.7 3610:2, Inbox 97.9 3620:2). The owner's server state
 * for chats, terminals and agents: snooze (until a time, or until the agent replies), settle (a done item leaves the
 * Done shelf: on visit, on PR merge, after `ATTENTION_IDLE_SETTLE_DEFAULT_DAYS` idle) and Archive (separate and
 * reversible; nothing but `unarchive` clears it, so a send never brings an item back). Owner-global like the
 * composable UI (D66): the platform derives the owner from the session and no input names one.
 *
 * Stored state records what the owner (or a client acting on a derived rule) did. `effectiveAttention` is the one
 * derivation every surface uses to place an item; when it reports an automatic settle (`pr-merged`, `idle`) that is
 * not stored yet, the client persists it with `settle` so it reaches the Settled history.
 */

/** The sidebar config's `idleShelfDays` default; pass the owner's value as `idleSettleDays`. */
export const ATTENTION_IDLE_SETTLE_DEFAULT_DAYS = SIDEBAR_IDLE_SHELF_DEFAULT_DAYS;
/** The furthest a snooze may reach. */
export const ATTENTION_MAX_SNOOZE_MS = 366 * 86_400_000;
export const ATTENTION_MAX_SCOPES = 4;
export const ATTENTION_MAX_GET_ITEMS = 500;
export const ATTENTION_MAX_PAGE = 100;

const TerminalWorkspaceId = z.string().regex(/^tws_[0-9a-f]{32}$/);
const TerminalTabId = z.string().regex(/^tt_[0-9a-f]{32}$/);
const TerminalIncarnation = z.string().regex(/^ti_[a-f0-9]{32}$/);
/** Same rule as `StudioTabRefSchema` chat ids. */
const ChatId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
/** Same rule as herdr-core-client `HC_TERMINAL_ADDRESS_PATTERN`: `t7` here, `vps/t7` on a machine the core added. */
const NativeTerminalAddress = z.string().regex(/^(?:[a-z0-9][a-z0-9._-]{0,31}\/)?t[0-9]{1,6}[a-z]{0,2}$/);
/** This Computer and SSH machines, the computers Electron's local engine serves (gateway computers use `terminal`). */
const NativeComputerId = StudioComputerIdSchema.refine((id) => id === "local" || id.startsWith("ssh:"), "Not a local-engine computer");
/** Same rule as agents-orchestration `NodeIdSchema`. */
const AgentNodeId = z.string().min(1).max(400).regex(/^[A-Za-z0-9_.:-]+$/);
const IsoTime = z.iso.datetime({ offset: true });
const Revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * One item, keyed per computer like Studio tabs. A terminal is its tab plus the program's incarnation when known: a
 * new program in a reused tab is a new item and starts with no shelf state.
 */
export const AttentionItemRefSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("chat"), computerId: StudioComputerIdSchema, chatId: ChatId }),
  z.strictObject({
    kind: z.literal("terminal"), computerId: StudioComputerIdSchema,
    workspaceId: TerminalWorkspaceId, tabId: TerminalTabId, incarnation: TerminalIncarnation.optional(),
  }),
  z.strictObject({ kind: z.literal("agent"), computerId: StudioComputerIdSchema, nodeId: AgentNodeId }),
  /**
   * A This Computer or SSH terminal from Electron's local engine, by its native address (fid-shell). Herdr reports no
   * incarnation, so a reused address inherits the shelf state; a host that sees a terminal end can unarchive or wake it.
   */
  z.strictObject({ kind: z.literal("native-terminal"), computerId: NativeComputerId, address: NativeTerminalAddress }),
]);
export type AttentionItemRef = z.infer<typeof AttentionItemRefSchema>;

/** The one stable key per item (the store's primary key with the owner). */
export function attentionItemKey(ref: AttentionItemRef): string {
  switch (ref.kind) {
    case "chat": return `chat|${ref.computerId}|${ref.chatId}`;
    case "terminal": return `terminal|${ref.computerId}|${ref.workspaceId}|${ref.tabId}|${ref.incarnation ?? ""}`;
    case "agent": return `agent|${ref.computerId}|${ref.nodeId}`;
    case "native-terminal": return `native-terminal|${ref.computerId}|${ref.address}`;
    default: {
      const never: never = ref;
      return never;
    }
  }
}

/**
 * Sidebar scopes an item belongs to (`project:<id>`, `computer:<id>`, `space:<id>`), written by the client so the
 * server can count archived items per scope for the "Archive N" row without knowing the grouping.
 */
export const AttentionScopeTagSchema = z.string().min(1).max(160).regex(/^[A-Za-z0-9:_./|-]+$/);
const ScopeTags = z.array(AttentionScopeTagSchema).max(ATTENTION_MAX_SCOPES);

export const ATTENTION_SETTLE_REASONS = ["visit", "pr-merged", "idle", "manual"] as const;
export const AttentionSettleReasonSchema = z.enum(ATTENTION_SETTLE_REASONS);
export type AttentionSettleReason = z.infer<typeof AttentionSettleReasonSchema>;

export const AttentionActionSchema = z.discriminatedUnion("type", [
  /** Presets (in 1 hour, tomorrow, next week) are client-side; the server stores the resolved time. */
  z.strictObject({ type: z.literal("snooze"), until: z.union([IsoTime, z.literal("until-reply")]) }),
  z.strictObject({ type: z.literal("wake") }),
  /** `activityAt` is the item's last activity as the client saw it; a settle no newer than it is a no-op. */
  z.strictObject({ type: z.literal("settle"), reason: AttentionSettleReasonSchema, activityAt: IsoTime.optional() }),
  z.strictObject({ type: z.literal("unsettle") }),
  z.strictObject({ type: z.literal("archive") }),
  z.strictObject({ type: z.literal("unarchive") }),
]);
export type AttentionAction = z.infer<typeof AttentionActionSchema>;

/** The stored state of one item. Field names match the sidebar's `SidebarLifecycleFacts`, plus archive. */
export const AttentionStateSchema = z.strictObject({
  item: AttentionItemRefSchema,
  snoozedAt: IsoTime.nullable(),
  snoozedUntil: IsoTime.nullable(),
  snooze: z.literal("until-reply").nullable(),
  settledAt: IsoTime.nullable(),
  settleReason: AttentionSettleReasonSchema.nullable(),
  archivedAt: IsoTime.nullable(),
  scopes: ScopeTags,
  revision: Revision,
  updatedAt: IsoTime,
});
export type AttentionState = z.infer<typeof AttentionStateSchema>;

export type AttentionApplyResult =
  | { ok: true; state: AttentionState; changed: boolean }
  | { ok: false; reason: "invalid" };

/**
 * The single write rule the platform applies inside its transaction. A no-op (`changed: false`) writes nothing and
 * records no history, so a repeated visit or archive is free and cannot clobber an undo.
 */
export function applyAttentionAction(
  current: AttentionState | null,
  action: AttentionAction,
  context: { item: AttentionItemRef; now: string; scopes?: readonly string[] },
): AttentionApplyResult {
  const nowMs = Date.parse(context.now);
  const base: AttentionState = current ?? {
    item: context.item, snoozedAt: null, snoozedUntil: null, snooze: null, settledAt: null, settleReason: null,
    archivedAt: null, scopes: [], revision: 0, updatedAt: context.now,
  };
  let next: AttentionState = { ...base };
  switch (action.type) {
    case "snooze": {
      if (action.until === "until-reply") {
        next = { ...next, snoozedAt: context.now, snoozedUntil: null, snooze: "until-reply" };
        break;
      }
      const untilMs = Date.parse(action.until);
      if (!(untilMs > nowMs) || untilMs - nowMs > ATTENTION_MAX_SNOOZE_MS) return { ok: false, reason: "invalid" };
      next = { ...next, snoozedAt: context.now, snoozedUntil: new Date(untilMs).toISOString(), snooze: null };
      break;
    }
    case "wake":
      next = { ...next, snoozedAt: null, snoozedUntil: null, snooze: null };
      break;
    case "settle": {
      const activityMs = action.activityAt ? Date.parse(action.activityAt) : Number.NEGATIVE_INFINITY;
      if (base.settledAt && Date.parse(base.settledAt) >= activityMs) break;
      next = { ...next, settledAt: context.now, settleReason: action.reason };
      break;
    }
    case "unsettle":
      next = { ...next, settledAt: null, settleReason: null };
      break;
    case "archive":
      if (base.archivedAt) break;
      next = { ...next, archivedAt: context.now, snoozedAt: null, snoozedUntil: null, snooze: null };
      break;
    case "unarchive":
      next = { ...next, archivedAt: null };
      break;
    default: {
      const never: never = action;
      return never;
    }
  }
  // A repeated tag is stored once, so one item counts once per scope.
  if (context.scopes) next = { ...next, scopes: [...new Set(context.scopes)] };
  const changed = STATE_FIELDS.some((field) => JSON.stringify(next[field]) !== JSON.stringify(base[field]));
  if (!changed) return { ok: true, state: base, changed: false };
  return { ok: true, state: { ...next, revision: base.revision + 1, updatedAt: context.now }, changed: true };
}

const STATE_FIELDS = ["snoozedAt", "snoozedUntil", "snooze", "settledAt", "settleReason", "archivedAt", "scopes"] as const;

/** What the client knows about the item right now (presence, chat or agent facts). */
export interface AttentionItemFacts {
  status: "needs-you" | "failed" | "working" | "idle" | "done";
  /** Last output or state change from the item. */
  lastActivityAt?: string | null;
  /** Last reply from the agent (a turn ending, a question, a needs-you); wakes an until-reply snooze. */
  lastReplyAt?: string | null;
  pr?: { state: "open" | "merged" | "closed" } | null;
}

export interface EffectiveAttention {
  archived: boolean;
  snoozed: boolean;
  settled: boolean;
  /** Why it is settled: the stored reason, or `pr-merged` / `idle` derived now (persist it with `settle`). */
  settledBy: AttentionSettleReason | null;
  /** True when `settledBy` was derived and is not in the store yet. */
  settleUnstored: boolean;
}

/** The shared placement rule: archived beats snoozed beats settled; needs-you, failed and working never settle. */
export function effectiveAttention(
  state: AttentionState | null,
  facts: AttentionItemFacts,
  options: { nowMs: number; idleSettleDays?: number },
): EffectiveAttention {
  const archived = Boolean(state?.archivedAt);
  const snoozed = isSnoozed(state, facts, options.nowMs);
  const active = facts.status === "needs-you" || facts.status === "failed" || facts.status === "working";
  const activityMs = facts.lastActivityAt ? Date.parse(facts.lastActivityAt) : Number.NEGATIVE_INFINITY;
  if (!active && state?.settledAt && state.settleReason && Date.parse(state.settledAt) >= activityMs) {
    return { archived, snoozed, settled: true, settledBy: state.settleReason, settleUnstored: false };
  }
  if (facts.status === "done") {
    if (facts.pr?.state === "merged") return { archived, snoozed, settled: true, settledBy: "pr-merged", settleUnstored: true };
    const idleMs = (options.idleSettleDays ?? ATTENTION_IDLE_SETTLE_DEFAULT_DAYS) * 86_400_000;
    if (Number.isFinite(activityMs) && options.nowMs - activityMs >= idleMs) {
      return { archived, snoozed, settled: true, settledBy: "idle", settleUnstored: true };
    }
  }
  return { archived, snoozed, settled: false, settledBy: null, settleUnstored: false };
}

function isSnoozed(state: AttentionState | null, facts: AttentionItemFacts, nowMs: number): boolean {
  if (!state?.snoozedAt) return false;
  if (state.snooze === "until-reply") {
    return !(facts.lastReplyAt && Date.parse(facts.lastReplyAt) > Date.parse(state.snoozedAt));
  }
  return Boolean(state.snoozedUntil && nowMs < Date.parse(state.snoozedUntil));
}

// Operation inputs and outputs (domain `studio.attention.*`).

export const AttentionGetInputSchema = z.strictObject({ items: z.array(AttentionItemRefSchema).min(1).max(ATTENTION_MAX_GET_ITEMS) });
/** Only items with stored state are returned; a missing item has the default (nothing snoozed, settled or archived). */
export const AttentionGetOutputSchema = z.strictObject({ states: z.array(AttentionStateSchema).max(ATTENTION_MAX_GET_ITEMS) });

export const AttentionSetInputSchema = z.strictObject({
  item: AttentionItemRefSchema,
  action: AttentionActionSchema,
  /** Replaces the item's scope tags when given. */
  scopes: ScopeTags.optional(),
});
/** `eventId` names this change for `undo`; null when the action changed nothing. */
export const AttentionSetOutputSchema = z.strictObject({ state: AttentionStateSchema, eventId: z.uuid().nullable() });

/** Undo one change: restores the item as it was before, only while the item is still at that change's revision. */
export const AttentionUndoInputSchema = z.strictObject({ eventId: z.uuid() });
export const AttentionUndoOutputSchema = AttentionSetOutputSchema;

export const ATTENTION_SHELVES = ["snoozed", "settled", "archived"] as const;
/**
 * Inbox tabs (97.9): Snoozed (soonest wake first, until-reply last), Settled (newest first; `since` gives "Settled
 * today"), Archive (newest first). Stored state only: a snooze that has passed still lists until woken or replaced.
 */
export const AttentionListInputSchema = z.strictObject({
  shelf: z.enum(ATTENTION_SHELVES),
  scope: AttentionScopeTagSchema.optional(),
  since: IsoTime.optional(),
  /** Opaque keyset cursor from `nextCursor` (it carries an item key, up to ~600 chars). */
  cursor: z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/).optional(),
  limit: z.number().int().min(1).max(ATTENTION_MAX_PAGE).optional(),
});
export const AttentionListOutputSchema = z.strictObject({
  states: z.array(AttentionStateSchema).max(ATTENTION_MAX_PAGE),
  nextCursor: z.string().max(1024).nullable(),
});

/** Archived count per scope tag (bounded to the 500 largest) and totals, for the sidebar's "Archive N" row. */
export const AttentionCountsInputSchema = z.strictObject({});
export const AttentionCountsOutputSchema = z.strictObject({
  archived: z.record(AttentionScopeTagSchema, z.number().int().min(0)),
  archivedTotal: z.number().int().min(0),
  snoozedTotal: z.number().int().min(0),
});

/** Sent to the owner's other surfaces after a change commits; they refetch the item. */
export const AttentionEventSchema = z.strictObject({
  type: z.literal("studio.attention.changed"),
  item: AttentionItemRefSchema,
  revision: Revision,
});
export type AttentionEvent = z.infer<typeof AttentionEventSchema>;
