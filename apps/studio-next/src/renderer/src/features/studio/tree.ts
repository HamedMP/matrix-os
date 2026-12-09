import type { SessionRow } from "@/platform/feature";
import type { StudioComputer } from "@/platform/computers";

export interface ProjectGroup { id: string; name: string; letter: string; meta: string; rows: SessionRow[] }
export interface ComputerGroup { computer: StudioComputer; projects: ProjectGroup[]; loose: SessionRow[] }
export interface SessionTree { computers: ComputerGroup[]; chats: SessionRow[] }

/**
 * Merges every feature's rows into All computers -> computer -> project -> rows (Herdr model).
 * Computers keep inventory order; projects and rows keep first-seen order. Rows on a
 * computer that is not in the inventory are dropped (they cannot be opened).
 */
export function buildSessionTree(computers: readonly StudioComputer[], rows: readonly SessionRow[], only: string | null): SessionTree {
  const groups = new Map<string, ComputerGroup>();
  for (const computer of computers) {
    if (only && computer.slot !== only) continue;
    groups.set(computer.slot, { computer, projects: [], loose: [] });
  }
  const chats: SessionRow[] = [];
  for (const row of rows) {
    if (row.computer === null) { chats.push(row); continue; }
    const group = groups.get(row.computer);
    if (!group) continue;
    if (!row.project) { group.loose.push(row); continue; }
    let project = group.projects.find((candidate) => candidate.id === row.project!.id);
    if (!project) {
      project = { id: row.project.id, name: row.project.name, letter: (row.project.letter ?? row.project.name.charAt(0)).toLowerCase(), meta: row.project.meta ?? "", rows: [] };
      group.projects.push(project);
    }
    project.rows.push(row);
  }
  return { computers: [...groups.values()], chats };
}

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
