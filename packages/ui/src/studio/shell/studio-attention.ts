import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  ATTENTION_MAX_GET_ITEMS, AttentionCountsOutputSchema, AttentionGetOutputSchema, AttentionListOutputSchema, AttentionSetOutputSchema,
  ATTENTION_SHELVES, attentionItemKey, effectiveAttention, type AttentionAction, type AttentionItemRef, type AttentionState,
} from "@matrix-os/contracts/studio";
import { attentionEntries, ATTENTION_ITEMS_CAP, withAttention, type StudioAttentionEntry } from "../model/attention-items.js";
import type { SidebarRow } from "../model/session-tree.js";
import { sidebarChatKey, sidebarTerminalKey, type SidebarSettleRequest, type SidebarSources } from "../model/sidebar-model.js";
import { attentionStatusOf } from "../model/sidebar-shelves.js";
import type { AttentionNotify } from "./attention-actions.js";
import { bindAttentionRowMenu } from "./attention-row-menu.js";

/**
 * Attention shelves (specs/2781-studio-shell/attention-shelves.md): both hosts' source for the owner's snooze, settle
 * and Archive state, through the root SDK (`client.studio.attention.*`), like the composable UI config. The items are
 * OWNER-SCOPED: the platform derives the owner from the session; nothing here names one, and no title is ever sent
 * (refs carry ids only; nothing reports to analytics).
 *
 * - `get` in batches of at most 500 refs (the contract cap), for at most ATTENTION_ITEMS_CAP items.
 * - Refetches on window focus and after its own writes (realtime push is deferred).
 * - A failed read keeps the last good state silently (one coarse log line); items are never un-hidden by an outage
 *   and never hidden by state the store does not have.
 * - Inert without a signed-in account: no calls, the sources pass through, no shelf UI.
 */

export interface AttentionSdkClient {
  studio: {
    attention: {
      get(input: { items: AttentionItemRef[] }): Promise<unknown>;
      set(input: { item: AttentionItemRef; action: AttentionAction; scopes?: string[] }): Promise<unknown>;
      undo(input: { eventId: string }): Promise<unknown>;
      list(input: AttentionListRequest): Promise<unknown>;
      counts(input: Record<string, never>): Promise<unknown>;
    };
  };
}

export type AttentionShelf = (typeof ATTENTION_SHELVES)[number];
export interface AttentionListRequest { shelf: AttentionShelf; scope?: string; since?: string; cursor?: string; limit?: number }
export interface AttentionPage { states: AttentionState[]; nextCursor: string | null }
export interface AttentionCounts { archived: Readonly<Record<string, number>>; archivedTotal: number; snoozedTotal: number }
export type AttentionWriteResult = { ok: true; eventId: string | null } | { ok: false; reason: "conflict" | "invalid" | "failed" };

export interface StudioAttentionSnapshot {
  /** A read has succeeded for this account: shelf UI shows only then. */
  live: boolean;
  states: ReadonlyMap<string, AttentionState>;
  counts: AttentionCounts | null;
  /** Bumps on every change (own writes, refetches that differ): history views refetch on it. */
  version: number;
}

/** Derived settles and visits remembered per session (dedupe), then forgotten oldest first. */
const MAX_SETTLE_MEMORY = 5_000;

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : undefined;
}

function writeFailure(err: unknown, what: string): AttentionWriteResult {
  const code = errorCode(err);
  if (code === "conflict") return { ok: false, reason: "conflict" };
  if (code === "invalid_request") return { ok: false, reason: "invalid" };
  console.warn(`[studio] attention ${what} failed`, code ?? "unknown");
  return { ok: false, reason: "failed" };
}

class AttentionClientUnavailable extends Error {
  readonly code = "unavailable";
  constructor() { super("Attention client unavailable"); this.name = "AttentionClientUnavailable"; }
}

