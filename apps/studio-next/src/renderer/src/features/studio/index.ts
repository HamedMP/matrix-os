import { Bell, FolderPlus, Gauge, GitBranch, Layers, Plug } from "lucide-react";
import { createElement } from "react";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { registry } from "@/platform/registry";
import { runCommand } from "@/shell/commands";
import { fixtureActive } from "@/platform/launch";
import { Icon, Spinner } from "@matrix-os/studio-ui";
import { FIXTURE_STATUS, useFixtureRows } from "./fixtures";
import { StudioHome } from "./Home";
import { AddProjectDialog, openAddProject } from "./AddProject";
import { OptionASidebar } from "./sidebar/SidebarA";
import { ScopeSurface, ScopeTabLead } from "./sidebar/ScopeSurface";
import { SCOPE_KIND } from "./sidebar/actions";
import { downloadStudioSpacesExport } from "./sidebar/export-spaces";
import { useSidebarConfig } from "./sidebar/config";
import { countStatuses } from "./tree";
import { useAllSessionRows } from "./use-sessions";
import { useComputerFilter } from "@/shell/computer-filter";

/**
 * Studio: the home destination. Owns the "all computers" sidebar tree that the
 * terminals and chat features fill through their `sessions` sources, and the empty state.
 */
const icon = (glyph: typeof Bell, className: string) => createElement(Icon, { icon: glyph, size: 12, className });

/** "4 working" / "2 need you" open Agents · Running, where every one of them is a card. */
function openRunning(ctx: ShellContext): void {
  const command = registry.commands.find((candidate) => candidate.id === "agents.running");
  if (command) runCommand(command, ctx);
}

export default defineFeature({
  id: "studio",
  rail: { label: "Studio", icon: Layers, order: 10 },
  // Figma 95.16 option A (Hamed 13:4x): spaces & projects, then the selected space's tree.
  sidebar: OptionASidebar,
  home: StudioHome,
  sessions: { id: "studio-figma-fixture", useRows: useFixtureRows },
  overlays: [AddProjectDialog],
  surfaces: { [SCOPE_KIND]: { icon: Layers, component: ScopeSurface, tabLead: ScopeTabLead } },
  commands: [
    {
      id: "studio.export-spaces", title: "Export Studio Spaces…", group: "Studio",
      run: (ctx) => {
        if (!downloadStudioSpacesExport()) ctx.notify({ tone: "info", title: "No saved Spaces available to export" });
      },
    },
    ...(["space", "computer", "project", "folder"] as const).map((groupBy) => ({
      id: `sidebar.group-by-${groupBy}`, title: `Group sidebar by ${groupBy}`, group: "View",
      run: () => { useSidebarConfig.getState().patch({ groupBy }); },
    })),
    {
      id: "project.add", title: "Add project…", group: "Projects",
      run: (ctx) => openAddProject(ctx.activeTab?.computer ?? useComputerFilter.getState().slot),
    },
  ],
  newTab: [{ id: "studio.add-project", label: "Add project…", icon: FolderPlus, order: 80, run: (_ctx, computer) => openAddProject(computer) }],
  statusItems: [
    {
      id: "studio.branch", side: "left", order: 10,
      useItem: () => (fixtureActive("figma") ? { icon: icon(GitBranch, "text-text-muted"), label: FIXTURE_STATUS.branch, title: "Branch of the active session" } : null),
    },
    {
      id: "studio.working", side: "right", order: 10,
      useItem: () => {
        const rows = useAllSessionRows();
        const working = fixtureActive("figma") ? FIXTURE_STATUS.working : countStatuses(rows).working;
        return working ? { icon: createElement(Spinner, { size: 12 }), label: `${working} working`, title: "Open Agents · Running", onClick: openRunning } : null;
      },
    },
    {
      id: "studio.needs-you", side: "right", order: 20,
      useItem: () => {
        const rows = useAllSessionRows();
        const needsYou = fixtureActive("figma") ? FIXTURE_STATUS.needsYou : countStatuses(rows).needsYou;
        return needsYou ? { icon: icon(Bell, "text-status-needs-you"), label: `${needsYou} need you`, title: "Open Agents · Running", onClick: openRunning } : null;
      },
    },
    { id: "studio.ports", side: "right", order: 30, useItem: () => (fixtureActive("figma") ? { icon: icon(Plug, "text-text-muted"), label: FIXTURE_STATUS.ports } : null) },
    { id: "studio.spend", side: "right", order: 40, useItem: () => (fixtureActive("figma") ? { icon: icon(Gauge, "text-text-muted"), label: FIXTURE_STATUS.spend } : null) },
  ],
});
