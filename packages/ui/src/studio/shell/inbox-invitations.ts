import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { subscribeCollaborationDiscoveryChanged } from "../../collaboration/discovery-events.js";
import { openStudioShared, type StudioSharedLocator } from "./shared-open.js";

/**
 * Spec 2789 §19 journey 100.7 (Figma `3653:844`, ENG-767): the Inbox's Invitations. The host builds WS-11's
 * `createTeamPendingSharesSource` for the signed actor and the selected organization (a new one whenever either
 * changes); this hook lists it, pages it, and runs one decision per row at a time.
 */

/** WS-11's pending share (`TeamPendingShare`): structural, so Studio does not depend on Team. */
export interface StudioInboxInvitation {
  key: string;
  locator: StudioSharedLocator;
  /** Bounded owner name and role, only from the owner's verified invitation. */
  preview: { ownerName?: string; role?: "viewer" | "editor"; offline?: true };
  /** A named invitation (Accept, Decline), a first-open grant (Accept only), or null while the owner is offline. */
  decision: { kind: "invitation"; id: string; revision: string } | { kind: "grant"; id: string } | null;
}
export type StudioInvitationDecisionResult = { ok: true } | { ok: false; reason: "offline" | "unavailable" | "unsupported" };
export interface StudioInboxInvitationsSource {
  list(cursor?: string, signal?: AbortSignal): Promise<{ items: StudioInboxInvitation[]; nextCursor?: string }>;
  accept(item: StudioInboxInvitation, requestId: string, signal?: AbortSignal): Promise<StudioInvitationDecisionResult>;
  decline(item: StudioInboxInvitation, requestId: string, signal?: AbortSignal): Promise<StudioInvitationDecisionResult>;
}

export interface StudioInboxInvitationsView {
  items: readonly StudioInboxInvitation[];
  /** True until the first page answers. */
  loading: boolean;
  failed: boolean;
  hasMore: boolean;
  /** Rows whose decision is in flight: their buttons are disabled. */
  pending: Readonly<Record<string, true>>;
  /** App copy per row for its last failed decision. */
  errors: Readonly<Record<string, string>>;
  showMore(): void;
  refresh(): void;
  accept(item: StudioInboxInvitation): void;
  decline(item: StudioInboxInvitation): void;
}

/** The most invitations the Inbox holds; past it, no Show more. */
export const INBOX_INVITATIONS_MAX = 200;
/** A window focus re-lists at most this often. */
const FOCUS_REFRESH_MS = 30_000;
const NOUN: Record<StudioSharedLocator["kind"], string> = { chat: "chat", terminal: "terminal", project: "project", folder: "folder", file: "file" };

/** A v4 id for one decision; crypto.randomUUID is missing outside secure contexts. */
function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** "Nima invited you to a folder" when the owner is verified; otherwise the kind alone, naming no one. */
export function studioInvitationTitle(item: StudioInboxInvitation): string {
  const noun = NOUN[item.locator.kind];
  return item.preview.ownerName ? `${item.preview.ownerName} invited you to a ${noun}` : `Shared ${noun}`;
}

/** App copy for a failed decision; never the error's own message. */
export function studioInvitationFailureCopy(item: StudioInboxInvitation, reason: "offline" | "unavailable" | "unsupported"): string {
  if (reason === "offline") return `${item.preview.ownerName ? `${item.preview.ownerName}'s` : "The owner's"} computer is offline. Try again when it's back.`;
  if (reason === "unsupported") return `This shared ${NOUN[item.locator.kind]} can't be declined.`;
  return "This invitation changed or is no longer available. The list was refreshed.";
}

interface Listing {
  source: StudioInboxInvitationsSource;
  items: readonly StudioInboxInvitation[];
  nextCursor?: string;
  failed: boolean;
  loadingMore: boolean;
}

function merge(current: readonly StudioInboxInvitation[], next: readonly StudioInboxInvitation[]): StudioInboxInvitation[] {
  const seen = new Set(current.map((item) => item.key));
  return [...current, ...next.filter((item) => !seen.has(item.key))].slice(0, INBOX_INVITATIONS_MAX);
}

const omit = <T,>(record: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const { [key]: _dropped, ...rest } = record;
  return rest;
};

