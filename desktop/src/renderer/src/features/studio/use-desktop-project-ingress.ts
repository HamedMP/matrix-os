import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderOpen } from "lucide-react";
import type { StudioCheckoutRef } from "@matrix-os/contracts/studio";
import {
  registerStudioCommand, studioProjectPageRef, useStudioFolderBrowser,
  type StudioFolderBrowserHost, type StudioProjectCheckoutOccurrence, type StudioProjectPageHost,
} from "@matrix-os/ui/studio";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { activateStudioTab } from "./studio-actions";
import { useDesktopHostedProjectBrowser } from "./use-desktop-hosted-project-browser";

interface ProjectOccurrence {
  occurrence: StudioProjectCheckoutOccurrence;
  lifetime: AbortController;
}
const MAX_OPEN_CHECKOUT_RECEIPTS = 24;

export function useDesktopProjectIngress(label: string, tabs: readonly { id: string }[], available: boolean) {
  const controller = useStudioFolderBrowser();
  const live = useRef(new Map<string, ProjectOccurrence>());
  const [receipts, setReceipts] = useState<ReadonlyMap<string, ProjectOccurrence>>(() => new Map());

  const accept = useCallback(({ title, checkout, authority }: {
    title: string; checkout: StudioCheckoutRef; authority: AbortSignal;
  }) => {
    if (authority.aborted) return false;
    const ref = studioProjectPageRef(checkout.projectId, checkout.computerId);
    if (!ref) return false;
    const id = useTabs.getState().openTab({ kind: "studio", title, studioRef: ref });
    const receipts = live.current;
    receipts.get(id)?.lifetime.abort();
    receipts.delete(id);
    if (receipts.size >= MAX_OPEN_CHECKOUT_RECEIPTS) {
      const oldest = receipts.keys().next().value!;
      receipts.get(oldest)?.lifetime.abort();
      receipts.delete(oldest);
    }
    const lifetime = new AbortController();
    receipts.set(id, { lifetime, occurrence: { checkout, signal: AbortSignal.any([authority, lifetime.signal]) } });
    setReceipts(new Map(receipts));
    activateStudioTab(id);
    return true;
  }, []);

  useLayoutEffect(() => {
    const receipts = live.current;
    return () => {
      for (const receipt of receipts.values()) receipt.lifetime.abort();
      receipts.clear();
    };
  }, []);
  useLayoutEffect(() => {
    let changed = false;
    for (const [id, receipt] of live.current) {
      if (tabs.some((tab) => tab.id === id)) continue;
      receipt.lifetime.abort();
      live.current.delete(id);
      changed = true;
    }
    if (changed) setReceipts(new Map(live.current));
  }, [tabs]);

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
  const projectHost = useMemo<StudioProjectPageHost>(() => ({
    catalog: hosted?.catalog ?? null,
    computerFor: (id) => hosted?.computerId === id && hosted.current() ? { name: label } : null,
    checkoutForTab: (id) => receipts.get(id)?.occurrence ?? null,
    cloneBindingFor: () => null,
  }), [hosted, label, receipts]);

  return { controller, browserHost, projectHost, isOpen, openFolder: available ? openFolder : undefined };
}
