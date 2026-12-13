"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { fleetHealth } from "@matrix-os/ui/studio";
import type { AppWindow } from "@/hooks/useWindowManager";
import { readWebComputerInventory } from "@/lib/web-computer-inventory";
import { useWebTerminalBindingRequired } from "@/lib/web-terminal-binding";
import { webCurrentComputer, webTabViews } from "./web-studio-model";

interface WebStudioComputerOptions {
  windows: readonly AppWindow[];
  connected: boolean;
  selection: string;
  activeId: string | null;
}

export function useWebStudioComputer({ windows, connected, selection, activeId }: WebStudioComputerOptions) {
  const requiresBinding = useWebTerminalBindingRequired();
  const state = useComputerBinding();
  const bound = state.status === "bound" ? state.binding : null;
  const binding = bound?.kind === "hosted" && !bound.signal.aborted ? bound : null;
  const gatewayUrl = binding && "gatewayUrl" in binding && typeof binding.gatewayUrl === "string" ? binding.gatewayUrl : null;
  const { data: label } = useQuery({
    queryKey: ["web-studio-computer-label", binding?.generation],
    enabled: gatewayUrl !== null,
    queryFn: async ({ signal }) => {
      if (!binding || !gatewayUrl) return null;
      const lifetime = AbortSignal.any([binding.signal, signal]);
      const inventory = await readWebComputerInventory(lifetime);
      if (lifetime.aborted) return null;
      // A different tab can change the inventory selection. Use the exact route
      // already verified by this document's binding to find its display name.
      const origin = new URL(gatewayUrl).origin;
      return inventory.items.find(({ handle, runtimeSlot }) =>
        `${origin}/vm/${handle}/~runtime/${runtimeSlot}` === gatewayUrl,
      )?.label ?? null;
    },
  });
  const computerId = binding?.computerId ?? (requiresBinding ? null : "local");
  const computerLabel = label ?? (binding?.target.runtimeSlot === "primary" ? "Main Computer" : "Current computer");
  const availability = connected ? "connected" : "offline";
  const connection = computerId ? availability : "unavailable";
  const computers = useMemo(() => computerId
    ? [webCurrentComputer({ id: computerId, label: computerLabel, connected, windows })]
    : [], [computerId, computerLabel, connected, windows]);
  const tabs = useMemo(() => webTabViews(windows, { name: computerLabel, kind: "matrix", connection }), [windows, computerLabel, connection]);
  return {
    computers,
    tabs,
    selection: selection === computerId ? selection : "all",
    selectedKey: activeId && computerId ? `s:${computerId}:${activeId}` : null,
    health: fleetHealth(computers, true),
    emptyTitle: computerId ? `Nothing open on ${computerLabel}` : "Nothing open",
  };
}
