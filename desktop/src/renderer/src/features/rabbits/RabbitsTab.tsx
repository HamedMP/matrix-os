import { useMemo } from "react";
import { RabbitsClientError, RabbitsHome, createRabbitsClient, type RabbitComputerSource, type RabbitsClient } from "@matrix-os/ui/rabbits";
import { RabbitErrorCodeSchema } from "@matrix-os/contracts/rabbits";
import { useConnection } from "../../stores/connection";

/** AppError carries the gateway's safe error code as `detail` and the HTTP status. */
function rabbitsError(error: unknown): RabbitsClientError {
  if (error && typeof error === "object" && "httpStatus" in error && error.httpStatus === 409) return new RabbitsClientError("conflict");
  const code = RabbitErrorCodeSchema.safeParse(error && typeof error === "object" && "detail" in error ? error.detail : undefined);
  return new RabbitsClientError(code.success ? code.data : "unavailable");
}

/** Electron's authenticated gateway client as the rabbits transport. */
function useDesktopRabbitsClient(): RabbitsClient {
  const api = useConnection((state) => state.api);
  return useMemo(() => createRabbitsClient({
    sender: async (method, path, body) => {
      if (!api) throw new RabbitsClientError("network");
      try {
        if (method === "DELETE") return await api.delete<unknown>(path, body);
        return method === "PATCH" ? await api.patch<unknown>(path, body) : await api.post<unknown>(path, body);
      } catch (error: unknown) {
        throw rabbitsError(error);
      }
    },
    transport: async (path) => {
      // Not connected yet: the same safe failure as an unreachable gateway.
      if (!api) throw new RabbitsClientError("network");
      try {
        return await api.get<unknown>(path);
      } catch (error: unknown) {
        throw rabbitsError(error);
      }
    },
  }), [api]);
}

// swarm-stub: useStudioComputers()/clientFor(id) from WS-3; one computer until the store lands.
export default function RabbitsTab({ initialView = "gallery", onOpenChat }: { initialView?: "gallery" | "hatch"; onOpenChat?: (chatId: string) => void }) {
  const client = useDesktopRabbitsClient();
  const computers = useMemo<RabbitComputerSource[]>(() => [{ id: "current", label: "This computer", client }], [client]);
  return <RabbitsHome computers={computers} initialView={initialView} onOpenChat={onOpenChat} />;
}