export function createStudioAttentionStore(getClient: () => AttentionSdkClient | null, options: {
  target?: Pick<Window, "addEventListener" | "removeEventListener">;
} = {}) {
  let snapshot: StudioAttentionSnapshot = { live: false, states: new Map(), counts: null, version: 0 };
  let entries = new Map<string, StudioAttentionEntry>();
  let entriesSignature = "";
  let readSeq = 0;
  /** Keys written while a read was in flight: the read must not overwrite them with older state. */
  let written = new Set<string>();
  const settled = new Set<string>();
  const listeners = new Set<() => void>();

  const api = () => {
    const client = getClient();
    if (!client) throw new AttentionClientUnavailable();
    return client.studio.attention;
  };
  const emit = (patch: Partial<StudioAttentionSnapshot>) => {
    snapshot = { ...snapshot, ...patch, version: snapshot.version + 1 };
    for (const listener of listeners) listener();
  };
  const remember = (key: string): boolean => {
    if (settled.has(key)) return false;
    if (settled.size >= MAX_SETTLE_MEMORY) settled.delete(settled.values().next().value as string);
    settled.add(key);
    return true;
  };
  const putState = (state: AttentionState) => {
    const key = attentionItemKey(state.item);
    const next = new Map(snapshot.states);
    next.set(key, state);
    // Bounded: keep tracked items first; anything beyond the cap that is not tracked is dropped oldest first.
    for (const stale of next.keys()) {
      if (next.size <= ATTENTION_ITEMS_CAP) break;
      if (!entries.has(stale)) next.delete(stale);
    }
    written.add(key);
    emit({ states: next });
  };

  const refreshCounts = async () => {
    try {
      const counts = AttentionCountsOutputSchema.parse(await api().counts({}));
      emit({ counts, live: true });
    } catch (err: unknown) {
      console.warn("[studio] attention read failed", errorCode(err) ?? "unknown");
    }
  };

  const refresh = async () => {
    const seq = ++readSeq;
    written = new Set();
    const refs = [...entries.values()].map((entry) => entry.ref);
    try {
      const batches: AttentionItemRef[][] = [];
      for (let i = 0; i < refs.length; i += ATTENTION_MAX_GET_ITEMS) batches.push(refs.slice(i, i + ATTENTION_MAX_GET_ITEMS));
      const [pages, rawCounts] = await Promise.all([
        Promise.all(batches.map((items) => api().get({ items }))),
        api().counts({}),
      ]);
      if (seq !== readSeq) return;
      const counts = AttentionCountsOutputSchema.parse(rawCounts);
      const next = new Map<string, AttentionState>();
      for (const page of pages) for (const state of AttentionGetOutputSchema.parse(page).states) next.set(attentionItemKey(state.item), state);
      for (const key of written) {
        const local = snapshot.states.get(key);
        if (local && (next.get(key)?.revision ?? -1) < local.revision) next.set(key, local);
      }
      emit({ states: next, counts, live: true });
    } catch (err: unknown) {
      // Keep the last good state; the next focus or write reads again.
      console.warn("[studio] attention read failed", errorCode(err) ?? "unknown");
    }
  };

  const set = async (ref: AttentionItemRef, action: AttentionAction): Promise<AttentionWriteResult> => {
    const scopes = entries.get(attentionItemKey(ref))?.scopes;
    try {
      const result = AttentionSetOutputSchema.parse(await api().set({ item: ref, action, ...(scopes ? { scopes: [...scopes] } : {}) }));
      putState(result.state);
      if (result.eventId) void refreshCounts();
      return { ok: true, eventId: result.eventId };
    } catch (err: unknown) {
      return writeFailure(err, "write");
    }
  };

  const undo = async (eventId: string): Promise<AttentionWriteResult> => {
    try {
      const result = AttentionSetOutputSchema.parse(await api().undo({ eventId }));
      putState(result.state);
      void refreshCounts();
      return { ok: true, eventId: result.eventId };
    } catch (err: unknown) {
      const failure = writeFailure(err, "undo");
      // Someone changed it since: show what is true now.
      if (!failure.ok && failure.reason === "conflict") void refresh();
      return failure;
    }
  };

  const list = async (input: AttentionListRequest): Promise<AttentionPage | null> => {
    try {
      return AttentionListOutputSchema.parse(await api().list(input));
    } catch (err: unknown) {
      console.warn("[studio] attention list failed", errorCode(err) ?? "unknown");
      return null;
    }
  };

  const settle = (ref: AttentionItemRef, reason: SidebarSettleRequest["reason"], activityAt: string | null | undefined, dedupe: string) => {
    if (!snapshot.live || !remember(dedupe)) return;
    void set(ref, { type: "settle", reason, ...(activityAt ? { activityAt } : {}) }).then((result) => {
      // A failed write may be retried by a later render or visit.
      if (!result.ok) settled.delete(dedupe);
    });
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Reads now and on each window focus; returns the stop function. */
    start() {
      let active = true;
      const fire = () => { if (active) void refresh(); };
      queueMicrotask(fire);
      const target = options.target ?? (typeof window === "undefined" ? undefined : window);
      target?.addEventListener("focus", fire);
      return () => {
        active = false;
        target?.removeEventListener("focus", fire);
      };
    },
    /** The items on screen; a changed set reads again. */
    sync(next: readonly StudioAttentionEntry[]) {
      const capped = next.slice(0, ATTENTION_ITEMS_CAP);
      const signature = capped.map((entry) => entry.key).join("\n");
      entries = new Map(capped.map((entry) => [entry.key, entry]));
      if (signature === entriesSignature) return;
      entriesSignature = signature;
      if (snapshot.live || readSeq > 0) void refresh();
    },
    refresh,
    set,
    undo,
    list,
    /** Persists settles effectiveAttention derived (buildSidebarModel `settles`): once per item and activity per session. */
    settleDerived(requests: readonly SidebarSettleRequest[]) {
      for (const request of requests) {
        settle(request.item, request.reason, request.activityAt, `${attentionItemKey(request.item)}|${request.reason}|${request.activityAt ?? ""}`);
      }
    },
    /** Settle-on-visit: opening a done item settles it (a server no-op when nothing changed since its last settle). */
    visit(entry: StudioAttentionEntry) {
      if (entry.status !== "done") return;
      const state = snapshot.states.get(entry.key);
      const activityMs = entry.activityAt ? Date.parse(entry.activityAt) : Number.NEGATIVE_INFINITY;
      if (state?.settledAt && Date.parse(state.settledAt) >= activityMs) return;
      settle(entry.ref, "visit", entry.activityAt, `${entry.key}|visit|${entry.activityAt ?? ""}`);
    },
  };
}

