"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useState } from "react";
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
import { WebHostedComputerTargetChangedError, type WebHostedComputerInventory, type WebHostedComputerProof } from "@/components/settings/sections/explicit-web-computer-binding";
import { useWindowManager } from "@/hooks/useWindowManager";
import { listWebProjectFolders, openWebHostedProject } from "./web-hosted-project-readback";
import { useWebProjectCheckoutOccurrences } from "./web-project-checkout-occurrences";
import { webHostedProjectWindowPath } from "./web-studio-model";

type VerifiedBinding = NonNullable<Awaited<ReturnType<WebHostedComputerBindingFactory>>>;
type PickerComputer = StudioFolderBrowserComputer & { proof: WebHostedComputerProof | null };
const COMPUTER_PROBE_BATCH = 4;

type Accepted = (checkout: StudioCheckoutRef, title: string, binding: ComputerBinding) => boolean;

function pickerComputer(value: MatrixComputer): StudioFolderBrowserComputer | null {
  const computerId = StudioComputerIdSchema.safeParse(`computer:${value.runtimeSlot}`).data;
  if (!computerId || value.kind === "preview") return null;
  return { computerId, name: value.label === "Main Computer" ? "Main computer" : value.label,
    availability: value.availability === "available" ? "ready" : "offline" };
}

async function readPickerComputers(inventory: WebHostedComputerInventory, signal: AbortSignal) {
  const { items } = await inventory.list(signal);
  const computers: PickerComputer[] = [];
  for (let start = 0; start < items.length; start += COMPUTER_PROBE_BATCH) {
    signal.throwIfAborted();
    const batch = await Promise.all(items.slice(start, start + COMPUTER_PROBE_BATCH).map(async (item) => {
      const computer = pickerComputer(item);
      if (!computer) return null;
      const proof = computer.availability === "ready" ? await inventory.prove(item, signal) : null;
      return { ...computer, proof, availability: computer.availability === "ready" && !proof ? "unavailable" as const : computer.availability };
    }));
    for (const computer of batch) if (computer) computers.push(computer);
  }
  signal.throwIfAborted();
  return computers;
}

