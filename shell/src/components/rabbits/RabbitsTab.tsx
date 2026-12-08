"use client";

import { useMemo } from "react";
import { RabbitsHome, createRabbitsClient, useRabbitsAvailable, type RabbitComputerSource } from "@matrix-os/ui/rabbits";
import { getGatewayUrl } from "@/lib/gateway";

// swarm-stub: useStudioComputers()/clientFor(id) from WS-3. Until the multi-computer
// store lands, the web shell shows the rabbits of the computer it is connected to.
function useShellRabbitComputers(): RabbitComputerSource[] {
  return useMemo(() => [{ id: "current", label: "This computer", client: createRabbitsClient({ baseUrl: getGatewayUrl() }) }], []);
}

/** The `__rabbits__` built-in window on Web Desktop and Web Canvas (R.1). */
export function ShellRabbitsTab() {
  const computers = useShellRabbitComputers();
  return <RabbitsHome computers={computers} />;
}

/** True only when the gateway's studio_v2 + studio_v2_rabbits gate is on. */
export function useShellRabbitsAvailable(): boolean {
  const client = useShellRabbitComputers()[0]!.client;
  return useRabbitsAvailable(client) === "on";
}
