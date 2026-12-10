"use client";

import type { ReactNode } from "react";
import { toast } from "sonner";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { computerIdentityStore, hostedTerminalChooserSource, SourcedTerminalChooser } from "@matrix-os/ui/studio";
import { openWebAgentRow } from "@/components/agents/open-web-agent-row";

/**
 * Web's New… › New terminal chooser (Figma 25.1, t1jb): the computer this document is bound to, its inventory and
 * launches through WS-1's binding, and the created pane opened by the Agents row handoff (another computer navigates
 * to its gateway). Undefined without a live binding, so New terminal opens a plain terminal as before.
 */
export function useWebTerminalChooser({ onManage }: { onManage(): void }): (() => ReactNode) | undefined {
  const state = useComputerBinding();
  if (state.status !== "bound") return undefined;
  const binding = state.binding;
  return () => {
    const slot = binding.target.runtimeSlot;
    const source = hostedTerminalChooserSource({
      id: binding.computerId,
      name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot),
      kind: slot.startsWith("owned-") ? "owned" : "matrix",
      connection: "connected",
    }, binding, (ref) => openWebAgentRow(ref, ref.runtimeSlot));
    if (!source) {
      // The binding ended between render and the click: the New… menu stays, with a message.
      toast.error("Couldn't reach this computer. Try again.");
      return null;
    }
    return <SourcedTerminalChooser source={source} shellShortcut="Alt+Shift+T" onManage={onManage}
      onError={() => toast.error("Couldn't start that terminal.")} />;
  };
}
