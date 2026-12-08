import { useMemo } from "react";
import { RabbitsClientError, RabbitsHome, createRabbitsClient, useRabbitsInventorySource, type RabbitComputerSource, type RabbitsClient,
  type RabbitsInventorySource } from "@matrix-os/ui/rabbits";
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

/** The signed-in session's computer as the Rabbits source; empty until signed in. */
function useDesktopRabbitComputers(): RabbitComputerSource[] {
  const status = useConnection((state) => state.status);
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const label = useRuntimeComputers((state) => state.computers.find((entry) => entry.runtimeSlot === runtimeSlot)?.label) ?? "This computer";
  const id = studioComputerIdForSlot(runtimeSlot);
  // The trusted core rejects requests from a replaced session. A fleet row alone supplies no credential for its slot.
  const client = useMemo(() => api && status === "signed-in" ? createDesktopRabbitsClient(api.forSession({ authGeneration, runtimeSlot })) : null,
    [api, status, authGeneration, runtimeSlot]);
  return useMemo<RabbitComputerSource[]>(() => client ? [{ id, label, client }] : [], [id, label, client]);
}

/**
 * One Rabbits inventory for a host that shows a count and an embedded gallery (Agents 3c.1): call once at the host
 * level and pass it to `RabbitsTab` as `source`, so the badge and the gallery share one subscription.
 */
export function useDesktopRabbitsSource(): RabbitsInventorySource {
  return useRabbitsInventorySource(useDesktopRabbitComputers());
}

export default function RabbitsTab({ initialView = "gallery", navigationTarget, source, navigation = "sidebar" }: {
  initialView?: "gallery" | "hatch";
  navigationTarget?: HTMLElement | null;
  /** Host-owned inventory from `useDesktopRabbitsSource`; omitted, the tab keeps its own. */
  source?: RabbitsInventorySource;
  /** "none" when the host (Agents) owns navigation. */
  navigation?: "sidebar" | "none";
}) {
  const status = useConnection((state) => state.status);
  const ownerId = useConnection((state) => state.userId ?? state.handle);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const ownComputers = useDesktopRabbitComputers();
  const computers = source?.computers ?? ownComputers;
  if (status !== "signed-in") return null;
  const client = computers[0]?.client;

  const onOpenChat = (computerId: string, chatId: string) => {
    const current = useConnection.getState();
    if (current.status !== "signed-in" || current.authGeneration !== authGeneration
      || studioComputerIdForSlot(current.runtimeSlot) !== computerId) return;
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId, chatView: "conversation", closable: false });
  };
  // Keep the draft's pinned computer through a session refresh; the live API is replaced independently.
  return <RabbitsHome key={JSON.stringify([platformHost, ownerId])} studio computers={computers} initialView={initialView}
    {...(source ? { source } : {})} navigation={navigation}
    onOpenChat={client ? onOpenChat : undefined} navigationTarget={navigation === "none" ? null : navigationTarget} />;
}
