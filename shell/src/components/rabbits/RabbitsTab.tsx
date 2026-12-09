"use client";

import { useMemo } from "react";
import { RabbitsHome, createRabbitsClient, type RabbitComputerSource } from "@matrix-os/ui/rabbits";
import { getGatewayUrl } from "@/lib/gateway";

// swarm-stub: useStudioComputers()/clientFor(id) from WS-3. Until the multi-computer
// store lands, the web shell shows the rabbits of the computer it is connected to.
function useShellRabbitComputers(): RabbitComputerSource[] {
  return useMemo(() => [{ id: "current", label: "This computer", client: createRabbitsClient({ baseUrl: getGatewayUrl() }) }], []);
}

/** The `__rabbits__` built-in window on Web Desktop and Web Canvas (R.1). */
export function ShellRabbitsTab({ initialView = "gallery", onOpenChat }: { windowId?: string; initialView?: "gallery" | "hatch"; onOpenChat?: (chatId: string) => void }) {
  const computers = useShellRabbitComputers();
  return <RabbitsHome computers={computers} initialView={initialView} onOpenChat={onOpenChat} />;
}
