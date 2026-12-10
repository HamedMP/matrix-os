import { openFolderPage } from "@matrix-os/ui/studio";
import { toast } from "sonner";
import type { OpenFolderDeepLink } from "../../../../shared/open-folder-deep-link-ipc";
import { invoke, onEvent } from "../../lib/operator";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useTabs } from "../../stores/tabs";
import { activateStudioTab } from "./studio-actions";

export function openDesktopFolderTab(target: { computerId: string; path: string }): void {
  openFolderPage(target);
  const active = useTabs.getState().activeTabId;
  if (active) activateStudioTab(active);
}

/** Deliver a cold-start or live CLI link once. A newer event wins while the old path is being verified. */
export function wireDesktopOpenFolderLinks(): () => void {
  let active = true;
  let revision = 0;
  const open = async (link: OpenFolderDeepLink) => {
    const request = ++revision;
    if (link.kind === "invalid") {
      toast.error("Choose an existing folder on This computer.");
      return;
    }
    try {
      const { path } = await invoke("deeplink:resolve-open-folder", { path: link.path });
      if (!active || request !== revision) return;
      if (path === null) {
        toast.error("That folder isn't in This computer's files.");
        return;
      }
      useStudioShell.getState().setView("studio");
      openDesktopFolderTab({ computerId: link.computerId, path });
    } catch (error: unknown) {
      console.warn("[open-folder] folder link failed", error instanceof Error ? error.name : "UnknownError");
      if (active && request === revision) toast.error("Couldn't open that folder. Try again.");
    }
  };
  const dispose = onEvent("deeplink:open-folder", (link) => { if (active) void open(link); });
  void invoke("deeplink:take-open-folder", {}).then(({ link }) => {
    if (active && revision === 0 && link) void open(link);
  }).catch((error: unknown) => {
    console.warn("[open-folder] pending link unavailable", error instanceof Error ? error.name : "UnknownError");
  });
  return () => { active = false; dispose(); };
}