export type StudioAttentionStore = ReturnType<typeof createStudioAttentionStore>;

export interface StudioAttention {
  live: boolean;
  /** The sources with the owner's attention state as lifecycle facts (unchanged until live). */
  sources: SidebarSources;
  counts: AttentionCounts | null;
  version: number;
  set: (ref: AttentionItemRef, action: AttentionAction) => Promise<AttentionWriteResult>;
  undo: (eventId: string) => Promise<AttentionWriteResult>;
  list: (input: AttentionListRequest) => Promise<AttentionPage | null>;
  settleDerived: (requests: readonly SidebarSettleRequest[]) => void;
  /** Settle-on-visit for a sidebar or Inbox row the host opens. */
  visitRow: (row: SidebarRow) => void;
}

const INERT_SNAPSHOT: StudioAttentionSnapshot = { live: false, states: new Map(), counts: null, version: 0 };
const noopSubscribe = () => () => undefined;
const notLive = async (): Promise<AttentionWriteResult> => ({ ok: false, reason: "failed" });

/**
 * The attention source for one signed-in account (built once per account, like the ui-config source; `getClient` is
 * read on every call). Also binds the shared row menu (Snooze, Wake, Archive) while live. No account: inert.
 */
export function useStudioAttention(
  accountId: string | null,
  getClient: () => AttentionSdkClient | null,
  sources: SidebarSources,
  options: { defaultComputerId?: string; notify?: AttentionNotify; target?: Pick<Window, "addEventListener" | "removeEventListener"> } = {},
): StudioAttention {
  const { defaultComputerId, notify, target } = options;
  // getClient and target are read lazily on purpose; only the account defines the store.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const store = useMemo(() => (accountId ? createStudioAttentionStore(getClient, { ...(target ? { target } : {}) }) : null), [accountId]);
  useEffect(() => store?.start(), [store]);
  const entries = useMemo(() => (store ? attentionEntries(sources, { ...(defaultComputerId ? { defaultComputerId } : {}) }) : []), [store, sources, defaultComputerId]);
  useEffect(() => { store?.sync(entries); }, [store, entries]);
  const snapshot = useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getSnapshot ?? (() => INERT_SNAPSHOT), store?.getSnapshot ?? (() => INERT_SNAPSHOT));
  const live = Boolean(store) && snapshot.live;
  const enriched = useMemo(() => (live ? withAttention(sources, entries, snapshot.states) : sources), [live, sources, entries, snapshot.states]);
  const bySidebarKey = useMemo(() => new Map(entries.map((entry) => [entry.sidebarKey, entry])), [entries]);

  useEffect(() => {
    if (!store || !live) return;
    return bindAttentionRowMenu({
      resolve(ctx) {
        const entry = ctx.rowKind === "chat" ? bySidebarKey.get(sidebarChatKey(ctx.id))
          : ctx.rowKind === "session" && ctx.computerId ? sessionEntry(entries, bySidebarKey, ctx.computerId, ctx.id, ctx.incarnation) : undefined;
        if (!entry) return null;
        const state = snapshot.states.get(entry.key) ?? null;
        const placed = effectiveAttention(state, {
          status: attentionStatusOf(entry.status), lastActivityAt: entry.activityAt,
          lastReplyAt: entry.status === "needs-you" || entry.status === "done" || entry.status === "failed" ? entry.activityAt : null,
        }, { nowMs: Date.now() });
        return { ref: entry.ref, snoozed: placed.snoozed, archived: placed.archived };
      },
      set: store.set,
      undo: store.undo,
      ...(notify ? { notify } : {}),
    });
  }, [store, live, entries, bySidebarKey, snapshot.states, notify]);

  return useMemo<StudioAttention>(() => ({
    live,
    sources: enriched,
    counts: live ? snapshot.counts : null,
    version: snapshot.version,
    set: store?.set ?? notLive,
    undo: store?.undo ?? notLive,
    list: store?.list ?? (async () => null),
    settleDerived: (requests) => { if (live) store?.settleDerived(requests); },
    visitRow: (row) => {
      if (!store || !live) return;
      const entry = row.type === "chat" ? bySidebarKey.get(sidebarChatKey(row.chat.id))
        : row.type === "session" ? bySidebarKey.get(row.key) ?? sessionEntry(entries, bySidebarKey, row.computerId, row.session.id, row.session.incarnation) : undefined;
      if (entry) store.visit(entry);
    },
  }), [live, enriched, snapshot.counts, snapshot.version, store, bySidebarKey, entries]);
}

/** A session row's item: the agent running in that terminal when one is linked (the row stands for it), else the terminal. */
function sessionEntry(entries: readonly StudioAttentionEntry[], bySidebarKey: ReadonlyMap<string, StudioAttentionEntry>, computerId: string, terminalId: string, incarnation?: string): StudioAttentionEntry | undefined {
  const terminal = bySidebarKey.get(sidebarTerminalKey(computerId, terminalId));
  const agent = entries.find((entry) => entry.ref.kind === "agent" && entry.agentTerminal === `${computerId}|${terminalId}` && (!incarnation || !entry.agentIncarnation || entry.agentIncarnation === incarnation));
  return agent ?? terminal;
}
