import type { StudioStatusKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import type { StudioComputerIconKind } from "../icon-map.js";
import type { TreeComputer, TreeProject, TreeSession } from "./session-tree.js";
import type { SidebarWorkspaceTab } from "./sidebar-forest.js";

/** The fields both hosts' terminal-session summaries share (Electron `ShellSessionSummary`, Web shell). */
export interface SessionSummaryLike {
  /** Stable key used to open the session (Electron: the terminal address). */
  name: string;
  incarnation?: string;
  /** What the user calls it (Electron: `subtitle`); falls back to `name`. */
  title?: string;
  /** Verified workspace identity and saved name, separate from a raw terminal title. */
  workspaceTab?: SidebarWorkspaceTab;
  revision?: number;
  pinned?: boolean;
  projectId?: string;
  project?: string;
  status?: "active" | "exited" | "degraded";
  visualStatus?: "running" | "waiting" | "finished" | "idle";
  agentVisualStatus?: "running" | "waiting" | "finished" | "idle";
  agent?: string;
  updatedAt?: string;
  branch?: string;
  /** Start folder (Web: relative to home, "" is home); the sidebar's Folder grouping reads it. */
  cwd?: string;
  /** WS-1 live folder (`?cwd=live`): where it is now, bound to an incarnation; used only when that matches `incarnation`. */
  currentFolder?: { cwd: string; incarnation?: string; updatedAt?: string } | null;
  /** WS-1: the program's exit code once it ended (an integer), null when it ended without one; absent while unknown. */
  exitCode?: number | null;
}

export interface ProjectLike { id?: string; slug: string; name: string; defaultBranch?: string; archivedAt?: string; /** The project's folder on its computer (right panel context). */ localPath?: string }

/**
 * The status bar's branch for the active tab (Figma section 89 / 3b.14): its terminal's own branch, else the default
 * branch of the tab's project on its computer; nothing for a tab with neither.
 */
export function activeTabBranch({ session, project, projects }: {
  session?: { branch?: string } | null;
  project?: { slug: string } | null;
  projects: readonly ProjectLike[];
}): string | undefined {
  if (session?.branch) return session.branch;
  return project ? projects.find((candidate) => candidate.slug === project.slug)?.defaultBranch : undefined;
}

const VISUAL: Record<NonNullable<SessionSummaryLike["visualStatus"]>, StudioStatusKind> = {
  running: "working",
  waiting: "needs-you",
  finished: "done",
  idle: "idle",
};

/** One status lane per session: live agent status wins, then the session's own status. */
export function sessionStatus(session: SessionSummaryLike): StudioStatusKind {
  if (session.status === "degraded") return "failed";
  const visual = session.agentVisualStatus ?? session.visualStatus;
  if (visual) return VISUAL[visual];
  return session.status === "exited" ? "done" : "idle";
}

/** "2m", "1h", "3d" since the last update; empty when unknown. */
export function relativeAge(iso: string | undefined, now: number): string | undefined {
  if (!iso) return undefined;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return undefined;
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** "Exited with code N" for a program that ended with an exit code (WS-1 sends no reason text). */
export function terminalExitText(exitCode: number | null | undefined): string | undefined {
  return typeof exitCode === "number" && Number.isInteger(exitCode) ? `Exited with code ${exitCode}` : undefined;
}

export function sessionMeta(session: SessionSummaryLike, status: StudioStatusKind, now: number): string | undefined {
  if (status === "needs-you") return "Needs you";
  // A failed or exited terminal names its exit code (accessible name, Inbox subline) when it has one.
  const exited = status === "failed" || session.status === "exited" ? terminalExitText(session.exitCode) : undefined;
  if (exited) return exited;
  if (status === "failed") return "Failed";
  return relativeAge(session.updatedAt, now);
}

export function sessionTitle(session: SessionSummaryLike): string {
  const label = session.title?.trim() || session.name;
  return session.agent ? `${label} · ${session.agent}` : label;
}

export interface CurrentComputerInput {
  id: string;
  label: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  projects: readonly ProjectLike[];
  sessions: readonly SessionSummaryLike[];
  now: number;
  /** Sessions with no project group under this name (Figma uses the home folder). */
  looseLabel?: string;
}

/** Builds the sidebar tree for one computer from today's projects and terminal-session stores. */
export function buildCurrentComputer(input: CurrentComputerInput): TreeComputer {
  const byProject = new Map<string, TreeSession[]>();
  const loose: TreeSession[] = [];
  const projectKeys = new Map<string, string>();
  for (const project of input.projects) {
    if (project.archivedAt) continue;
    projectKeys.set(project.slug, project.slug);
    if (project.id) projectKeys.set(project.id, project.slug);
    byProject.set(project.slug, []);
  }
  for (const session of input.sessions) {
    const status = sessionStatus(session);
    const tree: TreeSession = { id: session.name, incarnation: session.incarnation, title: sessionTitle(session), kind: "terminal", status, meta: sessionMeta(session, status, input.now) };
    const key = (session.projectId && projectKeys.get(session.projectId)) ?? (session.project && projectKeys.get(session.project));
    if (key) byProject.get(key)!.push(tree);
    else loose.push(tree);
  }
  const projects: TreeProject[] = input.projects
    .filter((project) => !project.archivedAt)
    .map((project) => ({ id: project.slug, name: project.name, meta: project.defaultBranch, sessions: byProject.get(project.slug) ?? [] }));
  if (loose.length > 0) projects.push({ id: "__loose__", name: input.looseLabel ?? "Terminals", loose: true, sessions: loose });
  return { id: input.id, label: input.label, kind: input.kind, connection: input.connection, projects };
}
