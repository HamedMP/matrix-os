import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { matchStudioProjectCheckout, parseStudioListFoldersResult, STUDIO_LOCAL_COMPUTER_ID, StudioComputerIdSchema, StudioProjectCheckoutError, type StudioCheckoutRef, type StudioComputerId, type StudioFolderListPort, type StudioProjectHome } from "@matrix-os/contracts/studio";
import {
  registerStudioCommand, useStudioFolderBrowser, type StudioFolderBrowserBinding,
  type StudioFolderBrowserHost, type StudioFolderBrowserInitialContext, type StudioProjectPageHost,
} from "@matrix-os/ui/studio";
import type { SidebarComputerSource } from "@matrix-os/ui/studio/model";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
import type { LocalMachine } from "../../../../shared/local-terminals";
import type { SavedSshFolderBinding } from "../../../../shared/local-folder-listing-ipc";
import type { StudioSavedSshProjectBinding } from "../../../../shared/project-checkout-ipc";
import type { DesktopHostedFolderBrowser } from "../../lib/desktop-hosted-folder-browser";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { localSessionName } from "../terminal-window/use-local-terminals";
import { createDesktopProjectPageHost } from "./desktop-project-page-host";
import type { AcceptedProjectCheckout, DesktopProjectOpen } from "./desktop-project-checkout-occurrences";

type Foreground = string | { rowKey: string } | null;
const EMPTY_SSH_BINDINGS: readonly SavedSshFolderBinding[] = [];
interface Options {
  deviceId?: string;
  computerName: string;
  computers: readonly Pick<SidebarComputerSource, "id" | "label" | "connection">[];
  machines: readonly LocalMachine[];
  hosted?: DesktopHostedFolderBrowser | null;
  scopeKey: string;
  selectedComputerId: string;
  focusedComputerId?: string;
  foreground: Foreground;
  readForeground?(): Foreground;
  readFocusedPane?(): string | null;
  openProject(project: DesktopProjectOpen): boolean;
  onAcceptedHome(checkout: StudioCheckoutRef, home: StudioProjectHome): Promise<void>;
}

export function projectFocusedPane(tabId: string | null | undefined): string | null {
  const tree = tabId ? useStudioPaneTrees.getState().trees[tabId]?.tab : undefined;
  const pane = tree && leaves(tree.root).find(({ id }) => id === tree.focus);
  return pane ? JSON.stringify([pane.id, pane.terminal]) : null;
}

export function useDesktopOpenFolderCommand(open: () => void): void {
  const run = useEffectEvent(open);
  useEffect(() => registerStudioCommand({
    id: "studio.open-folder", title: "Open folder…", group: "Navigate", icon: FolderOpen,
    keywords: ["folder", "browse", "project"], run: () => run(),
  }), []);
}

