import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import { createGatewayFolderBrowser, type GatewayFolderOpenResult } from "@matrix-os/client";
import type { MatrixComputer } from "@matrix-os/contracts";
import { displayComputerName, isHomeRelativeFolderPath, StudioComputerIdSchema, StudioProjectCheckoutError, type StudioCheckoutRef, type StudioComputerId } from "@matrix-os/contracts/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { registerStudioCommand, useStudioFolderBrowser, type StudioFolderBrowserBinding, type StudioFolderBrowserComputer,
  type StudioFolderBrowserHost, type TreeComputer } from "@matrix-os/ui/studio";
import { useWebHostedComputerBindingFactory } from "@/components/settings/sections/WebComputerBindingProvider";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { useWindowManager } from "@/hooks/useWindowManager";
import { readWebHostedProject } from "./web-hosted-project-readback";
import { useWebProjectCheckoutOccurrences } from "./web-project-checkout-occurrences";
import { webHostedProjectWindowPath } from "./web-studio-model";

type HostedBindingFactory = NonNullable<ReturnType<typeof useWebHostedComputerBindingFactory>>;
type ComputerCandidate = Pick<TreeComputer, "id" | "label" | "connection">;
type OpenProject = (project: Extract<GatewayFolderOpenResult, { status: "ok" }>, checkout: StudioCheckoutRef, binding: ComputerBinding) => boolean;

function webFolderBrowserComputers(
  account: readonly MatrixComputer[], sidebar: readonly ComputerCandidate[], documentAlias: string,
  document: HostedWebTerminalBinding | null, canBindHosted: boolean,
): StudioFolderBrowserComputer[] {
  const computers = new Map<StudioComputerId, StudioFolderBrowserComputer>();
  for (const computer of account) {
    const computerId = StudioComputerIdSchema.safeParse(`computer:${computer.runtimeSlot}`).data;
    if (!computerId) continue;
    computers.set(computerId, {
      computerId, name: displayComputerName(computer.label),
      availability: computer.availability === "unavailable" ? "offline"
        : canBindHosted && computer.kind !== "preview" && computer.availability === "available" ? "ready" : "unavailable",
    });
  }
  for (const computer of sidebar) {
    const representsDocument = computer.id === documentAlias;
    const parsed = StudioComputerIdSchema.safeParse(representsDocument && document ? document.computerId : computer.id);
    if (!parsed.success || computers.has(parsed.data)) continue;
    computers.set(parsed.data, {
      computerId: parsed.data, name: computer.label,
      availability: computer.connection === "offline" ? "offline" : "unavailable",
    });
  }
  return [...computers.values()];
}

