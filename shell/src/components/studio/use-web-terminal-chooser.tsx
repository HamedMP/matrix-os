"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useComputerBinding, type ComputerBinding } from "@matrix-os/ui/computers";
import { computerIdentityStore, hostedTerminalChooserSource, SourcedTerminalChooser, TerminalAgentChooser, type ComputerTerminalChooser } from "@matrix-os/ui/studio";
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
 * to its gateway). The chooser opens whatever the binding's state (t1jb: never skip it silently): while it connects
 * or can't be reached it says so and Shell opens a plain terminal; once bound the agents appear. Undefined only when
 * signed out, so New terminal opens a plain terminal as before.
 */
export function useWebTerminalChooser({ onManage, onPlainShell }: { onManage(): void; onPlainShell(): void }): (() => ReactNode) | undefined {
  const state = useComputerBinding();
  if (state.status === "unbound" && state.reason === "signed_out") return undefined;
  return () => <WebTerminalChooserPanel onManage={onManage} onPlainShell={onPlainShell} />;
}

const onLaunchError = () => toast.error("Couldn't start that terminal.");

/** Follows the binding while open: pending or unreachable shows a note and a plain Shell; bound shows the full chooser. */
function WebTerminalChooserPanel({ onManage, onPlainShell }: { onManage(): void; onPlainShell(): void }) {
  const state = useComputerBinding();
  if (state.status === "bound") return <BoundWebTerminalChooser key={state.binding.generation} binding={state.binding} onManage={onManage} />;
  const connecting = state.status === "connecting";
  // While connecting, Web's binding id is the gateway address, so this falls back to 'This computer' until it binds.
  return <TerminalAgentChooser computer={{ id: state.computerId, name: computerIdentityStore.nameOf(state.computerId, "This computer"), kind: "matrix", connection: connecting ? "reconnecting" : "offline" }} agents={[]}
    note={connecting ? "Connecting to this computer… agents appear when it's ready." : "Couldn't reach this computer. Shell still opens a terminal."}
    shellAvailable shellShortcut="Alt+Shift+T" onShell={onPlainShell} onStart={() => undefined} onManage={onManage} />;
}

function BoundWebTerminalChooser({ binding, onManage }: { binding: ComputerBinding; onManage(): void }) {
  const slot = binding.target.runtimeSlot;
  const [source] = useState(() => hostedTerminalChooserSource({
    id: binding.computerId,
    name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot),
    kind: slot.startsWith("owned-") ? "owned" : "matrix",
    connection: "connected",
  }, binding, (ref) => openWebAgentRow(ref, ref.runtimeSlot)));
  if (!source) return <TerminalAgentChooser computer={{ id: binding.computerId, name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot), kind: "matrix", connection: "offline" }} agents={[]}
    onShell={() => undefined} onStart={() => undefined} onManage={onManage} />;
  return <SourcedTerminalChooser source={source} shellShortcut="Alt+Shift+T" onManage={onManage} onError={onLaunchError} />;
}
