import type { SidebarComputerSource } from "./sidebar-model.js";

/**
 * Live folders (WS-1 live cwd contract; requests/sidebar-option-a.md "Live cwd"): where a terminal is NOW, for folder
 * grouping (Project lens, Then by: Folder) and folder names only. Display only: nothing here writes, and the launch cwd
 * stays the fallback and the recovery folder. Folders are home-relative; "" is home. Pure.
 */

/** A gateway tab's `currentFolder` fact (`{ cwd, updatedAt, incarnation }`), or a native one without an incarnation. */
export interface SidebarLiveFolderFact {
  cwd: string;
  incarnation?: string;
  updatedAt?: string;
}

/** A canonical home-relative folder ("" = home): no root, no "." or ".." or empty part, no control characters. */
export function safeLiveFolder(cwd: unknown): string | null {
  if (typeof cwd !== "string" || cwd.length > 1_024) return null;
  if (cwd === "") return "";
  if (cwd.startsWith("/") || /[\u0000-\u001f\u007f-\u009f\\]/u.test(cwd)) return null;
  return cwd.split("/").every((part) => part !== "" && part !== "." && part !== "..") ? cwd : null;
}

/**
 * The folder a listed gateway tab is in now: the fact's cwd only when its incarnation matches the listed tab's (a
 * replaced or restarted terminal's folder is not this one's). Null when unknown.
 */
export function sidebarLiveFolder(incarnation: string | undefined, fact: SidebarLiveFolderFact | null | undefined): string | null {
  if (!fact || !incarnation || fact.incarnation !== incarnation) return null;
  return safeLiveFolder(fact.cwd);
}

interface EventTabLike { ref: { workspaceId: string; tabId: string }; currentFolder?: SidebarLiveFolderFact | null }

/**
 * Where a listed gateway terminal is now, for its pane header: the live folder bound to its incarnation, else its launch
 * folder ("" = home); null when neither is known. Display only.
 */
export function terminalFolderNow(session: { cwd?: string; incarnation?: string; currentFolder?: SidebarLiveFolderFact | null } | null | undefined): string | null {
  if (!session) return null;
  return sidebarLiveFolder(session.incarnation, session.currentFolder) ?? session.cwd ?? null;
}

/** An exact-incarnation cwd replaces the listed fact. An explicit clear falls back to the launch folder. */
export function withEventFolders<T extends { name: string; incarnation?: string; currentFolder?: SidebarLiveFolderFact | null }>(
  sessions: T[],
  tabs: Readonly<Record<string, EventTabLike>>,
): T[] {
  const folders = new Map<string, SidebarLiveFolderFact | null>();
  for (const tab of Object.values(tabs)) {
    if (tab.currentFolder === undefined) continue;
    folders.set(`${tab.ref.workspaceId}:${tab.ref.tabId}`, tab.currentFolder);
  }
  if (folders.size === 0) return sessions;
  let changed = false;
  const next = sessions.map((session) => {
    const currentFolder = folders.get(session.name);
    if (currentFolder === undefined || currentFolder === session.currentFolder
      || (currentFolder !== null && sidebarLiveFolder(session.incarnation, currentFolder) === null)) return session;
    changed = true;
    return { ...session, currentFolder };
  });
  return changed ? next : sessions;
}

/**
 * Electron This Computer: native local-terminal facts carry `currentFolder { cwd, updatedAt }` relative to This
 * Computer's home, keyed by native address. Matched by address only (no gateway incarnation), and only for This
 * Computer (`local`): an SSH machine's path is never read through This Computer's home.
 */
export function withNativeFolders(
  computer: SidebarComputerSource,
  facts: readonly { id: string; currentFolder?: { cwd: string } | null }[],
): SidebarComputerSource {
  if (computer.id !== "local") return computer;
  const byAddress = new Map<string, string | null>();
  for (const fact of facts) {
    if (fact.id.includes("/")) continue;
    byAddress.set(fact.id, fact.currentFolder ? safeLiveFolder(fact.currentFolder.cwd) : null);
  }
  return { ...computer, terminals: computer.terminals.map((terminal) => ({ ...terminal, currentFolder: byAddress.get(terminal.id) ?? null })) };
}

/**
 * Projects' home-relative root folders from their absolute `localPath`s: the home prefix is learned from a project
 * terminal launched at its project's root (`localPath` = `<home>/<cwd>`); a relative `localPath` is already
 * home-relative. A project whose folder cannot be derived gets none (grouping falls back to its projectId).
 */
export function projectHomeFolders(
  projects: readonly { slug: string; id?: string; localPath?: string }[],
  sessions: readonly { projectId?: string; project?: string; cwd?: string }[],
): Map<string, string> {
  let home: string | null = null;
  const bySlug = new Map(projects.map((project) => [project.slug, project]));
  const byId = new Map(projects.flatMap((project) => (project.id ? [[project.id, project] as const] : [])));
  for (const session of sessions) {
    if (home !== null) break;
    const project = (session.projectId && (bySlug.get(session.projectId) ?? byId.get(session.projectId))) || (session.project ? bySlug.get(session.project) : undefined);
    const cwd = safeLiveFolder(session.cwd);
    const path = project?.localPath?.replace(/\/+$/, "");
    if (!path?.startsWith("/") || !cwd) continue;
    if (path.endsWith(`/${cwd}`)) home = path.slice(0, -cwd.length - 1);
  }
  const out = new Map<string, string>();
  for (const project of projects) {
    const path = project.localPath?.replace(/\/+$/, "");
    if (!path) continue;
    let folder: string | null = null;
    if (!path.startsWith("/")) folder = safeLiveFolder(path);
    else if (home !== null && path === home) folder = "";
    else if (home !== null && path.startsWith(`${home}/`)) folder = safeLiveFolder(path.slice(home.length + 1));
    if (folder !== null) out.set(project.slug, folder);
  }
  return out;
}
