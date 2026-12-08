import { useCallback, useEffect, useId, useReducer, useRef, useState, type CSSProperties } from "react";
import type { JoinRequestPage } from "@matrix-os/contracts";
import { Badge } from "../Badge.js";
import { Button } from "../Button.js";
import {
  applyJoinRequestPage,
  deriveJoinRequestsView,
  initialJoinRequestsState,
  JOIN_REQUESTS_ERROR_COPY,
  markJoinRequestConflict,
  markJoinRequestFailed,
  markJoinRequestPending,
  removeJoinRequest,
  shouldHideJoinRequests,
  type JoinRequestDecision,
  type JoinRequestRowView,
  type JoinRequestsState,
} from "./join-requests-model.js";
import { TeamClientError, type TeamClient, type TeamClientErrorKind } from "./team-client.js";

/** Admin join-approval queue (spec 2789 R-12..R-15, layer A3). Mounted in TeamSettingsPanel across Web and Electron. */

const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12 };
const errorStyle: CSSProperties = { color: "var(--matrix-destructive, var(--danger))", fontSize: 12, marginTop: 2 };
const boxStyle: CSSProperties = {
  border: "1px solid var(--matrix-border)",
  borderRadius: "var(--matrix-radius-md)",
};

type Action =
  | { type: "reset"; scope: string }
  | { type: "loading_more"; scope: string }
  | { type: "page"; scope: string; page: JoinRequestPage; mode: "replace" | "append"; preserveNotice: boolean }
  | { type: "load_failed"; scope: string; mode: "replace" | "append"; error: TeamClientErrorKind; preserveNotice: boolean }
  | { type: "pending"; scope: string; key: string; decision: JoinRequestDecision }
  | { type: "removed"; scope: string; key: string }
  | { type: "conflict"; scope: string; key: string }
  | { type: "row_failed"; scope: string; key: string; message: string }
  | { type: "dismiss_notice"; scope: string };

interface ScopedState {
  scope: string;
  queue: JoinRequestsState;
}

function reduceQueue(state: JoinRequestsState, action: Action): JoinRequestsState {
  if (action.type === "reset") return initialJoinRequestsState();
  if (action.type === "loading_more") {
    return state.status === "ready" ? { ...state, loadingMore: true, loadMoreFailed: false } : state;
  }
  if (action.type === "page") {
    return applyJoinRequestPage(state, action.page, action.mode, { preserveNotice: action.preserveNotice });
  }
  if (action.type === "load_failed") {
    if (shouldHideJoinRequests(action.error)) return { status: "hidden" };
    if (action.mode === "append" && state.status === "ready") return { ...state, loadingMore: false, loadMoreFailed: true };
    if (action.preserveNotice && state.status === "ready") return state;
    return { status: "failed" };
  }
  if (action.type === "pending") return markJoinRequestPending(state, action.key, action.decision);
  if (action.type === "removed") return removeJoinRequest(state, action.key);
  if (action.type === "conflict") return markJoinRequestConflict(state, action.key);
  if (action.type === "row_failed") return markJoinRequestFailed(state, action.key, action.message);
  if (action.type === "dismiss_notice") return state.status === "ready" ? { ...state, notice: null } : state;
  return state;
}

function reduceScoped(state: ScopedState, action: Action): ScopedState {
  if (action.type === "reset" && action.scope !== state.scope) {
    return { scope: action.scope, queue: initialJoinRequestsState() };
  }
  if (action.scope !== state.scope) return state;
  return { scope: state.scope, queue: reduceQueue(state.queue, action) };
}

function errorKindOf(error: unknown): TeamClientErrorKind {
  return error instanceof TeamClientError ? error.kind : "failed";
}

function useJoinRequests(options: { client: TeamClient; organizationId: string; onDecided?: () => void }) {
  const { client, organizationId, onDecided } = options;
  const [scoped, dispatch] = useReducer(reduceScoped, undefined, () => ({
    scope: organizationId,
    queue: initialJoinRequestsState(),
  }));
  const state = scoped.scope === organizationId ? scoped.queue : initialJoinRequestsState();
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const generation = useRef(0);

  const loadPage = useCallback((mode: "replace" | "append", cursor?: string, preserveNotice = false) => {
    const scope = organizationId;
    const request = mode === "replace" ? ++generation.current : generation.current;
    if (mode === "replace" && !preserveNotice) dispatch({ type: "reset", scope });
    else if (mode === "append") dispatch({ type: "loading_more", scope });
    client.invites.joinRequests(scope, cursor ? { cursor } : undefined)
      .then((page) => {
        if (request !== generation.current) return;
        dispatch({ type: "page", scope, page, mode, preserveNotice });
      })
      .catch((error: unknown) => {
        console.warn("[team] join requests load failed", error instanceof Error ? error.name : "UnknownError");
        if (request !== generation.current) return;
        dispatch({ type: "load_failed", scope, mode, error: errorKindOf(error), preserveNotice });
      });
  }, [client, organizationId]);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- admin-only platform read with no server-rendered consumer; stale responses are dropped by generation.
  useEffect(() => {
    loadPage("replace");
    return () => {
      generation.current += 1;
    };
  }, [loadPage]);

  const decide = useCallback(async (row: JoinRequestRowView, decision: JoinRequestDecision) => {
    if (row.disabled) return;
    const scope = organizationId;
    dispatch({ type: "pending", scope, key: row.key, decision });
    try {
      await client.invites.decide(scope, row.inviteId, { decision, actorId: row.actorId, revision: row.revision });
      dispatch({ type: "removed", scope, key: row.key });
      onDecided?.();
    } catch (error: unknown) {
      console.warn("[team] join request decision failed", error instanceof Error ? error.name : "UnknownError");
      if (error instanceof TeamClientError && error.kind === "conflict") {
        dispatch({ type: "conflict", scope, key: row.key });
        loadPage("replace", undefined, true);
        return;
      }
      dispatch({ type: "row_failed", scope, key: row.key, message: JOIN_REQUESTS_ERROR_COPY });
    }
  }, [client, loadPage, onDecided, organizationId]);

  const loadMore = useCallback(() => {
    const current = stateRef.current;
    if (current.status !== "ready" || !current.nextCursor || current.loadingMore) return;
    loadPage("append", current.nextCursor);
  }, [loadPage]);

  const retry = useCallback(() => {
    loadPage("replace");
  }, [loadPage]);

  const dismissNotice = useCallback(() => {
    dispatch({ type: "dismiss_notice", scope: organizationId });
  }, [organizationId]);

  return { state, decide, loadMore, retry, dismissNotice };
}

