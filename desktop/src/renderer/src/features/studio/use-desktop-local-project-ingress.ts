import { useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { FolderOpen } from "lucide-react";
import { StudioProjectIdSchema } from "@matrix-os/contracts/studio";
import {
  registerStudioCommand, studioProjectPageRef, useStudioFolderBrowser,
  type StudioFolderBrowserHost, type StudioProjectPageHost,
} from "@matrix-os/ui/studio";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { activateStudioTab } from "./studio-actions";
import { rememberDesktopProjectCheckout, useDesktopProjectOccurrences } from "./desktop-project-occurrences";
import { useDesktopLocalProjectBrowser } from "./use-desktop-local-project-browser";

export function useDesktopLocalProjectIngress(label: string, available: boolean, selection: string) {
  const controller = useStudioFolderBrowser();
  const receipts = useDesktopProjectOccurrences();
  const accept = useCallback<Parameters<typeof useDesktopLocalProjectBrowser>[0]>(({ title, checkout, authorityKey, authorityCurrent }) => {
    if (!authorityCurrent()) return null;
    const ref = studioProjectPageRef(checkout.projectId);
    if (!ref) return null;
    const before = useTabs.getState();
    const id = before.openTab({ kind: "studio", title: "Project", studioRef: ref });
    const created = !before.tabs.some((tab) => tab.id === id);
    const sameProject = () => {
      const current = useTabs.getState().tabs.find((tab) => tab.id === id)?.studioRef;
      return current?.kind === "builtin" && current.path === ref.path && current.computerId === ref.computerId && current.instance === ref.instance;
    };
    if (useTabs.getState().activeTabId !== id) {
      if (created && sameProject()) useTabs.getState().closeTab(id);
      return null;
    }
    activateStudioTab(id);
    let ownsFocus = true;
    const stop = useTabs.subscribe(({ activeTabId }) => { if (activeTabId !== id) ownsFocus = false; });
    return {
      commit() {
        stop();
        if (sameProject()) rememberDesktopProjectCheckout(id, title, checkout, authorityKey, authorityCurrent);
      },
      rollback() {
        stop();
        if (!sameProject()) return;
        if (created) useTabs.getState().closeTab(id);
        if (!ownsFocus) return;
        const previous = before.activeTabId;
        const current = useTabs.getState();
        if (previous && current.tabs.some((tab) => tab.id === previous)) activateStudioTab(previous);
        else if (!previous && current.activeTabId) current.clearActiveTab(current.activeTabId);
      },
    };
  }, []);
  const { bound, projects, catalog } = useDesktopLocalProjectBrowser(accept);
  const { open, close } = controller;
  const isOpen = controller.request !== null;
  const openFolder = useCallback(() => open({ computerId: "local" }), [open]);
  useLayoutEffect(() => { close(false); }, [close, selection]);
  useLayoutEffect(() => {
    if (!isOpen) return;
    useUi.getState().acquireRendererOverlay();
    return () => useUi.getState().releaseRendererOverlay();
  }, [isOpen]);
  useEffect(() => {
    if (available) return registerStudioCommand({ id: "studio.open-folder", title: "Open folder…", group: "Projects",
      icon: FolderOpen, keywords: ["folder", "project"], run: openFolder });
  }, [available, openFolder]);

  const browserHost = useMemo<StudioFolderBrowserHost>(() => ({
    computers: bound ? [{ computerId: "local", name: label, availability: "ready" }] : [],
    bindingFor: (id) => id === "local" && bound?.current() ? bound.browser : null,
  }), [bound, label]);
  const receiptFor = useCallback((id: string) => {
    const receipt = receipts.get(id);
    return bound?.catalog.key === receipt?.authorityKey && receipt?.authorityCurrent() && !receipt.lifetime.signal.aborted
      ? receipt : null;
  }, [bound, receipts]);
  const projectHost = useMemo<StudioProjectPageHost>(() => ({
    catalog,
    computerFor: (id) => id === "local" && bound?.current() ? { name: label } : null,
    checkoutForTab: (id) => receiptFor(id)?.occurrence ?? null,
    cloneBindingFor: () => null,
    openCheckout: bound?.openCheckout,
  }), [bound, catalog, label, receiptFor]);

  const openKnownProject = (id: string) => {
    const projectId = StudioProjectIdSchema.safeParse(id);
    if (!bound?.current() || !projectId.success || !projects.some((project) => project.projectId === projectId.data)) return;
    const ref = studioProjectPageRef(projectId.data);
    if (ref) activateStudioTab(useTabs.getState().openTab({ kind: "studio", title: "Project", studioRef: ref }));
  };

  return { controller, browserHost, projectHost, isOpen, projects, openKnownProject,
    openFolder: available ? openFolder : undefined, titleForTab: (id: string) => receiptFor(id)?.title };
}
