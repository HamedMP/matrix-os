import { FileDiff, GitBranch } from "lucide-react";
import { createElement } from "react";
import { defineFeature, type ShellContext, type StatusItem } from "@/platform/feature";
import { Icon } from "@matrix-os/studio-ui";
import { useTerminals } from "@/features/terminals/store";
import { ChangesPanel } from "./ChangesPanel";
import { CHANGES_PANEL, openSourceControl } from "./open";
import { refreshRepos, resolveRepo, tabProject, useActiveRepo, useRepos } from "./repos";
import { SourceControlSurface } from "./SourceControlSurface";
import { useChangesCount, useRepoEntry } from "./use-repo";
import { fixtureActive } from "@/platform/launch";
import { FIXTURE_REPO } from "./fixture";

/**
 * Source control (Phase 1 · Verify in Studio): the Changes right panel (83.7 / 3h.1 column), the Source
 * control diff tab (3h.1) with line comments batched to agents (3h.4), and the branch in the status bar.
 * Data: `/api/studio/source-control/*` on the project's computer; `?fixture=figma` draws Figma (dev only).
 */
function useBranchItem(): StatusItem | null {
  const { repo } = useActiveRepo();
  const entry = useRepoEntry(repo);
  const branch = entry?.status?.branch ?? entry?.meta?.branch ?? null;
  // The Studio fixture draws Figma's branch item already; this one is the live branch.
  if (!repo || !branch || fixtureActive("figma")) return null;
  const count = entry?.status?.files.length ?? 0;
  return {
    icon: createElement(Icon, { icon: GitBranch, size: 12 }),
    label: branch,
    title: `${repo.name} · ${count ? `${count} changed ${count === 1 ? "file" : "files"}` : "no changes"}`,
    onClick: (ctx) => ctx.toggleRightPanel(CHANGES_PANEL),
  };
}

/** "Changes" with the changed-file count, for the right panel's icon badge. */
export function useChangesBadge(): number | null {
  const { repo } = useActiveRepo();
  return useChangesCount(repo);
}

function pickRepoForCommand(ctx: ShellContext, computers: readonly string[]) {
  if (fixtureActive("figma")) return FIXTURE_REPO;
  const state = useRepos.getState();
  const hint = tabProject(ctx.activeTab, useTerminals.getState().facts);
  return resolveRepo(hint, state.byComputer, state.pick, computers.length ? computers : ["primary"], ctx.activeTab?.id ?? null);
}

export default defineFeature({
  id: "source-control",
  surfaces: {
    "source-control": { icon: FileDiff, component: SourceControlSurface },
  },
  rightPanels: [{ id: CHANGES_PANEL, title: "Changes", component: ChangesPanel, icon: GitBranch, order: 20, useCount: useChangesBadge }],
  statusItems: [{ id: "source-control.branch", side: "left", order: 30, useItem: useBranchItem }],
  commands: [
    {
      id: "source-control.changes", title: "Show changes", group: "Source control", keys: "mod+shift+g", icon: GitBranch,
      run: (ctx) => ctx.toggleRightPanel(CHANGES_PANEL),
    },
    {
      id: "source-control.open", title: "Open source control", group: "Source control", icon: FileDiff,
      run: async (ctx) => {
        const slots = ctx.computers.map((computer) => computer.slot).filter((slot) => slot !== "this-mac");
        await Promise.all((slots.length ? slots : ["primary"]).map((slot) => refreshRepos(ctx.client, slot)));
        const repo = pickRepoForCommand(ctx, slots);
        if (repo) openSourceControl(repo);
        else ctx.notify({ tone: "info", title: "Add a project first", body: "Source control shows a project’s changes." });
      },
    },
  ],
  newTab: [
    {
      id: "source-control.new-tab", label: "Source control", icon: GitBranch, order: 60,
      run: async (ctx, computer) => {
        await refreshRepos(ctx.client, computer);
        const repo = fixtureActive("figma") ? FIXTURE_REPO : resolveRepo(null, useRepos.getState().byComputer, useRepos.getState().pick, [computer], null);
        if (repo) openSourceControl(repo);
        else ctx.notify({ tone: "info", title: "No projects on this computer", body: "Add a project to see its changes." });
      },
    },
  ],
});
