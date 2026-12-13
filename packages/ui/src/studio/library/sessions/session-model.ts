import { SIDEBAR_ROW_CAP, type SidebarRow } from "../../model/session-tree.js";
import { STUDIO_SIDEBAR_ALL, type StudioSidebarV1Model, type StudioSidebarV1Scope, type StudioSidebarV1ScopeRow } from "../../model/sidebar-v1.js";
import { statusLabel } from "../../primitives/primitive-model.js";
import type { SessionUsage } from "./usage-model.js";
import { sessionHarness } from "./harness.js";

export const views = ["All sessions", "Agents", "Terminals", "Chats"] as const;
export const directories = ["Computers", "Projects", "Spaces"] as const;
export const groupings = ["Status", "Project", "Computer", "Harness", "Account", "None", "Checkout"] as const;
export const sorts = ["Recent", "A–Z", "Priority"] as const;
export const statuses = ["Needs you", "Failed", "Working", "Done", "Idle", "Offline", "No status"] as const;

export type View = typeof views[number];
export type Directory = typeof directories[number];
export type Group = typeof groupings[number];
export type Sort = typeof sorts[number];
export type SessionStatus = typeof statuses[number];
export type SessionRow = Extract<SidebarRow, { type: "session" | "chat" }>;

export interface InventorySource {
  model: StudioSidebarV1Model;
  scopes: Readonly<Record<Directory, readonly StudioSidebarV1ScopeRow[]>>;
  inventory?: () => SidebarRow[];
  usageFor?(row: SessionRow): SessionUsage | undefined;
}

function rowIdentity(row: SessionRow) {
  return row.type === "chat" ? row.key : row.terminalKey ?? row.key;
}

export function sessionDetails(source: InventorySource, row: SessionRow, spaces: readonly string[] = []) {
  const item = row.type === "chat" ? row.chat : row.session;
  const machine = row.type === "session" ? row.computerId : row.chat.computerId ??
    (row.chat.ref?.kind === "chat" ? row.chat.ref.computerId : undefined);
  const projectId = row.type === "session" ? row.projectId : row.chat.projectId;
  const computer = source.scopes.Computers.find(place => place.scope.id === machine)?.label ?? row.computerChip;
  const project = source.scopes.Projects.find(place =>
    place.scope.id === projectId && place.scope.kind === "project" && (!place.scope.computerId || place.scope.computerId === machine),
  )?.label;
  const kind = row.type === "chat" || row.session.kind === "chat" ? "Chats"
    : row.session.kind === "agent" || row.session.agent || row.node ? "Agents" : "Terminals";
  const driver = item.agent ?? (row.type === "session" ? row.node?.harness : undefined);
  const harness = sessionHarness(driver).name ?? (kind === "Terminals" ? "Terminal" : kind === "Agents" ? "Agent" : "Matrix Chat");
  const status = statusLabel(item.status) as SessionStatus;
  const account = item.accountLabel;
  const branch = item.git?.branch;
  const checkout = branch ? [project ?? "No project", branch, computer].filter(Boolean).join(" · ") : undefined;
  const title = item.title || item.id;
  const detail = [project ?? "No project", computer].filter(Boolean).join(" · ");
  const updated = Date.parse(item.updatedAt ?? "") || 0;
  const index = [title, detail, status, kind, account, harness, branch, driver, ...spaces].join(" ").toLowerCase();
  const usage = { elapsedMs: item.activeMs, totalTokens: item.totalTokens, ...source.usageFor?.(row) };
  return { item, driver, harness, account, computer, project, kind, status, checkout, title, detail, updated, index, row, usage };
}

export type SessionEntry = ReturnType<typeof sessionDetails>;

export function sessionEntries(source: InventorySource, scope: StudioSidebarV1Scope = STUDIO_SIDEBAR_ALL): SessionEntry[] {
  const rows = source.model.inventory?.(scope) ?? source.inventory?.() ?? [...source.model.rows, ...source.model.terminalRows];
  const unique = new Map<string, SessionRow>();
  const memberships = new Map<string, string[]>();
  for (const space of source.scopes.Spaces) {
    for (const tab of space.tabs ?? []) {
      for (const row of tab.rows) {
        const key = rowIdentity(row);
        const names = memberships.get(key);
        if (names && !names.includes(space.label)) names.push(space.label);
        else if (!names && memberships.size < SIDEBAR_ROW_CAP) memberships.set(key, [space.label]);
      }
    }
  }
  for (const row of rows) {
    if (row.type !== "session" && row.type !== "chat") continue;
    const key = rowIdentity(row);
    const previous = unique.get(key);
    if (!previous && unique.size >= SIDEBAR_ROW_CAP) continue;
    // The agent projection can point to the same runnable Herdr tab as a plain session row.
    if (!previous || (previous.type === "session" && row.type === "session" &&
        (previous.inert && !row.inert || !previous.session.agent && Boolean(row.session.agent) && !row.inert))) unique.set(key, row);
  }
  return Array.from(unique, ([key, row]) => sessionDetails(source, row, memberships.get(key)));
}

export function filterSessions(entries: readonly SessionEntry[], filters: {
  view?: View; query?: string; status?: string; computerId?: string; exclude?: readonly string[];
}) {
  const words = filters.query?.trim().toLowerCase().split(/\s+/) ?? [];
  return entries.filter(entry =>
    (!filters.view || filters.view === "All sessions" || entry.kind === filters.view) &&
    (!filters.status || filters.status === entry.status) &&
    (!filters.computerId || filters.computerId === (entry.row.type === "session" ? entry.row.computerId : entry.row.chat.computerId ?? entry.row.chat.ref?.computerId)) &&
    !filters.exclude?.includes(entry.row.key) &&
    words.every(word => entry.index.includes(word)));
}

export function browseSessions(entries: readonly SessionEntry[], filters: {
  view: View; query: string; status: string; group: Group; sort: Sort;
}) {
  const rank = (a: SessionStatus, b: SessionStatus) => statuses.indexOf(a) - statuses.indexOf(b);
  const rows = filterSessions(entries, filters).sort((a, b) => filters.sort === "A–Z"
    ? a.title.localeCompare(b.title)
    : (filters.sort === "Priority" ? rank(a.status, b.status) : b.updated - a.updated));
  // Groups are bounded by the inventory cap; retain the prototype's group ordering.
  const groups = new Map<string, SessionEntry[]>();
  for (const row of rows) {
    const labels: Record<Group, string> = {
      Status: row.status, Project: row.project ?? "No project", Computer: row.computer ?? "No computer",
      Harness: row.harness, Account: row.account ?? "No AI account", None: "Sessions", Checkout: row.checkout ?? "No checkout",
    };
    const label = labels[filters.group];
    const group = groups.get(label);
    if (group) group.push(row);
    else groups.set(label, [row]);
  }
  return Array.from(groups, ([label, entries]) => ({ label, entries })).sort((a, b) => filters.group === "Status"
    ? rank(a.label as SessionStatus, b.label as SessionStatus)
    : a.label.localeCompare(b.label));
}