export interface JoinRequestsSectionProps {
  client: TeamClient;
  organizationId: string;
  /** Current time in epoch ms for relative timestamps; defaults to live clock. */
  now?: number;
  /** Called after an approve or deny succeeds so sibling views can refresh counts. */
  onDecided?(): void;
}

function JoinRequestRow({ row, first, onDecide }: {
  row: JoinRequestRowView;
  first: boolean;
  onDecide(row: JoinRequestRowView, decision: JoinRequestDecision): void;
}) {
  return (
    <li
      data-testid="join-request-row"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "10px 14px",
        ...(first ? {} : { borderTop: "1px solid var(--matrix-border)" }),
      }}
    >
      <span
        aria-hidden
        style={{
          width: 24,
          height: 24,
          borderRadius: 999,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--matrix-muted)",
          fontSize: 11,
          fontWeight: 600,
          flexShrink: 0,
        }}
      >
        {row.initials}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis" }}>{row.name}</span>
          {row.email ? <span style={muted}>{row.email}</span> : null}
          <Badge variant={row.roleVariant}>{row.roleLabel}</Badge>
        </div>
        <div style={muted}>{row.subtitle}</div>
        {row.errorMessage ? <div role="alert" style={errorStyle}>{row.errorMessage}</div> : null}
      </div>
      {row.pendingLabel ? <Badge variant="warning" role="status">{row.pendingLabel}</Badge> : null}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
        <Button size="sm" variant="primary" aria-label={row.approveLabel} disabled={row.disabled} onClick={() => onDecide(row, "approve")}>
          Approve
        </Button>
        <Button size="sm" variant="ghost" aria-label={row.denyLabel} disabled={row.disabled} onClick={() => onDecide(row, "deny")}>
          Deny
        </Button>
      </div>
    </li>
  );
}

export function JoinRequestsSection({ client, organizationId, now: providedNow, onDecided }: JoinRequestsSectionProps) {
  const headingId = useId();
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (providedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [providedNow]);

  const { state, decide, loadMore, retry, dismissNotice } = useJoinRequests({
    client,
    organizationId,
    ...(onDecided ? { onDecided } : {}),
  });
  const view = deriveJoinRequestsView(state, providedNow ?? clockNow);

  if (view.kind === "hidden") return null;

  if (view.kind === "error") {
    return (
      <div role="alert" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 16, fontSize: 13 }}>
        <span>{view.message}</span>
        <Button size="sm" variant="secondary" onClick={retry}>Retry</Button>
      </div>
    );
  }

  return (
    <section aria-labelledby={headingId} style={{ marginTop: 24 }}>
      <h2 id={headingId} style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{view.heading}</h2>
      <p style={{ ...muted, margin: "2px 0 10px" }}>People who opened an approval invite link wait here until an admin decides.</p>
      {view.notice ? (
        <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, fontSize: 13 }}>
          <span>{view.notice}</span>
          <Button size="sm" variant="ghost" onClick={dismissNotice}>Dismiss</Button>
        </div>
      ) : null}
      {view.emptyMessage ? (
        <div style={{ ...muted, ...boxStyle, padding: 16 }}>{view.emptyMessage}</div>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, ...boxStyle }}>
          {view.rows.map((row, index) => (
            <JoinRequestRow key={row.key} row={row} first={index === 0} onDecide={(entry, decision) => { void decide(entry, decision); }} />
          ))}
        </ul>
      )}
      {view.loadMoreError ? (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13 }}>
          <span>{view.loadMoreError}</span>
          <Button size="sm" variant="secondary" onClick={loadMore}>Retry</Button>
        </div>
      ) : view.hasMore ? (
        <div style={{ marginTop: 10 }}>
          <Button size="sm" variant="secondary" disabled={view.loadingMore} onClick={loadMore}>
            {view.loadingMore ? "Loading…" : "Show more"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