function directoryBinding(computer: StudioFolderBrowserComputer, proof: WebHostedComputerProof, ownerId: string,
  factory: WebHostedComputerBindingFactory, dialog: AbortSignal, key: string, accept: Accepted, refresh: () => void): StudioFolderBrowserBinding {
  const retired = new AbortController();
  const signal = AbortSignal.any([dialog, retired.signal]);
  const slot = computer.computerId.slice("computer:".length);
  let connection: Promise<VerifiedBinding | null> | null = null;
  let binding: VerifiedBinding | null = null;
  function retireChoice() {
    if (signal.aborted) return;
    retired.abort();
    refresh();
  }
  async function connect(lifetime: AbortSignal) {
    if (signal.aborted || lifetime.aborted) return null;
    if (!binding) {
      connection ??= factory(slot, signal, proof).then((candidate) => {
        if (signal.aborted || !candidate || candidate.signal.aborted) return null;
        if (candidate.computerId !== computer.computerId || candidate.target.ownerId !== ownerId
          || candidate.target.runtimeSlot !== slot || candidate.target.machineId !== proof.machineId) {
          retireChoice();
          return null;
        }
        binding = candidate;
        candidate.signal.addEventListener("abort", retireChoice, { once: true, signal });
        return candidate;
      }, (error: unknown) => {
        if (error instanceof WebHostedComputerTargetChangedError) retireChoice();
        else if (!signal.aborted) console.warn("[studio-projects] Folder computer unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      }).finally(() => { connection = null; });
      await connection;
    }
    return signal.aborted || lifetime.aborted || binding?.signal.aborted ? null : binding;
  }
  const failConnection = (lifetime: AbortSignal) => ({ status: "error" as const, code: signal.aborted || lifetime.aborted ? "target_changed" as const : "unavailable" as const });
  function retireIfChanged<T extends { status: "error"; code: string }>(result: T): T {
    if (result.code === "target_changed") retireChoice();
    return result;
  }
  return {
    key, signal,
    async listFolders(input, lifetime = signal) {
      const verified = await connect(lifetime);
      if (!verified) return failConnection(lifetime);
      const result = await listWebProjectFolders(verified, input, AbortSignal.any([lifetime, signal]));
      if (result.status === "error" && !lifetime.aborted) return retireIfChanged(result);
      return result;
    },
    async openProject(path, lifetime) {
      const verified = await connect(lifetime);
      if (!verified) return failConnection(lifetime);
      const action = AbortSignal.any([lifetime, signal, verified.signal]);
      try {
        const result = await openWebHostedProject(verified, path, action);
        if (result.status === "error") return lifetime.aborted ? result : retireIfChanged(result);
        const checkout = result.project.checkouts[0];
        await verified.verifyTarget(action);
        if (action.aborted || !checkout) return { status: "error", code: "target_changed" };
        const { computerId, projectId, checkoutId } = checkout;
        return accept({ computerId, projectId, checkoutId }, result.project.name, verified)
          ? { status: "opened" } : { status: "error", code: "target_changed" };
      } catch (error: unknown) {
        if (action.aborted) return { status: "error", code: "target_changed" };
        if (error instanceof WebHostedComputerTargetChangedError || (error instanceof StudioProjectCheckoutError && error.code === "wrong_target")) {
          retireChoice();
          return { status: "error", code: "target_changed" };
        }
        console.warn("[studio-projects] Open unavailable", error instanceof Error ? error.name : "UnknownError");
        return { status: "error", code: "register_failed" };
      }
    },
  };
}

function pickerBindings(request: NonNullable<ReturnType<typeof useStudioFolderBrowser>["request"]>, ownerId: string,
  factory: WebHostedComputerBindingFactory, accept: Accepted, revision: number, refresh: () => void) {
  const bindings = new Map<string, StudioFolderBrowserBinding>();
  return (computer: PickerComputer) => {
    if (request.signal.aborted || computer.availability !== "ready" || !computer.proof) return null;
    const existing = bindings.get(computer.computerId);
    if (existing) return existing;
    const next = directoryBinding(computer, computer.proof, ownerId, factory, request.signal,
      `${request.id}:${computer.computerId}:${revision}`, accept, refresh);
    bindings.set(computer.computerId, next);
    return next;
  };
}

export function useWebStudioProjectPicker(covered: boolean) {
  const controller = useStudioFolderBrowser();
  const { open, close, request } = controller;
  const inventory = useWebHostedComputerInventory();
  const factory = useWebHostedComputerBindingFactory();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const { occurrences, remember } = useWebProjectCheckoutOccurrences(inventory?.key ?? "", factory);
  const inventoryRead = useQuery({
    queryKey: ["web-studio-project-picker-computers", inventory?.key], enabled: Boolean(inventory), retry: false, gcTime: 0,
    queryFn: ({ signal }) => {
      if (!inventory) throw new DOMException("Computer inventory unavailable", "AbortError");
      return inventory.list(signal);
    },
  });
  const computers = useMemo(() => (inventoryRead.data?.items ?? []).flatMap((value) => pickerComputer(value) ?? []), [inventoryRead.data]);
  const pickerRead = useQuery({
    queryKey: ["web-studio-project-picker-choice", inventory?.key, request?.id, revision],
    enabled: Boolean(inventory && factory && request), retry: false, gcTime: 0, staleTime: Infinity,
    queryFn: ({ signal }) => {
      if (!inventory || !request) throw new DOMException("Folder choice unavailable", "AbortError");
      return readPickerComputers(inventory, AbortSignal.any([signal, request.signal]));
    },
  });
  const candidates = pickerRead.data;
  const inventoryStatus = pickerRead.isFetching ? "loading" : pickerRead.isError || pickerRead.isPaused ? "unavailable" : undefined;
  const accept = useCallback<Accepted>((checkout, title, binding) => {
    const ref = studioProjectPageRef(checkout.projectId, checkout.computerId);
    const path = ref && webHostedProjectWindowPath(ref);
    if (!ref || !path || binding.signal.aborted) return false;
    const manager = useWindowManager.getState();
    manager.openWindow(title, path, 0, { studioBuiltinRef: ref });
    const window = useWindowManager.getState().getFocusedWindow();
    return window?.path === path && remember(window, checkout, binding.target);
  }, [remember]);
  const bindings = useMemo(() => request && inventory && factory ? pickerBindings(request, inventory.ownerId, factory, accept, revision, refresh) : null,
    [request, inventory, factory, accept, revision, refresh]);
  const host = useMemo<StudioFolderBrowserHost>(() => ({
    computers: candidates ?? [],
    inventoryStatus,
    bindingFor(id) {
      const computer = candidates?.find((entry) => entry.computerId === id);
      return computer && bindings ? bindings(computer) : null;
    },
  }), [candidates, bindings, inventoryStatus]);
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
  return { controller, host, computers, onAddProject: canBrowse && !covered ? () => open() : undefined, occurrences };
}
