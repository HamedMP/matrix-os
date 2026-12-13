"use client";

import { useQuery } from "@tanstack/react-query";
import { loadWebComputers } from "@/lib/web-computer-inventory";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";

/** A persisted provider can outlive the route, but the verified terminal binding cannot. */
export function useWebStudioComputerLabel(binding: HostedWebTerminalBinding | null, bindingRequired: boolean): string {
  const { data: label } = useQuery({
    queryKey: ["web-studio-computer-label", binding?.gatewayUrl, binding?.generation],
    enabled: binding !== null,
    queryFn: async ({ signal }) => {
      if (!binding) return null;
      const request = AbortSignal.any([binding.signal, signal, AbortSignal.timeout(10_000)]);
      const { inventory, slot } = await loadWebComputers(binding.gatewayUrl, request);
      if (request.aborted || slot !== binding.target.runtimeSlot) return null;
      const origin = new URL(binding.gatewayUrl).origin;
      return inventory.items.find(({ handle, runtimeSlot }) =>
        `${origin}/vm/${handle}/~runtime/${runtimeSlot}` === binding.gatewayUrl,
      )?.label ?? null;
    },
  });
  if (!binding) return bindingRequired ? "Current computer" : "Main computer";
  return label ?? (binding.target.runtimeSlot === "primary" ? "Main computer" : "Current computer");
}
