import type { SessionRow } from "@/platform/feature";
import type { StudioComputer } from "@/platform/computers";

/** Kind groups under a computer or project, in this order (Hamed 23:1x: Terminals, Chats, Agents). */
export type SessionKind = "terminals" | "chats" | "agents";
export const KIND_ORDER: readonly SessionKind[] = ["terminals", "chats", "agents"];
export const KIND_LABEL: Record<SessionKind, string> = { terminals: "Terminals", chats: "Chats", agents: "Agents" };

export interface KindGroup { kind: SessionKind; rows: SessionRow[] }
export interface ProjectGroup {
  /** `${computer}:${projectId}`: the same id terminal rows carry. */
  id: string;
  name: string;
  letter: string;
  meta: string;
  /** The computer's project, when it is in the gateway list (Add-project, new terminal in it). */
  project?: { id: string; slug: string; cwd: string };
  kinds: KindGroup[];
}
export interface ComputerGroup { computer: StudioComputer; projects: ProjectGroup[]; loose: KindGroup[] }
export interface SessionTree { computers: ComputerGroup[]; chats: SessionRow[] }

export interface TreeRow { row: SessionRow; kind: SessionKind }
export interface TreeProject { id: string; name: string; slug: string; cwd: string; branch?: string }

function addToKinds(kinds: KindGroup[], kind: SessionKind, row: SessionRow): void {
  let group = kinds.find((candidate) => candidate.kind === kind);
  if (!group) {
    group = { kind, rows: [] };
    kinds.push(group);
    kinds.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  }
  group.rows.push(row);
}

/**
 * Merges every feature's rows into All computers -> computer -> project -> kind -> rows (Herdr model).
 * Computers keep inventory order. Each computer lists its known projects first (gateway order, even
 * with no sessions yet), then projects only rows name. Rows on a computer that is not in the
 * inventory are dropped (they cannot be opened); computer-less rows go to Chats.
 */
export function buildSessionTree(
  computers: readonly StudioComputer[],
  rows: readonly TreeRow[],
  only: string | null,
  projects: Readonly<Record<string, readonly TreeProject[]>> = {},
): SessionTree {
  const groups = new Map<string, ComputerGroup>();
  for (const computer of computers) {
    if (only && computer.slot !== only) continue;
    const known = (projects[computer.slot] ?? []).map((project): ProjectGroup => ({
      id: `${computer.slot}:${project.id}`, name: project.name, letter: project.name.charAt(0).toLowerCase(), meta: project.branch ?? "",
      project: { id: project.id, slug: project.slug, cwd: project.cwd }, kinds: [],
    }));
    groups.set(computer.slot, { computer, projects: known, loose: [] });
  }
  const chats: SessionRow[] = [];
  for (const { row, kind } of rows) {
    if (row.computer === null) { chats.push(row); continue; }
    const group = groups.get(row.computer);
    if (!group) continue;
    if (!row.project) { addToKinds(group.loose, kind, row); continue; }
    const id = row.project.id.startsWith(`${row.computer}:`) ? row.project.id : `${row.computer}:${row.project.id}`;
    let project = group.projects.find((candidate) => candidate.id === id);
    if (!project) {
      // An offline computer's list never arrives (it isn't followed), so it can't be "loading".
      const name = displayName(row.project.name, projects[row.computer] !== undefined || group.computer.health === "offline");
      const letter = name === row.project.name ? (row.project.letter ?? name.charAt(0)) : name.charAt(0);
      project = { id, name, letter: letter.toLowerCase(), meta: row.project.meta ?? "", kinds: [] };
      group.projects.push(project);
    } else if (!project.meta && row.project.meta) project.meta = row.project.meta;
    addToKinds(project.kinds, kind, row);
  }
  return { computers: [...groups.values()], chats };
}

/** A gateway project id ("proj_b1b5661e-…"), which a terminal row carries until the project list names it. */
const RAW_PROJECT_ID = /^proj_[0-9a-f-]{8,}$/i;

/**
 * The name a row-only project shows. Terminal rows know only their project's id; until the
 * computer's project list arrives that id reads "Loading project…", and if the list has no such
 * project (archived or removed) "Unknown project". Never the raw id.
 */
function displayName(name: string, listLoaded: boolean): string {
  if (!RAW_PROJECT_ID.test(name)) return name;
  return listLoaded ? "Unknown project" : "Loading project…";
}

/**
 * Figma 3f.4: rows on a computer that is offline read "Offline" with the hollow glyph (their last
 * state is not live any more). Rows elsewhere are returned as they are.
 */
export function markOffline<T extends { row: SessionRow }>(entries: readonly T[], computers: readonly StudioComputer[]): T[] {
  const offline = new Set(computers.filter((computer) => computer.health === "offline").map((computer) => computer.slot));
  if (offline.size === 0) return [...entries];
  return entries.map((entry) => (entry.row.computer !== null && offline.has(entry.row.computer)
    ? { ...entry, row: { ...entry.row, status: "offline", meta: "Offline", metaTone: "faint" } }
    : entry));
}

/** Row count of a project or computer (the collapsed group's meta). */
export const rowCount = (kinds: readonly KindGroup[]): number => kinds.reduce((sum, group) => sum + group.rows.length, 0);

/** Counts for the status bar and the "N running" metas. */
export function countStatuses(rows: readonly SessionRow[]): { working: number; needsYou: number; running: number } {
  let working = 0;
  let needsYou = 0;
  for (const row of rows) {
    if (row.status === "working") working += 1;
    else if (row.status === "needs-you") needsYou += 1;
  }
  return { working, needsYou, running: rows.filter((row) => row.status !== "offline" && row.status !== "failed").length };
}
