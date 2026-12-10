import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { AgentToastCard, SidebarAgentArchive, approvalFor, inboxRowKey, resolveOpenTarget, useAgentToasts, type InboxRowModel } from "@matrix-os/ui/agents";
import { studioHost, useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { readDesktopReportedAgentTitle } from "../studio/terminal-row-menu";
import { openAgentTerminal } from "./open-agent-terminal";
import { desktopAgentsInbox, desktopAgentsSource } from "./shared";

/**
 * Electron's adapter for agent toasts: the shared card through the window's one toast
 * host (sonner's Toaster), keyed by item so an update replaces its card in place (INB-9).
 */
function Toasts() {
  const store = desktopAgentsInbox.store();
  const { toasts, needsYou, dismiss } = useAgentToasts(store);
  const shown = useRef(new Set<string>());
  const close = useEffectEvent((row: InboxRowModel) => dismiss(row));
  const open = useEffectEvent((key: string) => {
    const row = toasts.find((candidate) => inboxRowKey(candidate) === key);
    const target = row ? resolveOpenTarget(store, row.computerId, row.item.target) : undefined;
    // D63: a toast from another computer opens on that computer.
    if (row && target && (target.kind === "terminal" || target.kind === "approval")) void openAgentTerminal(target, row.computerId);
    if (row) dismiss(row);
  });

  useEffect(() => {
    const ids = new Set(toasts.map(inboxRowKey));
    for (const id of shown.current) if (!ids.has(id)) toast.dismiss(`agents:${id}`);
    for (const row of toasts) {
      const key = inboxRowKey(row);
      toast.custom(() => (
        <AgentToastCard store={store} row={row} needsYou={needsYou} approval={approvalFor(store, row, "electron")}
          onOpen={() => open(key)}
          onOpenInbox={() => studioHost.host.openTab({ kind: "builtin", computerId: "computer:primary", path: "__agents__" }, { title: "Agents", focus: true })}
          onDismiss={() => close(row)} />
      ), { id: `agents:${key}`, duration: Number.POSITIVE_INFINITY, onDismiss: () => close(row) });
    }
    shown.current = ids;
  }, [toasts, needsYou, store]);

  useEffect(() => () => {
    for (const id of shown.current) toast.dismiss(`agents:${id}`);
  }, []);
  const runtimeSlot = useConnection(state => state.runtimeSlot);
  return <SidebarAgentArchive store={store} rowComputerId={`computer:${runtimeSlot}`} runtimeSlot={runtimeSlot}
    readReportedAgentTitle={readDesktopReportedAgentTitle} />;
}

export default function AgentNotificationHost() {
  // A computer switch rebuilds the shared store; remount so the queue starts fresh.
  const readScope = () => `${useConnection.getState().platformHost}|${useConnection.getState().runtimeSlot}`;
  // The server snapshot is the same read: the store is synchronous and has no server variant.
  const scope = useSyncExternalStore(useConnection.subscribe, readScope, readScope);
  const signedIn = useConnection((state) => state.status === "signed-in");
  const generation = useAgentsSourceGeneration(desktopAgentsSource);
  return signedIn ? <Toasts key={`${scope}|${generation}`} /> : null;
}
