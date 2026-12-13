"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import type { MatrixComputer } from "@matrix-os/contracts";
import { StudioComputerIdSchema, StudioProjectCheckoutError, type StudioCheckoutRef } from "@matrix-os/contracts/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import {
  registerStudioCommand, studioProjectPageRef, useStudioFolderBrowser,
  type StudioFolderBrowserBinding, type StudioFolderBrowserComputer, type StudioFolderBrowserHost,
} from "@matrix-os/ui/studio";
import { useWebHostedComputerBindingFactory, useWebHostedComputerInventory, type WebHostedComputerBindingFactory } from "@/components/settings/sections/WebComputerBindingProvider";
import { useWindowManager } from "@/hooks/useWindowManager";
import { listWebProjectFolders, openWebHostedProject } from "./web-hosted-project-readback";
import { useWebProjectCheckoutOccurrences } from "./web-project-checkout-occurrences";
import { webHostedProjectWindowPath } from "./web-studio-model";

type Accepted = (checkout: StudioCheckoutRef, title: string, binding: ComputerBinding) => boolean;

function pickerComputer(value: MatrixComputer): StudioFolderBrowserComputer | null {
  const computerId = StudioComputerIdSchema.safeParse(`computer:${value.runtimeSlot}`).data;
  if (!computerId || value.kind === "preview") return null;
  return { computerId, name: value.label === "Main Computer" ? "Main computer" : value.label,
    availability: value.availability === "available" ? "ready" : "offline" };
}

function directoryBinding(computer: StudioFolderBrowserComputer, ownerId: string, factory: WebHostedComputerBindingFactory,
  dialog: AbortSignal, key: string, accept: Accepted): StudioFolderBrowserBinding {
  const retired = new AbortController();
  const signal = AbortSignal.any([dialog, retired.signal]);
  const slot = computer.computerId.slice("computer:".length);
  let connection: Promise<ComputerBinding | null> | null = null;
  let binding: ComputerBinding | null = null;
  async function connect(lifetime: AbortSignal) {
    if (signal.aborted || lifetime.aborted) return null;
    if (!binding) {
      connection ??= factory(slot, signal).then((candidate) => {
        if (signal.aborted || !candidate || candidate.computerId !== computer.computerId || candidate.target.ownerId !== ownerId
          || candidate.target.runtimeSlot !== slot || candidate.signal.aborted) return null;
        binding = candidate;
        candidate.signal.addEventListener("abort", () => retired.abort(), { once: true, signal });
        return candidate;
      }).finally(() => { connection = null; });
      await connection;
    }
    return signal.aborted || lifetime.aborted || binding?.signal.aborted ? null : binding;
  }
  const failConnection = (lifetime: AbortSignal) => ({ status: "error" as const, code: signal.aborted || lifetime.aborted ? "target_changed" as const : "unavailable" as const });
  return {
    key, signal,
    async listFolders(input, lifetime = signal) {
      const verified = await connect(lifetime);
      return verified ? listWebProjectFolders(verified, input, AbortSignal.any([lifetime, signal])) : failConnection(lifetime);
    },
    async openProject(path, lifetime) {
      const verified = await connect(lifetime);
      if (!verified) return failConnection(lifetime);
      const action = AbortSignal.any([lifetime, signal, verified.signal]);
      try {
        const result = await openWebHostedProject(verified, path, action);
        if (result.status === "error") return result;
        const checkout = result.project.checkouts[0];
        if (action.aborted || !checkout) return { status: "error", code: "target_changed" };
        const { computerId, projectId, checkoutId } = checkout;
        return accept({ computerId, projectId, checkoutId }, result.project.name, verified)
          ? { status: "opened" } : { status: "error", code: "target_changed" };
      } catch (error: unknown) {
        if (action.aborted || (error instanceof StudioProjectCheckoutError && error.code === "wrong_target")) return { status: "error", code: "target_changed" };
        console.warn("[studio-projects] Open unavailable", error instanceof Error ? error.name : "UnknownError");
        return { status: "error", code: "register_failed" };
      }
    },
  };
}

function pickerBindings(request: NonNullable<ReturnType<typeof useStudioFolderBrowser>["request"]>, ownerId: string,
  factory: WebHostedComputerBindingFactory, accept: Accepted) {
  const bindings = new Map<string, StudioFolderBrowserBinding>();
  let generation = 0;
  return (computer: StudioFolderBrowserComputer) => {
    if (request.signal.aborted || computer.availability !== "ready") return null;
    const existing = bindings.get(computer.computerId);
    if (existing && !existing.signal.aborted) return existing;
    const next = directoryBinding(computer, ownerId, factory, request.signal, `${request.id}:${computer.computerId}:${++generation}`, accept);
    bindings.set(computer.computerId, next);
    return next;
  };
}

export function useWebStudioProjectPicker(covered: boolean) {
  const controller = useStudioFolderBrowser();
  const { open, close, request } = controller;
  const inventory = useWebHostedComputerInventory();
  const factory = useWebHostedComputerBindingFactory();
  const { occurrences, remember } = useWebProjectCheckoutOccurrences(inventory?.key ?? "", factory);
  const inventoryRead = useQuery({
    queryKey: ["web-studio-project-picker-computers", inventory?.key], enabled: Boolean(inventory), retry: false, gcTime: 0,
    queryFn: ({ signal }) => {
      if (!inventory) throw new DOMException("Computer inventory unavailable", "AbortError");
      return inventory.list(signal);
    },
  });
  const computers = useMemo(() => (inventoryRead.data?.items ?? []).flatMap((value) => pickerComputer(value) ?? []), [inventoryRead.data]);
  const accept = useCallback<Accepted>((checkout, title, binding) => {
    const ref = studioProjectPageRef(checkout.projectId, checkout.computerId);
    const path = ref && webHostedProjectWindowPath(ref);
    if (!ref || !path || binding.signal.aborted) return false;
    const manager = useWindowManager.getState();
    manager.openWindow(title, path, 0, { studioBuiltinRef: ref });
    const window = useWindowManager.getState().getFocusedWindow();
    return window?.path === path && remember(window, checkout, binding.target);
  }, [remember]);
  const bindings = useMemo(() => request && inventory && factory ? pickerBindings(request, inventory.ownerId, factory, accept) : null,
    [request, inventory, factory, accept]);
  const host = useMemo<StudioFolderBrowserHost>(() => ({
    computers,
    bindingFor(id) {
      const computer = computers.find((entry) => entry.computerId === id);
      return computer && bindings ? bindings(computer) : null;
    },
  }), [computers, bindings]);
  const canBrowse = Boolean(inventory && factory);
  useLayoutEffect(() => {
    if (!canBrowse || covered) close(false);
    return () => close(false);
  }, [inventory, factory, canBrowse, covered, close]);
  const runOpen = useEffectEvent(() => {
    if (canBrowse && !covered) open();
  });
  useEffect(() => {
    if (!canBrowse || covered) return;
    return registerStudioCommand({ id: "studio.open-folder", title: "Open folder…", group: "Files", icon: FolderOpen, run: () => runOpen() });
  }, [canBrowse, covered]);
  return { controller, host, onAddProject: canBrowse && !covered ? () => open() : undefined, occurrences };
}
