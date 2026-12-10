import { useWorkspace } from "@/platform/workspace";
import { repoKey, useSourceControl } from "./store";
import type { RepoRef } from "./types";

/** The shell's well-known id for Changes in the right panel strip (order 20, count badge). */
export const CHANGES_PANEL = "source-control";

/** Opens (or focuses) the repo's Source control tab (3h.1) with the Changes column beside it. */
export function openSourceControl(repo: RepoRef, path?: string): void {
  if (path) useSourceControl.getState().select(repoKey(repo), path);
  useWorkspace.getState().openTab({
    id: `source-control-${repo.computer}-${repo.slug}`,
    kind: "source-control",
    title: `${repo.name} · changes`,
    computer: repo.computer,
    params: { slug: repo.slug, name: repo.name },
  });
  useWorkspace.getState().showRightPanel(CHANGES_PANEL);
}
