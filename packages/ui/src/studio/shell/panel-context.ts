import { createElement, type ComponentType } from "react";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import type { RightPanelContext, RightPanelTab } from "../registry/registries.js";

/**
 * The computer and project the active tab belongs to (D22): the tab's own, never the host's connected
 * computer. `activeTab`, when set, is on `computerId`, so a panel never sees two different computers.
 */
export interface ActiveTabScope {
  computerId: string;
  projectId: string | null;
  activeTab: StudioTabRef | null;
}

export interface ProjectIdentity { id: string | null; slug: string }

/**
 * A project's folder on one computer, or null when that computer's projects are unknown. `project` names the
 * project itself (id and slug), also for a project with no folder on record.
 */
export interface ProjectPathLookup {
  (computerId: string, projectId: string): string | null;
  project?: (computerId: string, projectId: string) => ProjectIdentity | null;
}

export interface ComputerProjects {
  computerId: string;
  projects: ReadonlyArray<{ slug: string; id?: string; localPath?: string }>;
}

/**
 * Project folders keyed by computer: a project id is looked up on its own computer only, so two computers
 * with the same project id (or the same folder) never answer for each other. Matches by slug or id.
 */
export function projectPathsByComputer(entries: readonly ComputerProjects[]): ProjectPathLookup {
  const byComputer = new Map<string, Map<string, { identity: ProjectIdentity; path: string | null }>>();
  for (const entry of entries) {
    const projects = new Map<string, { identity: ProjectIdentity; path: string | null }>();
    for (const project of entry.projects) {
      const record = { identity: { id: project.id ?? null, slug: project.slug }, path: project.localPath || null };
      projects.set(project.slug, record);
      if (project.id) projects.set(project.id, record);
    }
    byComputer.set(entry.computerId, projects);
  }
  const find = (computerId: string, projectId: string) => byComputer.get(computerId)?.get(projectId) ?? null;
  return Object.assign((computerId: string, projectId: string) => find(computerId, projectId)?.path ?? null, {
    project: (computerId: string, projectId: string) => find(computerId, projectId)?.identity ?? null,
  });
}

/** The part of the context a right-panel tab built outside the registry reads (WS-9's Files, Search, Preview). */
export interface RightPanelContextView {
  computerId: string | null;
  projectPath: string | null;
  project?: ProjectIdentity | null;
  openFile(path: string, options?: { line?: number }): void;
}

/** A right-panel tab whose component takes `RightPanelContextView`, registered as a registry tab. */
export function rightPanelTabFrom(tab: Omit<RightPanelTab, "component"> & { component: ComponentType<{ context: RightPanelContextView }> }): RightPanelTab {
  const View = tab.component;
  return { ...tab, component: ({ context }) => createElement(View, { context }) };
}

/** The right panel's context for the active tab; Open File opens on that tab's computer. */
export function rightPanelContextFor(
  scope: ActiveTabScope,
  projectPathOf: ProjectPathLookup,
  openFile: (computerId: string, path: string, at?: { line: number; column?: number }) => void,
): RightPanelContext {
  return {
    computerId: scope.computerId,
    projectPath: scope.projectId === null ? null : projectPathOf(scope.computerId, scope.projectId),
    project: scope.projectId === null ? null : projectPathOf.project?.(scope.computerId, scope.projectId) ?? null,
    activeTab: scope.activeTab,
    openFile: (path, at) => openFile(scope.computerId, path, at),
  };
}
