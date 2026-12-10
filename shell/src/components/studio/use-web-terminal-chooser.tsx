"use client";

import type { ReactNode } from "react";
import { toast } from "sonner";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { computerIdentityStore, hostedTerminalChooserSource, SourcedTerminalChooser, type ComputerTerminalChooser } from "@matrix-os/ui/studio";
import { openWebAgentRow } from "@/components/agents/open-web-agent-row";

/**
 * Item 7 (t1jb): a sidebar computer row's "+" opens 25.1's chooser for the computer this document is bound to (the row
 * `thisComputerId` stands for it, or the binding's own id). Other rows get null and keep the New… menu. The source is
 * built when the menu opens, so an ended binding reports onError instead of launching elsewhere.
 */
export function useWebRowTerminalChooser({ onManage, thisComputerId }: { onManage(): void; thisComputerId: string }): (computerId: string) => ComputerTerminalChooser | null {
  const state = useComputerBinding();
  const binding = state.status === "bound" ? state.binding : null;
  return (computerId) => {
    if (!binding || (computerId !== thisComputerId && computerId !== binding.computerId)) return null;
    return {
      onManage,
      onError: () => toast.error("Couldn't start that terminal."),
      source: () => {
        const slot = binding.target.runtimeSlot;
        return hostedTerminalChooserSource({
          id: binding.computerId,
          name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot),
          kind: slot.startsWith("owned-") ? "owned" : "matrix",
          connection: "connected",
        }, binding, (ref) => openWebAgentRow(ref, ref.runtimeSlot));
      },
    };
  };
}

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
