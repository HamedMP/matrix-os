import { useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { FolderOpen } from "lucide-react";
import {
  registerStudioCommand, useStudioFolderBrowser, type StudioFolderBrowserHost,
} from "@matrix-os/ui/studio";
import { useUi } from "../../stores/ui";
import { useDesktopLocalProjectIngress } from "./use-desktop-local-project-ingress";
import { useDesktopProjectIngress } from "./use-desktop-project-ingress";

export function useDesktopProjectPicker({ computerId, label, localLabel, selection, signedIn }: {
  computerId: string; label: string; localLabel: string; selection: string; signedIn: boolean;
}) {
  const local = useDesktopLocalProjectIngress(localLabel);
  const hosted = useDesktopProjectIngress(label);
  const controller = useStudioFolderBrowser();
  const { open, close } = controller;
  const isOpen = controller.request !== null;

  // A single picker owns focus and overlay state. Its ports remain bound to their own computers.
  const browserHost = useMemo<StudioFolderBrowserHost>(() => ({
    computers: [...local.browserHost.computers, ...hosted.browserHost.computers],
    bindingFor: (id) => (id === "local" ? local.browserHost : hosted.browserHost).bindingFor(id),
  }), [hosted.browserHost, local.browserHost]);
  const openFolder = useCallback(() => {
    open(selection === "local" || selection === computerId ? { computerId: selection } : {});
  }, [computerId, open, selection]);
  const openLocalFolder = useCallback(() => open({ requiredComputerId: "local" }), [open]);
  const openHostedFolder = useCallback(() => open({ requiredComputerId: computerId }), [computerId, open]);

  useLayoutEffect(() => { close(false); }, [close, selection]);
  useLayoutEffect(() => {
    if (!isOpen) return;
    useUi.getState().acquireRendererOverlay();
    return () => useUi.getState().releaseRendererOverlay();
  }, [isOpen]);
  useEffect(() => {
    if (!signedIn) return;
    return registerStudioCommand({
      id: "studio.open-folder", title: "Open folder…", group: "Projects",
      icon: FolderOpen, keywords: ["folder", "project"], run: openFolder,
    });
  }, [openFolder, signedIn]);

  return {
    browserHost, controller, isOpen, local, hosted,
    openFolder: signedIn ? openFolder : undefined,
    openLocalFolder: signedIn ? openLocalFolder : undefined,
    openHostedFolder: signedIn ? openHostedFolder : undefined,
  };
}
