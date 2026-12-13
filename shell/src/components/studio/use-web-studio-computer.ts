"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fleetHealth } from "@matrix-os/ui/studio";
import type { AppWindow } from "@/hooks/useWindowManager";
import { readWebComputerInventory } from "@/lib/web-computer-inventory";
import { useWebTerminalBinding, useWebTerminalBindingRequired } from "@/lib/web-terminal-binding";
import { webCurrentComputer, webTabViews } from "./web-studio-model";

async function readComputerLabel(gatewayUrl: string, signal: AbortSignal) {
  const inventory = await readWebComputerInventory(signal);
  if (signal.aborted) return null;
  // The account's inventory selection can change in another tab. Match the
  // exact route that the document provider already verified.
  const origin = new URL(gatewayUrl).origin;
  const match = inventory.items.find(({ handle, runtimeSlot }) =>
    `${origin}/vm/${handle}/~runtime/${runtimeSlot}` === gatewayUrl,
  );
  return match?.label ?? null;
}

interface WebStudioComputerOptions {
  windows: readonly AppWindow[];
  connected: boolean;
  selection: string;
  activeId: string | null;
}

export function useWebStudioComputer({ windows, connected, selection, activeId }: WebStudioComputerOptions) {
  const requiresBinding = useWebTerminalBindingRequired();
  const binding = useWebTerminalBinding();
  const { data: label } = useQuery({
    queryKey: ["web-studio-computer-label", binding?.generation],
    enabled: binding !== null,
    queryFn: ({ signal }) => binding
      ? readComputerLabel(binding.gatewayUrl, AbortSignal.any([binding.signal, signal]))
      : null,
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
