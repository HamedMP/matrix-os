import { useMemo } from "react";
import { RabbitsClientError, RabbitsHome, createRabbitsClient, useRabbitsAvailable, type RabbitComputerSource, type RabbitsClient } from "@matrix-os/ui/rabbits";
import { RabbitErrorCodeSchema } from "@matrix-os/contracts/rabbits";
import { useConnection } from "../../stores/connection";

/** Electron's authenticated gateway client as the rabbits transport. */
function useDesktopRabbitsClient(): RabbitsClient {
  const api = useConnection((state) => state.api);
  return useMemo(() => createRabbitsClient({
    transport: async (path) => {
      // Not connected yet: the same safe failure as an unreachable gateway.
      if (!api) throw new RabbitsClientError("network");
      try {
        return await api.get<unknown>(path);
      } catch (error: unknown) {
        // AppError carries the gateway's safe error code as `detail`.
        const code = RabbitErrorCodeSchema.safeParse(error && typeof error === "object" && "detail" in error ? error.detail : undefined);
        throw new RabbitsClientError(code.success ? code.data : "unavailable");
      }
    },
  }), [api]);
}

// swarm-stub: useStudioComputers()/clientFor(id) from WS-3; one computer until the store lands.
export default function RabbitsTab() {
  const client = useDesktopRabbitsClient();
  const computers = useMemo<RabbitComputerSource[]>(() => [{ id: "current", label: "This computer", client }], [client]);
  return <RabbitsHome computers={computers} />;
}

export function useDesktopRabbitsAvailable(): boolean {
  return useRabbitsAvailable(useDesktopRabbitsClient()) === "on";
}
