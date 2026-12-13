"use client";

import { useQuery } from "@tanstack/react-query";
import { readWebComputerInventory } from "@/lib/web-computer-inventory";
import { useWebTerminalBinding, useWebTerminalBindingRequired } from "@/lib/web-terminal-binding";

export function useWebStudioComputer(connected: boolean) {
  const requiresBinding = useWebTerminalBindingRequired();
  const binding = useWebTerminalBinding();
  const { data: label } = useQuery({
    queryKey: ["web-studio-computer-label", binding?.generation],
    enabled: binding !== null,
    queryFn: async ({ signal }) => {
      if (!binding) return null;
      const lifetime = AbortSignal.any([binding.signal, signal]);
      const inventory = await readWebComputerInventory(lifetime);
      if (lifetime.aborted) return null;
      // Inventory selection can describe a different tab or the account default.
      // Use it only to name the route already verified by this document's binding.
      const origin = new URL(binding.gatewayUrl).origin;
      return inventory.items.find(({ handle, runtimeSlot }) =>
        `${origin}/vm/${handle}/~runtime/${runtimeSlot}` === binding.gatewayUrl,
      )?.label ?? null;
    },
  });
  return {
    id: binding?.computerId ?? (requiresBinding ? null : "local"),
    label: label ?? (binding?.target.runtimeSlot === "primary" ? "Main Computer" : "Current computer"),
    connection: requiresBinding && !binding ? "unavailable" as const : connected ? "connected" as const : "offline" as const,
  };
}