function lazyFolderBinding({ computerId, ownerId, factory, dialog, key, onProjectOpened }: {
  computerId: StudioComputerId; ownerId: string; factory: HostedBindingFactory; dialog: AbortSignal; key: string; onProjectOpened: OpenProject;
}): StudioFolderBrowserBinding {
  const slot = computerId.slice("computer:".length);
  const retired = new AbortController();
  const signal = AbortSignal.any([dialog, retired.signal]);
  let bound: ComputerBinding | null = null;
  let connecting: Promise<ComputerBinding | null> | null = null;

  async function connect(lifetime: AbortSignal): Promise<ComputerBinding | null> {
    if (signal.aborted || lifetime.aborted) return null;
    if (!bound) {
      connecting ??= factory(slot, signal).then((verified) => {
        if (!signal.aborted && verified?.computerId === computerId && verified.target.ownerId === ownerId
          && verified.target.runtimeSlot === slot && !verified.signal.aborted) {
          bound = verified;
          verified.signal.addEventListener("abort", () => retired.abort(), { once: true, signal });
        }
        return bound;
      }).finally(() => { connecting = null; });
      await connecting;
    }
    return !signal.aborted && !lifetime.aborted && bound && !bound.signal.aborted ? bound : null;
  }

  async function gateway(lifetime: AbortSignal) {
    const binding = await connect(lifetime);
    if (!binding) return null;
    const isCurrent = () => !signal.aborted && !lifetime.aborted && !binding.signal.aborted;
    const client = createGatewayFolderBrowser({
      target: { ...binding.target, computerId: `computer:${binding.target.runtimeSlot}` },
      isCurrent,
      request: (path, init) => binding.request(path, init),
    });
    return { binding, client, isCurrent };
  }

  const unavailable = (lifetime: AbortSignal) => signal.aborted || lifetime.aborted || bound?.signal.aborted ? "target_changed" : "unavailable";

  return {
    key, signal,
    async listFolders(input, lifetime = signal) {
      const target = await gateway(lifetime);
      if (!target) return { status: "error", code: unavailable(lifetime) };
      const result = await target.client.listFolders(input, lifetime);
      return target.isCurrent() ? result : { status: "error", code: "target_changed" };
    },
    createFolderFor: (parent) => parent === "" ? null : async ({ computerId: requestedComputer, parentFolder, name, requestId }, lifetime) => {
      if (requestedComputer !== computerId || parentFolder !== parent) return { ok: false, code: "target_changed" };
      const target = await gateway(lifetime);
      if (!target) return { ok: false, code: unavailable(lifetime) };
      const result = await target.client.mkdir({ computerId, path: parent, name, requestId }, lifetime);
      if (!target.isCurrent()) return { ok: false, code: "target_changed" };
      return result.status === "ok" ? { ok: true, folder: result.path } : { ok: false, code: result.code };
    },
    async openProject(path, lifetime) {
      const target = await gateway(lifetime);
      if (!target) return { status: "error", code: unavailable(lifetime) };
      const result = await target.client.openFolder({ computerId, path }, lifetime);
      if (!target.isCurrent()) return { status: "error", code: "target_changed" };
      if (result.status === "error") return result;
      try {
        const project = await readWebHostedProject(target.binding, result, lifetime);
        const checkout = project.checkouts[0];
        if (!target.isCurrent() || !checkout) return { status: "error", code: "target_changed" };
        const { projectId, checkoutId, computerId } = checkout;
        return onProjectOpened(result, { projectId, checkoutId, computerId }, target.binding)
          ? { status: "opened" } : { status: "error", code: "target_changed" };
      } catch (error: unknown) {
        if (!target.isCurrent() || (error instanceof StudioProjectCheckoutError && error.code === "wrong_target")) {
          return { status: "error", code: "target_changed" };
        }
        console.warn("[studio] Project checkout confirmation failed:", error instanceof Error ? error.name : "UnknownError");
        return { status: "error", code: "register_failed" };
      }
    },
  };
}

function webFolderBindings({ requestId, dialog, ownerId, factory, onProjectOpened }: {
  requestId: number; dialog: AbortSignal; ownerId: string; factory: HostedBindingFactory; onProjectOpened: OpenProject;
}) {
  const bindings = new Map<StudioComputerId, StudioFolderBrowserBinding>();
  let revision = 0;
  return (computerId: StudioComputerId) => {
    if (dialog.aborted || !computerId.startsWith("computer:")) return null;
    const current = bindings.get(computerId);
    if (current && !current.signal.aborted) return current;
    // An old directory holds the retired wrapper. Only a fresh selection can use this new lazy wrapper.
    const next = lazyFolderBinding({ computerId, ownerId, factory, dialog, key: `${requestId}:${computerId}:${++revision}`, onProjectOpened });
    bindings.set(computerId, next);
    return next;
  };
}