/** Lists `source` (null: nothing), re-listing on a decision, a discovery change or a focus; one decision per row at a time. */
export function useStudioInboxInvitations(
  source: StudioInboxInvitationsSource | null,
  { openShared = openStudioShared }: { openShared?: (locator: StudioSharedLocator) => unknown } = {},
): StudioInboxInvitationsView {
  const [listing, setListing] = useState<Listing | null>(null);
  const [refreshes, setRefreshes] = useState(0);
  const [decisions, setDecisions] = useState<{ source: StudioInboxInvitationsSource | null; pending: Record<string, true>; errors: Record<string, string> }>({ source: null, pending: {}, errors: {} });
  // One id per decision, kept for a retry of the same decision after an offline failure.
  const requestIds = useRef(new Map<string, string>());
  const live = useRef<{ source: StudioInboxInvitationsSource | null; controller: AbortController | null }>({ source: null, controller: null });
  const lastListed = useRef(0);
  const openRef = useRef(openShared);
  useEffect(() => { openRef.current = openShared; }, [openShared]);

  // Decisions and later pages live as long as their source: a re-list never cancels an Accept in flight.
  useEffect(() => {
    requestIds.current.clear();
    const controller = source ? new AbortController() : null;
    live.current = { source, controller };
    return () => { controller?.abort(); };
  }, [source]);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the host's pending source; results from a replaced source are dropped.
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    lastListed.current = Date.now();
    source.list(undefined, controller.signal).then(
      (page) => {
        if (controller.signal.aborted) return;
        setListing({ source, items: page.items.slice(0, INBOX_INVITATIONS_MAX), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}), failed: false, loadingMore: false });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[studio] invitations unavailable", error instanceof Error ? error.name : "UnknownError");
        setListing((current) => (current?.source === source ? { ...current, failed: true, loadingMore: false } : { source, items: [], failed: true, loadingMore: false }));
      },
    );
    return () => controller.abort();
  }, [source, refreshes]);

  const refresh = useCallback(() => setRefreshes((count) => count + 1), []);
  useEffect(() => {
    if (!source) return;
    const onFocus = () => { if (Date.now() - lastListed.current >= FOCUS_REFRESH_MS) refresh(); };
    const unsubscribe = subscribeCollaborationDiscoveryChanged(refresh);
    window.addEventListener("focus", onFocus);
    return () => { unsubscribe(); window.removeEventListener("focus", onFocus); };
  }, [source, refresh]);

  const current = listing?.source === source && source ? listing : null;
  const rowState = useMemo(() => (decisions.source === source ? decisions : { source, pending: {}, errors: {} }), [decisions, source]);

  const showMore = useCallback(() => {
    const at = current;
    const signal = live.current.source === source ? live.current.controller?.signal : undefined;
    if (!source || !at?.nextCursor || at.loadingMore || at.items.length >= INBOX_INVITATIONS_MAX || !signal) return;
    setListing({ ...at, loadingMore: true });
    source.list(at.nextCursor, signal).then(
      (page) => {
        if (signal.aborted) return;
        setListing((now) => (now?.source === source ? { ...now, items: merge(now.items, page.items), nextCursor: page.nextCursor, failed: false, loadingMore: false } : now));
      },
      (error: unknown) => {
        if (signal.aborted) return;
        console.warn("[studio] more invitations unavailable", error instanceof Error ? error.name : "UnknownError");
        setListing((now) => (now?.source === source ? { ...now, failed: true, loadingMore: false } : now));
      },
    );
  }, [current, source]);

  const decide = useCallback((item: StudioInboxInvitation, action: "accept" | "decline") => {
    const signal = live.current.source === source ? live.current.controller?.signal : undefined;
    if (!source || !signal || !item.decision || rowState.pending[item.key]) return;
    if (action === "decline" && item.decision.kind !== "invitation") return;
    const idKey = `${item.key}|${action}`;
    const requestId = requestIds.current.get(idKey) ?? newRequestId();
    requestIds.current.set(idKey, requestId);
    setDecisions({ source, pending: { ...rowState.pending, [item.key]: true }, errors: omit(rowState.errors, item.key) });
    const settle = (error?: string) => setDecisions((now) => (now.source === source ? {
      source, pending: omit(now.pending, item.key), errors: error ? { ...now.errors, [item.key]: error } : omit(now.errors, item.key),
    } : now));
    source[action](item, requestId, signal).then(
      (result) => {
        if (signal.aborted) return;
        if (result.ok) {
          requestIds.current.delete(idKey);
          settle();
          setListing((now) => (now?.source === source ? { ...now, items: now.items.filter((entry) => entry.key !== item.key) } : now));
          if (action === "accept") openRef.current(item.locator);
          refresh();
          return;
        }
        settle(studioInvitationFailureCopy(item, result.reason));
        // A conflict (the invitation changed or went away): a fresh list, and a fresh id for the next attempt.
        if (result.reason === "unavailable") { requestIds.current.delete(idKey); refresh(); }
      },
      (error: unknown) => {
        if (signal.aborted) return;
        console.warn("[studio] invitation decision failed", error instanceof Error ? error.name : "UnknownError");
        settle(studioInvitationFailureCopy(item, "unavailable"));
      },
    );
  }, [source, rowState, refresh]);

  return useMemo<StudioInboxInvitationsView>(() => ({
    items: current?.items ?? [],
    loading: Boolean(source) && !current,
    failed: current?.failed ?? false,
    hasMore: Boolean(current?.nextCursor) && (current?.items.length ?? 0) < INBOX_INVITATIONS_MAX,
    pending: rowState.pending,
    errors: rowState.errors,
    showMore,
    refresh,
    accept: (item) => decide(item, "accept"),
    decline: (item) => decide(item, "decline"),
  }), [current, source, rowState, showMore, refresh, decide]);
}

/** The invitation for a shared tab's locator: same scope, owner, logical kind and runtime. */
export function findStudioInvitation(items: readonly StudioInboxInvitation[], locator: StudioSharedLocator): StudioInboxInvitation | null {
  return items.find((item) => item.locator.scopeId === locator.scopeId && item.locator.ownerId === locator.ownerId
    && item.locator.kind === locator.kind && item.locator.runtimeId === locator.runtimeId) ?? null;
}
