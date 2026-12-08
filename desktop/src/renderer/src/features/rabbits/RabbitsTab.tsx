import { useMemo } from "react";
import { RabbitsClientError, RabbitsHome, createRabbitsClient, type RabbitComputerSource, type RabbitsClient } from "@matrix-os/ui/rabbits";
import { RabbitErrorCodeSchema } from "@matrix-os/contracts/rabbits";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useTabs } from "../../stores/tabs";

/** AppError carries the gateway's safe error code as `detail` and the HTTP status. */
function rabbitsError(error: unknown): RabbitsClientError {
  if (error && typeof error === "object" && "httpStatus" in error && error.httpStatus === 409) return new RabbitsClientError("conflict");
  const code = RabbitErrorCodeSchema.safeParse(error && typeof error === "object" && "detail" in error ? error.detail : undefined);
  return new RabbitsClientError(code.success ? code.data : "unavailable");
}

/** Electron's session-bound gateway client as the rabbits transport. */
function createDesktopRabbitsClient(api: ApiClient): RabbitsClient {
  return createRabbitsClient({
    sender: async (method, path, body) => {
      try {
        if (method === "DELETE") return await api.delete<unknown>(path, body);
        return method === "PATCH" ? await api.patch<unknown>(path, body) : await api.post<unknown>(path, body);
      } catch (error: unknown) {
        throw rabbitsError(error);
      }
    },
    transport: async (path, signal) => {
      try {
        return await api.get<unknown>(path, { signal });
      } catch (error: unknown) {
        throw rabbitsError(error);
      }
    },
  });
}

export default function RabbitsTab({ initialView = "gallery", navigationTarget }: { initialView?: "gallery" | "hatch"; navigationTarget?: HTMLElement | null }) {
  const status = useConnection((state) => state.status);
  const ownerId = useConnection((state) => state.userId ?? state.handle);
  const platformHost = useConnection((state) => state.platformHost);
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const label = useRuntimeComputers((state) => state.computers.find((entry) => entry.runtimeSlot === runtimeSlot)?.label) ?? "This computer";
  const id = studioComputerIdForSlot(runtimeSlot);
  // The trusted core rejects requests from a replaced session. A fleet row alone supplies no credential for its slot.
  const client = useMemo(() => api ? createDesktopRabbitsClient(api.forSession({ authGeneration, runtimeSlot })) : null,
    [api, authGeneration, runtimeSlot]);
  const computers = useMemo<RabbitComputerSource[]>(() => client ? [{ id, label, client }] : [], [id, label, client]);
  if (status !== "signed-in") return null;

  const onOpenChat = (computerId: string, chatId: string) => {
    const current = useConnection.getState();
    if (current.status !== "signed-in" || current.authGeneration !== authGeneration
      || studioComputerIdForSlot(current.runtimeSlot) !== computerId) return;
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId, chatView: "conversation", closable: false });
  };
  // Keep the draft's pinned computer through a session refresh; the live API is replaced independently.
  return <RabbitsHome key={JSON.stringify([platformHost, ownerId])} studio computers={computers} initialView={initialView}
    onOpenChat={client ? onOpenChat : undefined} navigationTarget={navigationTarget} />;
}
