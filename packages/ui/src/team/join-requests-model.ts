/**
 * Admin join-approval queue view model (spec 2789 R-12..R-15, layer A3).
 *
 * Pure derivations shared by Web Desktop, Web Canvas and Electron Desktop.
 * Caps the client queue at 500 rows and never exposes raw server text.
 */
import type { JoinRequest, JoinRequestPage } from "@matrix-os/contracts";
import { relativeAge } from "./invite-model.js";
import type { TeamClientErrorKind } from "./team-client.js";
import { memberInitials, roleLabel } from "./team-roster-model.js";

/** Maximum rows kept in the client list; paging stops once reached. */
export const JOIN_REQUESTS_CLIENT_CAP = 500;
export const JOIN_REQUESTS_EMPTY_COPY = "No one is waiting to join";
export const JOIN_REQUESTS_CONFLICT_COPY = "Changed elsewhere";
export const JOIN_REQUESTS_ERROR_COPY = "Couldn't save · Retry";
export const JOIN_REQUESTS_LOAD_ERROR_COPY = "Couldn't load join requests";
export const JOIN_REQUESTS_LOAD_MORE_ERROR_COPY = "Couldn't load more · Retry";

export type JoinRequestDecision = "approve" | "deny";

export type JoinRequestRowPhase =
  | { kind: "idle" }
  | { kind: "pending"; decision: JoinRequestDecision }
  | { kind: "error"; message: string };

export type JoinRequestsState =
  | { status: "loading" }
  | { status: "hidden" }
  | { status: "failed" }
  | {
    status: "ready";
    requests: readonly JoinRequest[];
    nextCursor?: string;
    loadingMore: boolean;
    loadMoreFailed: boolean;
    rowStates: Readonly<Record<string, JoinRequestRowPhase>>;
    notice: string | null;
  };

export interface JoinRequestRowView {
  key: string;
  inviteId: string;
  actorId: string;
  revision: number;
  initials: string;
  name: string;
  email: string | null;
  roleLabel: string;
  roleVariant: "default" | "warning";
  /** e.g. "Asked 2 days ago · via Link nw-7Hq2" */
  subtitle: string;
  /** "Approving…" or "Denying…" while a decision is in flight. */
  pendingLabel: string | null;
  /** Fixed allowlisted error message ("Changed elsewhere" or "Couldn't save · Retry"). */
  errorMessage: string | null;
  disabled: boolean;
  approveLabel: string;
  denyLabel: string;
}

export type JoinRequestsView =
  | { kind: "hidden" }
  | { kind: "error"; message: string }
  | {
    kind: "ready";
    heading: string;
    count: number;
    emptyMessage: string | null;
    rows: JoinRequestRowView[];
    hasMore: boolean;
    loadingMore: boolean;
    loadMoreError: string | null;
    notice: string | null;
  };

/** Stable unique key for one waiting applicant on an invite link. */
export function joinRequestKey(request: Pick<JoinRequest, "inviteId" | "actorId">): string {
  return `${request.inviteId}:${request.actorId}`;
}

export function initialJoinRequestsState(): JoinRequestsState {
  return { status: "loading" };
}

/** Non-admins (403) and a closed `team_invite_links` gate (503) hide the section completely. */
export function shouldHideJoinRequests(error: TeamClientErrorKind): boolean {
  return error === "forbidden" || error === "unavailable";
}

/** Replaces or appends a page of requests, dropping duplicates and enforcing the 500-row cap. */
export function applyJoinRequestPage(
  state: JoinRequestsState,
  page: JoinRequestPage,
  mode: "replace" | "append",
  options: { preserveNotice?: boolean } = {},
): JoinRequestsState {
  const previous = mode === "append" && state.status === "ready" ? state.requests : [];
  const seen = new Set(previous.map(joinRequestKey));
  const merged: JoinRequest[] = [...previous];
  for (const request of page.requests) {
    if (merged.length >= JOIN_REQUESTS_CLIENT_CAP) break;
    const key = joinRequestKey(request);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(request);
  }
  const capped = merged.length >= JOIN_REQUESTS_CLIENT_CAP;
  const rowStates = mode === "append" && state.status === "ready" ? state.rowStates : {};
  const notice = state.status === "ready" && (mode === "append" || options.preserveNotice) ? state.notice : null;
  return {
    status: "ready",
    requests: merged,
    ...(page.nextCursor && !capped ? { nextCursor: page.nextCursor } : {}),
    loadingMore: false,
    loadMoreFailed: false,
    rowStates,
    notice,
  };
}

