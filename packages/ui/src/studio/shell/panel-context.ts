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

/** A project's folder on one computer, or null when that computer's projects are unknown. */
export type ProjectPathLookup = (computerId: string, projectId: string) => string | null;

export interface ComputerProjects {
  computerId: string;
  projects: ReadonlyArray<{ slug: string; id?: string; localPath?: string }>;
}

/**
 * Project folders keyed by computer: a project id is looked up on its own computer only, so two computers
 * with the same project id (or the same folder) never answer for each other. Matches by slug or id.
 */
export function projectPathsByComputer(entries: readonly ComputerProjects[]): ProjectPathLookup {
  const byComputer = new Map<string, Map<string, string>>();
  for (const entry of entries) {
    const paths = new Map<string, string>();
    for (const project of entry.projects) {
      if (!project.localPath) continue;
      paths.set(project.slug, project.localPath);
      if (project.id) paths.set(project.id, project.localPath);
    }
    byComputer.set(entry.computerId, paths);
  }
  return (computerId, projectId) => byComputer.get(computerId)?.get(projectId) ?? null;
}

/** The part of the context a right-panel tab built outside the registry reads (WS-9's Files, Search, Preview). */
export interface RightPanelContextView {
  computerId: string | null;
  projectPath: string | null;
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
    activeTab: scope.activeTab,
    openFile: (path, at) => openFile(scope.computerId, path, at),
  };
}
