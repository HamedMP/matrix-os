import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { STUDIO_LOCAL_COMPUTER_ID, StudioProjectCheckoutError, type StudioCheckoutRef, type StudioProjectHome } from "@matrix-os/contracts/studio";
import type { StudioProjectPageHost } from "@matrix-os/ui/studio";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { createDesktopProjectPageHost } from "./desktop-project-page-host";

type Project = { projectId: string; title: string };
type Foreground = string | { rowKey: string } | null;
interface Options {
  deviceId?: string;
  computerName: string;
  scopeKey: string;
  selectedComputerId: string;
  foreground: Foreground;
  readForeground?(): Foreground;
  readFocusedPane?(): string | null;
  openProject(project: Project): boolean;
  onAcceptedHome(checkout: StudioCheckoutRef, home: StudioProjectHome): Promise<void>;
}

export function projectFocusedPane(tabId: string | null | undefined): string | null {
  const tree = tabId ? useStudioPaneTrees.getState().trees[tabId]?.tab : undefined;
  const pane = tree && leaves(tree.root).find(({ id }) => id === tree.focus);
  return pane ? JSON.stringify([pane.id, pane.terminal]) : null;
}

/** A local picker and Project catalog owned by the current installation profile. */
export function useNativeProjectIngress({ deviceId, computerName, scopeKey, selectedComputerId, foreground, readForeground, readFocusedPane, openProject, onAcceptedHome }: Options) {
  const authGeneration = useConnection((state) => state.authGeneration);
  const [authority, setAuthority] = useState<{ deviceId: string; authGeneration: number; signal: AbortSignal }>();
  const [catalogRevision, setCatalogRevision] = useState(0);
  const pending = useRef(false);
  const view = useRef<{ scopeKey: string; selectedComputerId: string; foreground: Foreground } | null>(null);

  useLayoutEffect(() => {
    if (!deviceId) return;
    const controller = new AbortController();
    setAuthority({ deviceId, authGeneration, signal: controller.signal });
    return () => controller.abort();
  }, [deviceId, authGeneration]);
  useLayoutEffect(() => {
    view.current = { scopeKey, selectedComputerId, foreground };
    return () => { view.current = null; };
  }, [scopeKey, selectedComputerId, foreground]);

  const binding = authority?.deviceId === deviceId && authority?.authGeneration === authGeneration ? authority : undefined;
  // Re-read the visible Project after the producer acknowledges the first open.
  const host = useMemo<StudioProjectPageHost>(() => {
    const computerFor: StudioProjectPageHost["computerFor"] = (id) => id === STUDIO_LOCAL_COMPUTER_ID ? { name: computerName } : null;
    if (!binding) return { catalog: null, computerFor, cloneBindingFor: () => null };
    return createDesktopProjectPageHost({
      computerFor,
      targetFor: () => null,
      catalog: {
        key: `local:${binding.deviceId}:${binding.authGeneration}`,
        signal: binding.signal,
        async readProject(projectId, signal) {
          binding.signal.throwIfAborted();
          signal?.throwIfAborted();
          const reply = await invoke("studio:project-checkout-read", { projectId });
          binding.signal.throwIfAborted();
          signal?.throwIfAborted();
          if (reply.status === "error") throw new StudioProjectCheckoutError(reply.code);
          if (reply.result.projectId !== projectId) throw new StudioProjectCheckoutError("wrong_target");
          return reply.result;
        },
      },
    });
  }, [binding, computerName, catalogRevision]);

  const catalog = host.catalog;
  const pick = () => {
    if (!binding || !catalog) { toast.error("Couldn't open a folder on This computer. Try again."); return; }
    const origin = view.current;
    const focusedPane = readFocusedPane?.();
    const authorityCurrent = () => !binding.signal.aborted && useConnection.getState().authGeneration === binding.authGeneration;
    const current = () => authorityCurrent() && view.current === origin && origin?.scopeKey === scopeKey && origin.selectedComputerId === selectedComputerId
      && origin.foreground === foreground && (!readForeground || readForeground() === foreground)
      && readFocusedPane?.() === focusedPane;
    if (pending.current || !current()) return;
    pending.current = true;
    if (selectedComputerId !== "all" && selectedComputerId !== STUDIO_LOCAL_COMPUTER_ID) {
      toast.info("Opening a folder on This computer.");
    }
    void (async () => {
      let opened = false;
      try {
        const picked = await invoke("studio:pick-local-project-folder", {});
        if (!current() || picked.status === "cancelled") return;
        if (picked.status !== "selected" || picked.path === "") { toast.error("Choose an existing checkout folder on This computer."); return; }
        const reply = await invoke("studio:project-checkout-resolve", { computerId: STUDIO_LOCAL_COMPUTER_ID, path: picked.path });
        if (!current()) return;
        if (reply.status !== "ok" || reply.result.computerId !== STUDIO_LOCAL_COMPUTER_ID) {
          toast.error("This folder could not be opened as a Project.");
          return;
        }
        const { projectId, checkoutId, computerId, path } = reply.result;
        const project = await catalog.readProject(projectId);
        if (!current()) return;
        const target = project.targets.find((item) => item.computerId === computerId)?.state;
        const sameRef = (item: StudioCheckoutRef) => item.projectId === projectId && item.checkoutId === checkoutId && item.computerId === computerId;
        if (target?.status !== "ready" || !target.checkouts.some(sameRef) || !project.checkouts.some((item) => sameRef(item) && item.path === path)) {
          toast.error("This checkout is unavailable.");
          return;
        }
        opened = openProject({ projectId, title: project.name });
        if (!opened || !authorityCurrent()) return;
        const ref = { projectId, checkoutId, computerId };
        const accepted = await invoke("studio:project-checkout-opened", ref);
        if (!authorityCurrent()) return;
        if (accepted.status !== "ok" || accepted.result.projectId !== projectId) {
          toast.error("Couldn't save this Project's home.");
          return;
        }
        setCatalogRevision((revision) => revision + 1);
        await onAcceptedHome(ref, accepted.result);
      } catch (error: unknown) {
        console.warn("[studio-projects] Open failed", error instanceof Error ? error.name : "UnknownError");
        if (opened ? authorityCurrent() : current()) toast.error("Couldn't open that Project.");
      } finally { pending.current = false; }
    })();
  };
  return { host, pick };
}
