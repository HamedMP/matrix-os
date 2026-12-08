/**
 * Pure derivation for the Team page (spec 2789 R-01..R-03, frames 15.1 and
 * L6.2). Web Desktop, Web Canvas and Electron Desktop all render from this
 * one function; no surface derives roster state on its own.
 */
import { TEAM_STALE_AFTER_MS, type TeamMember, type TeamRosterPage } from "@matrix-os/contracts";
import type { TeamClientErrorKind } from "./team-client.js";

/** Skeletons only after 150 ms (quality bar §8 perceived latency). */
export const TEAM_SKELETON_DELAY_MS = 150;
/** Client roster cache cap (spec §12): 2,000 rows. */
export const TEAM_CLIENT_ROSTER_CAP = 2_000;

export type TeamRosterState =
  | { status: "loading"; startedAt: number }
  | { status: "failed"; error: TeamClientErrorKind }
  | {
    status: "ready";
    organization: TeamRosterPage["organization"];
    viewerRole: TeamRosterPage["viewerRole"];
    members: readonly TeamMember[];
    nextCursor?: string;
    observedAt: string;
  };

export type TeamPageView =
  | { kind: "loading"; showSkeleton: boolean }
  | { kind: "unavailable" }
  | { kind: "error" }
  | { kind: "empty"; organizationName: string; canInvite: boolean; stale: { observedAt: string } | null }
  | {
    kind: "roster";
    organizationName: string;
    subtitle: string;
    people: readonly TeamMember[];
    /**
     * The org's rabbits that have a work role (WS-6 owns the record; Team shows them with an "Employee"
     * badge). Null while WS-6 org rabbits are not available: the column is hidden, never "0 rabbits".
     */
    rabbits: null;
    canInvite: boolean;
    hasMore: boolean;
    stale: { observedAt: string } | null;
  };

export function initialTeamRosterState(now: number): TeamRosterState {
  return { status: "loading", startedAt: now };
}

/**
 * True when an appended page comes from another membership epoch than the roster it would extend:
 * someone joined or left between pages, so paging must restart from the first page.
 */
export function pageChangesEpoch(state: TeamRosterState, page: TeamRosterPage): boolean {
  return state.status === "ready" && page.organization.membershipEpoch !== state.organization.membershipEpoch;
}

/**
 * Appends a page, dropping duplicates and holding the cache at its cap. A page from another epoch is
 * never merged: the roster stays as it was (keeping its own epoch, so a later event still refreshes it).
 */
export function applyRosterPage(state: TeamRosterState, page: TeamRosterPage, mode: "replace" | "append"): TeamRosterState {
  if (mode === "append" && pageChangesEpoch(state, page)) return state;
  const previous = mode === "append" && state.status === "ready" ? state.members : [];
  const seen = new Set(previous.map((member) => member.actorId));
  const members = [...previous, ...page.members.filter((member) => !seen.has(member.actorId))].slice(0, TEAM_CLIENT_ROSTER_CAP);
  const capped = members.length >= TEAM_CLIENT_ROSTER_CAP;
  return {
    status: "ready",
    organization: page.organization,
    viewerRole: page.viewerRole,
    members,
    ...(page.nextCursor && !capped ? { nextCursor: page.nextCursor } : {}),
    observedAt: page.observedAt,
  };
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

export function isRosterStale(observedAt: string, now: number): boolean {
  const observed = Date.parse(observedAt);
  return Number.isNaN(observed) || now - observed > TEAM_STALE_AFTER_MS;
}

export function deriveTeamPageView(state: TeamRosterState, now: number): TeamPageView {
  if (state.status === "loading") return { kind: "loading", showSkeleton: now - state.startedAt >= TEAM_SKELETON_DELAY_MS };
  if (state.status === "failed") return state.error === "unavailable" ? { kind: "unavailable" } : { kind: "error" };
  const canInvite = state.viewerRole === "org:admin";
  const stale = isRosterStale(state.observedAt, now) ? { observedAt: state.observedAt } : null;
  // One member is the viewer alone: the L6.2 empty state, never a success roster of one.
  if (state.organization.memberCount <= 1) return { kind: "empty", organizationName: state.organization.name, canInvite, stale };
  return {
    kind: "roster",
    organizationName: state.organization.name,
    subtitle: `${state.organization.name} · ${plural(state.organization.memberCount, "person", "people")}`,
    people: state.members,
    rabbits: null,
    canInvite,
    hasMore: Boolean(state.nextCursor),
    stale,
  };
}

/** True when an `org.membership.changed` event names a newer epoch than the roster shows. */
export function membershipEventIsNewer(state: TeamRosterState, event: { organizationId: string; membershipEpoch: number }): boolean {
  if (state.status !== "ready") return state.status === "failed";
  return event.organizationId === state.organization.organizationId && event.membershipEpoch > state.organization.membershipEpoch;
}

export function memberInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : (parts[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

export function roleLabel(role: TeamMember["role"]): string {
  return role === "org:admin" ? "Admin" : "Member";
}

/** "Hamed (FDE, finna.ai)" for a forward-deployed engineer (spec 2789 R-41). */
export function memberDisplayName(member: TeamMember): string {
  if (!member.fde) return member.displayName;
  return member.fde.homeOrganizationName ? `${member.displayName} (FDE, ${member.fde.homeOrganizationName})` : `${member.displayName} (FDE)`;
}
