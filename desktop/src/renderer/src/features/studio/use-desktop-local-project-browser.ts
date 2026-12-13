import { useLayoutEffect, useMemo, useState } from "react";
import {
  matchStudioProjectCheckout, parseStudioListFoldersResult, StudioProjectCheckoutError,
  type StudioCheckoutRef, type StudioProjectCatalog,
} from "@matrix-os/contracts/studio";
import type { StudioFolderBrowserBinding, StudioProjectPageCatalog } from "@matrix-os/ui/studio";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { retireLocalProjectReceipts } from "./desktop-project-occurrences";

type LocalProjectAcceptance = {
  checkout: StudioCheckoutRef;
  title: string;
  authorityKey: string;
  authorityCurrent(): boolean;
};

function installationViewer({ status, userId, platformHost, authGeneration }: ReturnType<typeof useConnection.getState>) {
  return status === "signed-in" && userId ? JSON.stringify([userId, platformHost, authGeneration]) : null;
}

function bindLocalProjectBrowser(owner: string, deviceId: string, lifetime: AbortSignal,
  accept: (project: LocalProjectAcceptance) => (() => void) | null, refresh: () => void) {
  const key = JSON.stringify(["local", owner, deviceId]);
  const authorityCurrent = () => installationViewer(useConnection.getState()) === owner;
  const current = () => !lifetime.aborted && authorityCurrent();
  function requireCurrent(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!current()) throw new StudioProjectCheckoutError("wrong_target");
  }
  const readProject: StudioProjectPageCatalog["readProject"] = async (projectId, signal = lifetime) => {
    requireCurrent(signal);
    const read = await invoke("studio:project-checkout-read", { projectId });
    requireCurrent(signal);
    if (read.status !== "ok") throw new StudioProjectCheckoutError(read.code);
    if (read.result.projectId !== projectId) throw new StudioProjectCheckoutError("wrong_target");
    return read.result;
  };
  const listProjects = async (): Promise<StudioProjectCatalog["projects"]> => {
    requireCurrent(lifetime);
    const listed = await invoke("studio:project-checkout-list", {});
    requireCurrent(lifetime);
    if (listed.status !== "ok") throw new StudioProjectCheckoutError(listed.code);
    return listed.result.projects.filter(({ homeComputerId }) => homeComputerId === "local");
  };
  const catalog: StudioProjectPageCatalog = { key, signal: lifetime, readProject };
  const browser: StudioFolderBrowserBinding = {
    key, signal: lifetime,
    async listFolders(request, signal = lifetime) {
      if (request.computerId !== "local" || signal.aborted || !current()) return { status: "error", code: "target_changed" };
      const reply = await invoke("studio:list-folders", { ...request, computerId: "local" });
      if (signal.aborted || !current()) return { status: "error", code: "target_changed" };
      return parseStudioListFoldersResult(request, reply) ?? { status: "error", code: "unavailable" };
    },
    async openProject(path, signal) {
      const origin = useTabs.getState().activeTabId;
      const navigation = new AbortController();
      const stop = useTabs.subscribe(({ activeTabId }) => { if (activeTabId !== origin) navigation.abort(); });
      const scope = AbortSignal.any([signal, lifetime, navigation.signal]);
      try {
        requireCurrent(scope);
        const resolved = await invoke("studio:project-checkout-resolve", { computerId: "local", path });
        requireCurrent(scope);
        if (resolved.status !== "ok") throw new StudioProjectCheckoutError(resolved.code);
        const project = await readProject(resolved.result.projectId, scope);
        const checkout = matchStudioProjectCheckout("local", resolved.result, project);
        if (!checkout) throw new StudioProjectCheckoutError("wrong_target");
        const installation = await invoke("studio:device-id", {});
        requireCurrent(scope);
        if (installation.deviceId !== deviceId) throw new StudioProjectCheckoutError("wrong_target");
        const { projectId, checkoutId, computerId } = checkout;
        const ref = { projectId, checkoutId, computerId };
        stop();
        const publish = accept({ checkout: ref, title: project.name, authorityKey: key, authorityCurrent });
        if (!publish) throw new StudioProjectCheckoutError("wrong_target");
        // The tab has accepted the exact checkout. Only now can Local record Home.
        const opened = await invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId: "local" });
        requireCurrent(lifetime);
        if (opened.status !== "ok") throw new StudioProjectCheckoutError(opened.code);
        if (opened.result.projectId !== projectId || opened.result.homeComputerId !== "local") {
          throw new StudioProjectCheckoutError("wrong_target");
        }
        refresh();
        requireCurrent(scope);
        publish();
        return { status: "opened" };
      } catch (error: unknown) {
        if (scope.aborted || !current() || error instanceof StudioProjectCheckoutError && error.code === "wrong_target") {
          return { status: "error", code: "target_changed" };
        }
        if (error instanceof StudioProjectCheckoutError && error.code === "forbidden") return { status: "error", code: "forbidden" };
        if (!(error instanceof StudioProjectCheckoutError)) {
          console.warn("[studio] Local Project open unavailable", error instanceof Error ? error.name : "UnknownError");
        }
        return { status: "error", code: "register_failed" };
      } finally { stop(); }
    },
  };
  return { owner, current, browser, catalog, listProjects };
}

const emptyProjects: StudioProjectCatalog["projects"] = [];

export function useDesktopLocalProjectBrowser(accept: (project: LocalProjectAcceptance) => (() => void) | null) {
  const owner = useConnection(installationViewer);
  const [binding, setBinding] = useState<ReturnType<typeof bindLocalProjectBrowser> | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [inventory, setInventory] = useState<{ key: string; projects: StudioProjectCatalog["projects"] } | null>(null);

  useLayoutEffect(() => {
    if (!owner) return;
    const lifetime = new AbortController();
    const stop = useConnection.subscribe((state) => {
      if (installationViewer(state) !== owner) lifetime.abort();
    });
    void invoke("studio:device-id", {}).then(({ deviceId }) => {
      if (lifetime.signal.aborted) return;
      const next = bindLocalProjectBrowser(owner, deviceId, lifetime.signal, accept, () => setRefresh((value) => value + 1));
      retireLocalProjectReceipts(next.catalog.key);
      setBinding(next);
    }).catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.warn("[studio] Local profile unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { stop(); lifetime.abort(); };
  }, [accept, owner]);

  const bound = binding?.owner === owner && binding.current() ? binding : null;
  useLayoutEffect(() => {
    if (!bound) return;
    let active = true;
    void bound.listProjects().then((projects) => {
      if (active && bound.current()) setInventory({ key: bound.catalog.key, projects });
    }).catch((error: unknown) => {
      if (active && bound.current()) console.warn("[studio] Local Project list unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, [bound, refresh]);

  const projects = bound && inventory?.key === bound.catalog.key ? inventory.projects : emptyProjects;
  // A settled Home write also refreshes the mounted Project page's catalog.
  const catalog = useMemo(() => bound && { ...bound.catalog, refresh }, [bound, refresh]);
  return { bound, projects, catalog };
}