export function markJoinRequestPending(state: JoinRequestsState, key: string, decision: JoinRequestDecision): JoinRequestsState {
  if (state.status !== "ready") return state;
  return {
    ...state,
    notice: null,
    rowStates: { ...state.rowStates, [key]: { kind: "pending", decision } },
  };
}

export function removeJoinRequest(state: JoinRequestsState, key: string): JoinRequestsState {
  if (state.status !== "ready") return state;
  const { [key]: _removed, ...restRowStates } = state.rowStates;
  return {
    ...state,
    notice: null,
    requests: state.requests.filter((request) => joinRequestKey(request) !== key),
    rowStates: restRowStates,
  };
}

export function markJoinRequestFailed(state: JoinRequestsState, key: string, message: string): JoinRequestsState {
  if (state.status !== "ready") return state;
  return {
    ...state,
    rowStates: { ...state.rowStates, [key]: { kind: "error", message } },
  };
}

export function markJoinRequestConflict(state: JoinRequestsState, key: string): JoinRequestsState {
  if (state.status !== "ready") return state;
  return {
    ...state,
    notice: JOIN_REQUESTS_CONFLICT_COPY,
    rowStates: { ...state.rowStates, [key]: { kind: "error", message: JOIN_REQUESTS_CONFLICT_COPY } },
  };
}

export function describeJoinRequest(request: JoinRequest, phase: JoinRequestRowPhase, now: number): JoinRequestRowView {
  const displayName = request.displayName?.trim();
  const name = displayName || request.emailAddress || "Unknown applicant";
  const email = displayName && request.emailAddress ? request.emailAddress : null;
  const pendingLabel = phase.kind === "pending" ? (phase.decision === "approve" ? "Approving…" : "Denying…") : null;
  const errorMessage = phase.kind === "error" ? phase.message : null;
  return {
    key: joinRequestKey(request),
    inviteId: request.inviteId,
    actorId: request.actorId,
    revision: request.revision,
    initials: memberInitials(name),
    name,
    email,
    roleLabel: roleLabel(request.role),
    roleVariant: request.role === "org:admin" ? "warning" : "default",
    subtitle: `Asked ${relativeAge(request.requestedAt, now)} · via ${request.label}`,
    pendingLabel,
    errorMessage,
    disabled: phase.kind === "pending",
    approveLabel: `Approve ${name}`,
    denyLabel: `Deny ${name}`,
  };
}

export function deriveJoinRequestsView(state: JoinRequestsState, now: number): JoinRequestsView {
  if (state.status === "loading" || state.status === "hidden") return { kind: "hidden" };
  if (state.status === "failed") return { kind: "error", message: JOIN_REQUESTS_LOAD_ERROR_COPY };
  const rows = state.requests.map((request) => {
    const phase = state.rowStates[joinRequestKey(request)] ?? { kind: "idle" as const };
    return describeJoinRequest(request, phase, now);
  });
  return {
    kind: "ready",
    heading: `Waiting for approval · ${rows.length}`,
    count: rows.length,
    emptyMessage: rows.length === 0 ? JOIN_REQUESTS_EMPTY_COPY : null,
    rows,
    hasMore: Boolean(state.nextCursor) && rows.length < JOIN_REQUESTS_CLIENT_CAP,
    loadingMore: state.loadingMore,
    loadMoreError: state.loadMoreFailed ? JOIN_REQUESTS_LOAD_MORE_ERROR_COPY : null,
    notice: state.notice,
  };
}
