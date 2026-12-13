import { useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { FolderOpen } from "lucide-react";
import {
  registerStudioCommand, studioProjectPageRef, useStudioFolderBrowser,
  type StudioFolderBrowserHost, type StudioProjectPageHost,
} from "@matrix-os/ui/studio";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { activateStudioTab } from "./studio-actions";
import { useDesktopHostedProjectBrowser, type AcceptHostedProject } from "./use-desktop-hosted-project-browser";
import { rememberDesktopProjectCheckout, useDesktopProjectOccurrences } from "./desktop-project-occurrences";

export function useDesktopProjectIngress(label: string, available: boolean) {
  const controller = useStudioFolderBrowser();
  const receipts = useDesktopProjectOccurrences();
  const accept = useCallback<AcceptHostedProject>(({ title, checkout, authorityKey, authorityCurrent }) => {
    if (!authorityCurrent()) return false;
    const ref = studioProjectPageRef(checkout.projectId, checkout.computerId);
    if (!ref) return false;
    // Classic Desktop and Canvas also render this shared tab title.
    const id = useTabs.getState().openTab({ kind: "studio", title: "Project", studioRef: ref });
    rememberDesktopProjectCheckout(id, title, checkout, authorityKey, authorityCurrent);
    activateStudioTab(id);
    return true;
  }, []);

  const hosted = useDesktopHostedProjectBrowser(accept);
  const { open } = controller;
  const openFolder = useCallback(() => open(), [open]);
  const isOpen = controller.request !== null;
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
    computers: hosted ? [{ computerId: hosted.computerId, name: label, availability: "ready" }] : [],
    bindingFor: (id) => hosted?.computerId === id && hosted.current() ? hosted.browser : null,
  }), [hosted, label]);
  const receiptFor = useCallback((id: string) => {
    const receipt = receipts.get(id);
    return hosted && receipt?.authorityKey === hosted.catalog.key && receipt.authorityCurrent() && !receipt.lifetime.signal.aborted
      ? receipt : null;
  }, [hosted, receipts]);
  const projectHost = useMemo<StudioProjectPageHost>(() => ({
    catalog: hosted?.catalog ?? null,
    computerFor: (id) => hosted?.computerId === id && hosted.current() ? { name: label } : null,
    checkoutForTab: (id) => receiptFor(id)?.occurrence ?? null,
    cloneBindingFor: () => null,
  }), [hosted, label, receiptFor]);

  return { controller, browserHost, projectHost, isOpen, openFolder: available ? openFolder : undefined,
    titleForTab: (id: string) => receiptFor(id)?.title };
}
