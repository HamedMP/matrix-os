import { useMemo } from "react";
import { DEFAULT_CALL_TIMEOUT_MS } from "@matrix-os/client";
import { RabbitsHome, createRabbitsClient, useRabbitsInventorySource, type RabbitComputerSource,
  type RabbitsInventorySource } from "@matrix-os/ui/rabbits";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { createSessionMatrixClient } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useTabs } from "../../stores/tabs";
import { openDesktopRabbitCreation } from "./new-rabbit-chat";

/** The signed-in session's computer as the Rabbits source; empty until signed in. */
function useDesktopRabbitComputers(): RabbitComputerSource[] {
  const status = useConnection((state) => state.status);
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const label = useRuntimeComputers((state) => state.computers.find((entry) => entry.runtimeSlot === runtimeSlot)?.label) ?? "This computer";
  const id = studioComputerIdForSlot(runtimeSlot);
  // The trusted core rejects requests from a replaced session. A fleet row alone supplies no credential for its slot.
  const client = useMemo(() => {
    if (!api || status !== "signed-in") return null;
    const matrix = createSessionMatrixClient(api, { authGeneration, runtimeSlot });
    return createRabbitsClient(matrix.computer(runtimeSlot).rabbits, DEFAULT_CALL_TIMEOUT_MS);
  }, [api, status, authGeneration, runtimeSlot]);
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
    onNewRabbit={openDesktopRabbitCreation}
    onOpenChat={client ? onOpenChat : undefined} navigationTarget={navigation === "none" ? null : navigationTarget} />;
}