export function useWebStudioFolderBrowser({ account, sidebar, documentAlias, documentBinding, ownerId, scopeKey,
  accountAuthority, openWindow, preferredComputerId, preferredIsDocumentAlias, covered }: {
  account: readonly MatrixComputer[]; sidebar: readonly ComputerCandidate[]; documentAlias: string;
  documentBinding: HostedWebTerminalBinding | null; ownerId?: string; scopeKey: string;
  accountAuthority: string; openWindow(title: string, path: string, retitle: boolean): void;
  preferredComputerId?: string; preferredIsDocumentAlias: boolean; covered: boolean;
}) {
  const controller = useStudioFolderBrowser();
  const { open, request } = controller;
  const factory = useWebHostedComputerBindingFactory();
  const { occurrences, remember } = useWebProjectCheckoutOccurrences(accountAuthority, factory);
  const queryClient = useQueryClient();
  const authenticatedOwner = ownerId ?? documentBinding?.target.ownerId;
  const scope = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    scope.current = lifetime;
    return () => { scope.current = null; lifetime.abort(); };
  }, [scopeKey, authenticatedOwner, factory, documentBinding, covered]);

  const openFor = useCallback((computerId: string | undefined, path?: string, documentAliasForId = false) => {
    const signal = scope.current?.signal;
    if (!signal || signal.aborted || covered) return;
    const exactId = documentAliasForId && computerId === documentAlias ? documentBinding?.computerId : computerId;
    const parsed = StudioComputerIdSchema.safeParse(exactId);
    open(parsed.success ? { computerId: parsed.data, ...(isHomeRelativeFolderPath(path) ? { path } : {}), signal } : { signal });
  }, [covered, documentAlias, documentBinding, open]);

  const browseFolders = useCallback((computerId: string, path: string) => openFor(computerId, path, true), [openFor]);
  const openOnComputer = useCallback((computerId: string) => openFor(computerId, undefined, true), [openFor]);
  const openDefault = useCallback(() => openFor(preferredComputerId ?? documentBinding?.computerId, undefined, preferredIsDocumentAlias),
    [documentBinding, openFor, preferredComputerId, preferredIsDocumentAlias]);
  const runOpenFolder = useEffectEvent(openDefault);
  useEffect(() => {
    if (covered) return;
    return registerStudioCommand({ id: "studio.open-folder", title: "Open folder…", group: "Files", icon: FolderOpen,
      keywords: ["folder", "project", "directory"], run: () => runOpenFolder() });
  }, [covered]);

  const computers = useMemo(() => webFolderBrowserComputers(account, sidebar, documentAlias, documentBinding, !!factory && !!authenticatedOwner),
    [account, sidebar, documentAlias, documentBinding, factory, authenticatedOwner]);
  const onProjectOpened = useCallback<OpenProject>((project, checkout, binding) => {
    const path = webHostedProjectWindowPath({ kind: "project", computerId: project.computerId, projectId: project.projectId });
    if (!path) return false;
    const title = project.path.split("/").at(-1) || project.projectSlug;
    openWindow(title, path, true);
    const window = useWindowManager.getState().getFocusedWindow();
    if (window?.path !== path || !remember(window, checkout, binding.target)) return false;
    if (documentBinding && !documentBinding.signal.aborted && documentBinding.target.ownerId === binding.target.ownerId
      && documentBinding.target.machineId === binding.target.machineId && documentBinding.target.runtimeSlot === binding.target.runtimeSlot) {
      void queryClient.invalidateQueries({ queryKey: ["web-studio-projects", documentBinding.gatewayUrl, documentBinding.generation], exact: true });
    }
    return true;
  }, [documentBinding, openWindow, queryClient, remember]);
  const bindingFor = useMemo(() => request && factory && authenticatedOwner ? webFolderBindings({
    requestId: request.id, dialog: request.signal, ownerId: authenticatedOwner, factory, onProjectOpened,
  }) : null, [authenticatedOwner, factory, request, onProjectOpened]);
  const host = useMemo<StudioFolderBrowserHost>(() => ({
    computers,
    bindingFor: (id) => computers.some(({ computerId, availability }) => computerId === id && availability === "ready") ? bindingFor?.(id) ?? null : null,
  }), [computers, bindingFor]);

  return { controller, host, occurrences, openDefault, openOnComputer, browseFolders };
}
