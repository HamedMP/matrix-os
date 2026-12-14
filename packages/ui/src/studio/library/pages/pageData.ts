import { studioSpaceComputerKey, type StudioSpace, type StudioSpaceComputer } from "@matrix-os/contracts/studio";
import type { StudioStatusKind } from "../../icon-map.js";
import type { StudioSidebarV1Scope } from "../../model/sidebar-v1.js";
import { defaults, type WorkingFolder } from "./spaceModel.js";
import type { LibraryPagesProps, PageSpaces, PlaceRow, SessionRow } from "./pageTypes.js";

export function samePlace(a: StudioSidebarV1Scope, b: StudioSidebarV1Scope) {
  return a.kind === b.kind && a.id === b.id && (a.kind !== "project" || a.computerId === (b as typeof a).computerId);
}

export function sessionsFor(model: LibraryPagesProps["model"], scope?: StudioSidebarV1Scope) {
  const rows = model.inventory?.(scope) ?? [...model.rows, ...model.terminalRows];
  return [...new Map<string, SessionRow>(rows.flatMap<readonly [string, SessionRow]>((row) => {
    if (row.type === "chat") return [[row.key, row] as const];
    if (row.type === "session" && !row.pane) return [[row.key, row] as const];
    return [];
  })).values()];
}

export function sessionFacts(row: SessionRow) {
  const entry = row.type === "chat" ? row.chat : row.session;
  const kind = row.type === "chat" || row.session.kind === "chat" ? "chat"
    : row.session.kind === "agent" || row.session.agent || row.node ? "agent" : "terminal";
  const chatRef = row.type === "chat" ? row.chat.ref : undefined;
  return {
    key: row.key,
    computerId: row.type === "chat" ? row.chat.computerId ?? (chatRef && "computerId" in chatRef ? chatRef.computerId : undefined) : row.computerId,
    projectId: row.type === "chat" ? row.chat.projectId : row.projectId,
    kind,
    title: entry.title,
    status: row.type === "session" && row.offline ? "offline" as const : entry.status,
    updated: Date.parse(entry.updatedAt ?? "") || 0,
    account: entry.accountLabel,
    driver: row.type === "session" ? row.node?.harness ?? entry.agent : entry.agent,
    git: entry.git,
  };
}

export const working = (row: SessionRow) => sessionFacts(row).status === "working";
export function attention(row: SessionRow) {
  const status = sessionFacts(row).status;
  return status === "needs-you" || status === "failed";
}
export const recentFirst = (a: SessionRow, b: SessionRow) => sessionFacts(b).updated - sessionFacts(a).updated;
export const unique = <T>(values: readonly T[]) => [...new Set(values)];

export const pageStatuses = {
  working: "Working", "needs-you": "Needs you", done: "Done", failed: "Failed",
  idle: "Idle", offline: "Offline", none: "Idle",
} as const satisfies Record<StudioStatusKind, string>;

export function computerLabel(row: PlaceRow) {
  return row.computer?.kind === "local" && row.label === "This Mac" ? "This computer" : row.label;
}

export function connection(row: PlaceRow, full = false) {
  const kind = row.computer?.kind;
  const state = row.computer?.connection;
  if (state === "reconnecting") return "Retrying";
  if (state === "offline") return "Offline";
  if (state === "signed-out") return "Signed out";
  if (state === "unavailable" || row.unavailable) return "Unavailable";
  const name = kind === "local" ? "Local" : kind === "ssh" ? "SSH" : kind === "matrix" || kind === "owned" ? (full ? "Matrix cloud" : "Cloud") : undefined;
  return [name, state === "connected" ? "Online" : undefined].filter(Boolean).join(" · ") || "Unknown";
}

export function ownerSpace(row: PlaceRow | undefined, records: readonly StudioSpace[]) {
  return row?.scope.kind === "space" ? records.find((space) => "user:" + space.id === row.scope.id) : undefined;
}

export function computerIdFor(identity: StudioSpaceComputer, computers: PageSpaces["computers"]) {
  const key = studioSpaceComputerKey(identity);
  return Object.keys(computers).find((id) => studioSpaceComputerKey(computers[id]!) === key);
}


export function workingFolderFor(row: PlaceRow, props: LibraryPagesProps, space?: StudioSpace, fallback?: WorkingFolder) {
  const fallbackId = props.lastComputerId ?? props.places.Computers.find((entry) => entry.scope.kind === "computer" && entry.computer?.connection === "connected")?.scope.id;
  const defaultTarget = fallback ?? (fallbackId ? { computerId: fallbackId } : undefined);
  const scope = row.scope;
  if (scope.kind === "all") return defaultTarget;
  if (scope.kind === "computer") return { computerId: scope.id };
  if (scope.kind === "project") return scope.computerId ? { computerId: scope.computerId, path: row.path } : defaultTarget;
  if (!space || !props.spaces) return scope.id.startsWith("user:") ? undefined : defaultTarget;
  const folder = space.linkedProject?.folder;
  const placement = space.placement.kind === "computer" ? space.placement.computer : undefined;
  const identity = folder?.computer ?? placement;
  const computerId = identity ? computerIdFor(identity, props.spaces.computers) : defaultTarget?.computerId;
  if (!computerId) return undefined;
  return defaults({
    computerId,
    start: folder ? { computerId, path: folder.path, projectId: row.scope.id } : undefined,
  }, { computerId });
}

export function placeKey(row: PlaceRow) {
  return JSON.stringify([row.scope.kind, row.scope.id, row.scope.kind === "project" ? row.scope.computerId : null]);
}

export function projectOccurrence(row: PlaceRow, rows: readonly PlaceRow[], computerId?: string) {
  return rows.find((item) => item.scope.kind === "project" && item.scope.id === row.scope.id && item.scope.computerId === computerId)
    ?? (row.scope.kind === "project" && !row.scope.computerId ? row : undefined);
}
