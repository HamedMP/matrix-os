import { z } from "zod/v4";
import { TerminalThemeIdSchema } from "@matrix-os/contracts/terminal-themes";
import { buildCurrentComputer, sidebarLiveFolder, terminalDisplayLabel, terminalDisplayName, terminalFolderNow, type ProjectLike, type SessionSummaryLike, type SidebarTerminalSource, type TreeComputer } from "@matrix-os/ui/studio/model";

// Read leniently: a newer gateway may add fields; a malformed workspace or tab is skipped, never fatal.
const TabSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(512),
  status: z.string().max(32),
  incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional().catch(undefined),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  accessScope: z.string().max(32).optional(),
  uiState: z.object({
    pinned: z.boolean().optional(),
    themeOverrideId: TerminalThemeIdSchema.optional().catch(undefined),
  }).optional(),
  updatedAt: z.string().max(64).optional(),
  agent: z.object({ providerId: z.string().max(80) }).optional(),
  /** Start folder, relative to home ("projects/<slug>/repo"); "" is home. */
  cwd: z.string().max(1024).optional().catch(undefined),
  /** WS-1 live cwd (`?cwd=live`): where it is now, bound to an incarnation; null = cleared, malformed = unknown. */
  currentFolder: z.object({
    cwd: z.string().max(1024),
    updatedAt: z.string().max(64),
    incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/),
  }).nullable().optional().catch(undefined),
  /** WS-1: the program's exit code once it ended; null = ended without one, malformed = unknown. */
  exitCode: z.number().int().nullable().optional().catch(undefined),
});
const WorkspaceSchema = z.object({
  id: z.string().min(1).max(128),
  projectId: z.string().min(1).max(160).optional(),
  tabs: z.array(z.unknown()).max(10_000),
});
const WorkspacesSchema = z.object({ workspaces: z.array(z.unknown()).max(1_000) });

/** A sidebar terminal plus the revision a rename must name (`PATCH …/tabs/:tabId` `baseRevision`). */
export type WebTerminalSession = SessionSummaryLike & { savedTabName?: string; revision?: number; cwd?: string; themeOverrideId?: string };

export function webTerminalPaneName(terminalRef: string, facts: { tabName?: string | null; cwd?: string | null; agentSessionTitle?: string | null }): string {
  return terminalDisplayName({ ...facts, paneId: terminalRef });
}

export function webTerminalTitleOf(
  listed: ReadonlyMap<string, WebTerminalSession>,
  live: ReadonlyMap<string, SessionSummaryLike>,
  imported: ReadonlyMap<string, Pick<SidebarTerminalSource, "herdrTab" | "cwd">>,
  projected?: ReadonlyMap<string, SidebarTerminalSource>,
) {
  return (terminalRef: string | undefined, paneCwd?: string): string | null => {
    if (!terminalRef) return null;
    const session = listed.get(terminalRef);
    const adopted = imported.get(terminalRef);
    const observed = projected?.get(terminalRef);
    return webTerminalPaneName(terminalRef, {
      tabName: observed?.workspaceTab ? observed.workspaceTab.tabName
        : terminalDisplayLabel(session?.savedTabName ?? session?.title) ?? adopted?.herdrTab,
      agentSessionTitle: observed?.agentSessionTitle,
      cwd: observed?.currentFolder ?? terminalFolderNow(live.get(terminalRef) ?? session) ?? adopted?.cwd ?? paneCwd,
    });
  };
}

/** `GET /api/terminal/workspaces` → one summary per terminal tab; `name` is the canonical `workspaceId:tabId`. */
export function webTerminalSessions(body: unknown): WebTerminalSession[] {
  const parsed = WorkspacesSchema.safeParse(body);
  if (!parsed.success) return [];
  const sessions: WebTerminalSession[] = [];
  for (const raw of parsed.data.workspaces) {
    const workspace = WorkspaceSchema.safeParse(raw);
    if (!workspace.success) continue;
    for (const rawTab of workspace.data.tabs) {
      const tab = TabSchema.safeParse(rawTab);
      // A Chat-owned tab opens through its Chat, not as a Studio terminal.
      if (!tab.success || tab.data.accessScope === "chat") continue;
      const status = tab.data.status === "exited" ? "exited" : tab.data.status === "failed" || tab.data.status === "unavailable" ? "degraded" : "active";
      const cwd = sidebarLiveFolder(tab.data.incarnation, tab.data.currentFolder) ?? tab.data.cwd;
      const name = `${workspace.data.id}:${tab.data.id}`;
      sessions.push({
        name,
        title: webTerminalPaneName(name, { tabName: tab.data.name, cwd }),
        savedTabName: tab.data.name,
        incarnation: tab.data.incarnation,
        ...(tab.data.uiState?.pinned !== undefined ? { pinned: tab.data.uiState.pinned } : {}),
        ...(tab.data.uiState?.themeOverrideId !== undefined ? { themeOverrideId: tab.data.uiState.themeOverrideId } : {}),
        status,
        // A live shell is idle until an agent reports work; agent status arrives with WS-1's events.
        ...(status === "active" ? { visualStatus: "idle" as const } : {}),
        ...(workspace.data.projectId ? { projectId: workspace.data.projectId } : {}),
        ...(tab.data.agent ? { agent: tab.data.agent.providerId } : {}),
        ...(tab.data.updatedAt ? { updatedAt: tab.data.updatedAt } : {}),
        ...(tab.data.revision !== undefined ? { revision: tab.data.revision } : {}),
        ...(tab.data.cwd !== undefined ? { cwd: tab.data.cwd } : {}),
        ...(tab.data.currentFolder !== undefined ? { currentFolder: tab.data.currentFolder } : {}),
        ...(tab.data.exitCode !== undefined ? { exitCode: tab.data.exitCode } : {}),
      });
    }
  }
  return sessions;
}

export interface WebStudioComputerInput {
  id: string;
  label: string;
  connected: boolean;
  sessions: readonly SessionSummaryLike[];
  projects: readonly ProjectLike[];
  now: number;
}

/** This computer in the Web sidebar: its real terminals grouped by project (Figma 3b.13), the same model Electron uses. */
export function webStudioComputer(input: WebStudioComputerInput): TreeComputer {
  return buildCurrentComputer({
    id: input.id, label: input.label, kind: "matrix", connection: input.connected ? "connected" : "offline",
    projects: input.projects, sessions: input.sessions, now: input.now,
  });
}

const ProjectsSchema = z.object({
  projects: z.array(z.object({ id: z.string().max(160).optional(), slug: z.string().min(1).max(160), name: z.string().min(1).max(200), defaultBranch: z.string().max(200).optional(), archivedAt: z.string().max(64).nullish(), localPath: z.string().min(1).max(1024).optional() }).passthrough()).max(1_000),
});

/** Projects for grouping (`GET /api/workspace/projects`); a malformed body groups nothing. */
export function webProjects(body: unknown): ProjectLike[] {
  const parsed = ProjectsSchema.safeParse(body);
  if (!parsed.success) return [];
  return parsed.data.projects.map((p) => ({ slug: p.slug, name: p.name, ...(p.id ? { id: p.id } : {}), ...(p.defaultBranch ? { defaultBranch: p.defaultBranch } : {}), ...(p.archivedAt ? { archivedAt: p.archivedAt } : {}), ...(p.localPath ? { localPath: p.localPath } : {}) }));
}