/** One Studio folder browser and the local Project catalog for the current installation. */
export function useNativeProjectIngress({ deviceId, computerName, computers, machines, hosted, scopeKey, selectedComputerId, focusedComputerId, foreground, readForeground, readFocusedPane, openProject, onAcceptedHome }: Options) {
  const authGeneration = useConnection((state) => state.authGeneration);
  const [authority, setAuthority] = useState<{ deviceId: string; authGeneration: number; signal: AbortSignal }>();
  const [catalogRevision, setCatalogRevision] = useState(0);
  const controller = useStudioFolderBrowser();
  const [inventory, setInventory] = useState<{ dialog: AbortSignal; profile: AbortSignal; bindings: readonly SavedSshFolderBinding[] }>();
  const [inventoryRevision, refreshInventory] = useState(0);
  const view = useRef<AbortController | null>(null);
  const session = useRef<{ lifetime: AbortController; current(): boolean } | null>(null);

  useLayoutEffect(() => {
    if (!deviceId) return;
    const controller = new AbortController();
    setAuthority({ deviceId, authGeneration, signal: controller.signal });
    return () => controller.abort();
  }, [deviceId, authGeneration]);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    view.current = lifetime;
    return () => { lifetime.abort(); view.current = null; };
  }, [authGeneration, scopeKey, selectedComputerId, foreground]);
  useLayoutEffect(() => useStudioPaneTrees.subscribe(() => {
    const active = session.current;
    if (active && !active.current()) active.lifetime.abort();
  }), []);

  const binding = authority?.deviceId === deviceId && authority?.authGeneration === authGeneration ? authority : undefined;
  const dialog = controller.request?.signal;
  const hasSavedMachines = machines.some(({ temporary }) => !temporary);
  useEffect(() => {
    if (!dialog || !binding || !hasSavedMachines) return;
    let active = true;
    const current = () => active && !dialog.aborted && !binding.signal.aborted;
    void invoke("studio:ssh-folder-inventory", {}).then((result) => {
      if (current()) setInventory({ dialog, profile: binding.signal, bindings: result.status === "ok" ? result.bindings : [] });
    }).catch((error: unknown) => {
      if (current()) console.warn("[studio-folders] Saved SSH inventory unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, [dialog, binding, hasSavedMachines, inventoryRevision]);
  const sshBindings = inventory?.dialog === dialog && inventory?.profile === binding?.signal ? inventory?.bindings ?? EMPTY_SSH_BINDINGS : EMPTY_SSH_BINDINGS;
  const liveSshBindings = useRef(sshBindings);
  useLayoutEffect(() => { liveSshBindings.current = sshBindings; }, [sshBindings]);
  // Re-read the visible Project after the producer acknowledges the first open.
  const host = useMemo<StudioProjectPageHost>(() => {
    const computerFor: StudioProjectPageHost["computerFor"] = (id) => {
      if (id === STUDIO_LOCAL_COMPUTER_ID) return { name: computerName };
      return id.startsWith("ssh:") ? { name: id.slice(4) } : null;
    };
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
  const open = (initial?: StudioFolderBrowserInitialContext) => {
    const origin = view.current;
    if (!origin || origin.signal.aborted) return;
    controller.close(false);
    session.current?.lifetime.abort();
    const lifetime = new AbortController();
    const focusedPane = readFocusedPane?.();
    const current = () => !lifetime.signal.aborted && !origin.signal.aborted && !initial?.signal?.aborted
      && useConnection.getState().authGeneration === authGeneration
      && (!readForeground || readForeground() === foreground) && readFocusedPane?.() === focusedPane;
    if (!current()) return;
    session.current = { lifetime, current };
    const selection = StudioComputerIdSchema.safeParse(selectedComputerId === "all" ? focusedComputerId : selectedComputerId);
    controller.open({
      ...initial, computerId: initial?.computerId ?? (selection.success ? selection.data : undefined),
      signal: AbortSignal.any([origin.signal, lifetime.signal, ...(initial?.signal ? [initial.signal] : [])]),
    });
  };

  const authorityCurrent = () => Boolean(binding && !binding.signal.aborted && useConnection.getState().authGeneration === binding.authGeneration);
  const requestCurrent = (signal?: AbortSignal, targetCurrent: () => boolean = () => true) => {
    const origin = session.current;
    return () => authorityCurrent() && session.current === origin && origin?.current() === true && !signal?.aborted && targetCurrent();
  };
  const listNative = (id: StudioComputerId, targetCurrent?: () => boolean, bindingId?: string): StudioFolderListPort["listFolders"] =>
    async (request, signal) => {
      const current = requestCurrent(signal, targetCurrent);
      if (request.computerId !== id || !current()) return { status: "error", code: "target_changed" };
      try {
        const reply = await invoke("studio:list-folders", { ...request, ...(bindingId ? { bindingId } : {}) });
        if (!current()) return { status: "error", code: "target_changed" };
        return parseStudioListFoldersResult(request, reply) ?? { status: "error", code: "unavailable" };
      } catch (error: unknown) {
        console.warn("[studio-folders] Native listing unavailable", error instanceof Error ? error.name : "UnknownError");
        return { status: "error", code: current() ? "unavailable" : "target_changed" };
      }
    };
  const projectOpener = (target: StudioComputerId, expectedBinding?: StudioSavedSshProjectBinding, isTargetCurrent?: () => boolean): NonNullable<StudioFolderBrowserBinding["openProject"]> =>
    async (path, signal) => {
      const current = requestCurrent(signal, isTargetCurrent);
      if (!binding || !current()) return { status: "error", code: "target_changed" };
      let opened = false;
      const lease = expectedBinding ? { expectedBinding } : {};
      try {
        if (!path) return { status: "error", code: "invalid_path" };
        const reply = await invoke("studio:project-checkout-resolve", { computerId: target, path, ...lease });
        if (!current()) return { status: "error", code: "target_changed" };
        if (reply.status === "error") return { status: "error", code: reply.code === "wrong_target" ? "target_changed" : "unavailable" };
        if (reply.result.computerId !== target) return { status: "error", code: "target_changed" };
        const { projectId, checkoutId, computerId } = reply.result;
        const read = await invoke("studio:project-checkout-read", { projectId, ...lease });
        if (!current()) return { status: "error", code: "target_changed" };
        if (read.status === "error") return { status: "error", code: read.code === "wrong_target" ? "target_changed" : "unavailable" };
        const checkout = matchStudioProjectCheckout(target, reply.result, read.result);
        if (!checkout) return { status: "error", code: "target_changed" };
        const launchTerminal: AcceptedProjectCheckout["launchTerminal"] = target === STUDIO_LOCAL_COMPUTER_ID && checkout.path.startsWith("/")
          ? async (observer, _lifetime, isActive) => {
            const assertCurrent = () => {
              observer.throwIfAborted();
              if (!authorityCurrent() || !isActive()) throw new StudioProjectCheckoutError("wrong_target");
            };
            const requireCheckout = async () => {
              assertCurrent();
              const latest = await invoke("studio:project-checkout-read", { projectId });
              assertCurrent();
              if (latest.status !== "ok" || !matchStudioProjectCheckout(target, checkout, latest.result)) {
                throw new StudioProjectCheckoutError("wrong_target");
              }
            };
            await requireCheckout();
            const folder = await invoke("deeplink:resolve-open-folder", { path: checkout.path });
            assertCurrent();
            if (folder.path !== path) throw new StudioProjectCheckoutError("wrong_target");
            // The folder may still resolve to the same path after the original checkout was replaced.
            await requireCheckout();
            assertCurrent();
            const terminal = await invoke("local-terminal:create", { cols: 100, rows: 30, folder: path });
            assertCurrent();
            if (terminal.status !== "ready" || terminal.id.includes("/")) throw new StudioProjectCheckoutError("unavailable");
            return localSessionName(terminal.id);
          } : undefined;
        opened = openProject({ projectId, title: read.result.name, accepted: { checkout, authority: binding.signal, launchTerminal } });
        if (!opened || !authorityCurrent() || isTargetCurrent?.() === false) return { status: "error", code: "target_changed" };
        const ref = { projectId, checkoutId, computerId };
        const accepted = await invoke("studio:project-checkout-opened", { ...ref, ...lease });
        if (authorityCurrent() && accepted.status === "ok" && accepted.result.projectId === projectId) {
          setCatalogRevision((revision) => revision + 1);
          await onAcceptedHome(ref, accepted.result);
        } else if (authorityCurrent()) {
          toast.error("Couldn't save this Project's home.");
        }
        return { status: "opened" };
      } catch (error: unknown) {
        console.warn("[studio-projects] Open failed", error instanceof Error ? error.name : "UnknownError");
        if (opened && authorityCurrent()) toast.error("Couldn't save this Project's home.");
        return opened ? { status: "opened" } : { status: "error", code: current() ? "unavailable" : "target_changed" };
      }
    };
  const local: StudioFolderBrowserBinding | null = binding && catalog && !/^win/i.test(navigator.platform) ? {
    key: catalog.key,
    signal: binding.signal,
    listFolders: listNative(STUDIO_LOCAL_COMPUTER_ID),
    async normalizeAbsolutePath(path, signal) {
      const current = requestCurrent(signal);
      if (!current()) return null;
      const result = await invoke("deeplink:resolve-open-folder", { path });
      return current() ? result.path : null;
    },
    openProject: projectOpener(STUDIO_LOCAL_COMPUTER_ID),
  } : null;

  const bindingFor = (id: StudioComputerId): StudioFolderBrowserBinding | null => {
    if (id === STUDIO_LOCAL_COMPUTER_ID) return local;
    if (hosted?.computerId === id && hosted.current()) return hosted.browser;
    if (!binding || !id.startsWith("ssh:")) return null;
    const proof = sshBindings.find(({ computerId }) => computerId === id);
    if (!proof) return null;
    const retained = () => liveSshBindings.current.some(({ computerId, bindingId }) => computerId === id && bindingId === proof.bindingId);
    const key = JSON.stringify([binding.deviceId, binding.authGeneration, id, proof.bindingId]);
    return {
      key, signal: binding.signal,
      async listFolders() { return { status: "error", code: "target_changed" }; },
      onChoose() {
        const lifetime = new AbortController();
        const signal = AbortSignal.any([binding.signal, lifetime.signal, ...(dialog ? [dialog] : [])]);
        const current = requestCurrent(signal, retained);
        const list = listNative(id, current, proof.bindingId);
        const open = projectOpener(id, proof, retained);
        const retire = (reply: { status: string; code?: string }, observer?: AbortSignal) => {
          if (!current() || observer?.aborted || reply.status !== "error" || reply.code !== "target_changed") return;
          lifetime.abort();
          setInventory(undefined);
          refreshInventory((revision) => revision + 1);
        };
        return { key, signal,
          async listFolders(request, observer) {
            const reply = await list(request, observer);
            retire(reply, observer);
            return reply;
          },
          async openProject(path, observer) {
            const reply = await open(path, observer);
            retire(reply, observer);
            return reply;
          },
        };
      },
    };
  };
  const browserHost: StudioFolderBrowserHost = {
    computers: [
      ...computers.flatMap((computer) => {
        const id = StudioComputerIdSchema.safeParse(computer.id);
        if (!id.success || sshBindings.some(({ computerId }) => computerId === id.data)) return [];
        const machine = machines.find(({ name }) => id.data === `ssh:${name}`);
        return [{ computerId: id.data, name: computer.label,
          availability: bindingFor(id.data) ? "ready" as const : machine?.state === "needs_login" ? "ssh_auth_required" as const
            : computer.connection === "offline" ? "offline" as const : "unavailable" as const }];
      }),
      // The alias and its proof come from the same authoritative Main observation.
      ...sshBindings.map(({ computerId }) => ({ computerId, name: computerId.slice(4), availability: "ready" as const })),
    ],
    bindingFor,
  };
  const browseFolders = (computerId: string, path: string) => {
    const id = StudioComputerIdSchema.safeParse(computerId);
    if (id.success) open({ computerId: id.data, path });
  };
  return { host, controller, browserHost, open, browseFolders };
}
