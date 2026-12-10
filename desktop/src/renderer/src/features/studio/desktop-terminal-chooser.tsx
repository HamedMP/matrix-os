import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { TerminalRef } from "@matrix-os/contracts";
import { useComputerBinding, type ComputerBinding } from "@matrix-os/ui/computers";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import {
  computerIdentityStore, hostedTerminalChooserSource, SourcedTerminalChooser, TerminalAgentChooser,
  type ComputerTerminalChooser, type TerminalChooserComputer, type TerminalChooserSource,
} from "@matrix-os/ui/studio";
import type { LocalTerminalAgent } from "../../../../shared/local-terminals";
import { invoke } from "../../lib/operator";
import { openAgentTerminal } from "../agents/open-agent-terminal";
import { openExistingStudioTerminalTab, openLocalTerminalTab } from "../terminal/open-single-terminal-tab";
import { openNewStudioTerminal, type NewTerminalTarget } from "./studio-actions";

/** The agents This computer's terminal can start (local-terminal:create's agent list). */
const LOCAL_AGENTS: readonly LocalTerminalAgent[] = ["claude", "codex", "opencode", "pi"];
const isLocalAgent = (agent: string): agent is LocalTerminalAgent => (LOCAL_AGENTS as readonly string[]).includes(agent);

function openHostedChooserTerminal({ workspaceId, tabId, runtimeSlot, titleHint }: TerminalRef & { runtimeSlot: string; titleHint?: string }): Promise<void> {
  return openAgentTerminal({ kind: "terminal", workspaceId, tabId }, runtimeSlot, (sessionName) =>
    openExistingStudioTerminalTab(sessionName, titleHint));
}

export interface LocalChooserDeps {
  /** local-terminal:agents: what the login shell can start (aa54a2d465). */
  agents(): Promise<{ status: string; agents?: Record<LocalTerminalAgent, boolean> }>;
  /** Opens a local terminal tab; it reports its own failure. */
  open(machine: undefined, options: { agent?: LocalTerminalAgent }): Promise<boolean>;
}

const LOCAL_DEPS: LocalChooserDeps = {
  agents: () => invoke("local-terminal:agents", {}),
  open: (machine, options) => openLocalTerminalTab(machine, options),
};

/** This computer's 25.1 source: the login shell's check for rows, local-terminal:create for launches. */
export function localTerminalChooserSource(computer: TerminalChooserComputer, deps: LocalChooserDeps = LOCAL_DEPS): TerminalChooserSource {
  return {
    computer,
    offered: LOCAL_AGENTS,
    async inventory() {
      const result = await deps.agents();
      // A check that can't run leaves every agent unknown, so still startable (aa54a2d465's rule).
      if (result.status !== "ready" || !result.agents) return {};
      const found = result.agents;
      return Object.fromEntries(LOCAL_AGENTS.map((agent) => [agent, found[agent] ? "installed" : "missing"]));
    },
    async create(agent) {
      if (agent !== "shell" && !isLocalAgent(agent)) throw new Error("Agent unavailable on this computer");
      await deps.open(undefined, agent === "shell" ? {} : { agent });
    },
  };
}

/**
 * Item 7 (t1jb): a sidebar computer row's "+" opens 25.1's chooser for that row: This computer through local IPC, the
 * connected Matrix computer through WS-1's binding when it is bound to that row (its pane opens via openAgentTerminal).
 * Other rows get null and keep the New… menu. Each source is built when the menu opens.
 */
export function useDesktopRowTerminalChooser({ onManage }: { onManage(): void }): (computerId: string) => ComputerTerminalChooser | null {
  const state = useComputerBinding();
  const binding = state.status === "bound" ? state.binding : null;
  return (computerId) => {
    const onError = () => toast.error("Couldn't start that terminal.");
    if (computerId === STUDIO_LOCAL_COMPUTER_ID) {
      return { onManage, onError, source: () => localTerminalChooserSource({ id: STUDIO_LOCAL_COMPUTER_ID, name: computerIdentityStore.nameOf(STUDIO_LOCAL_COMPUTER_ID, "This computer"), kind: "local", connection: "connected" }) };
    }
    if (!binding || binding.computerId !== computerId) return null;
    return {
      onManage, onError,
      source: () => {
        const slot = binding.target.runtimeSlot;
        return hostedTerminalChooserSource({
          id: binding.computerId,
          name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot),
          kind: slot.startsWith("owned-") ? "owned" : "matrix",
          connection: "connected",
        }, binding, openHostedChooserTerminal);
      },
    };
  };
}

/**
 * Electron's New… › New terminal chooser (Figma 25.1). Uses the same computer selection as the shell shortcut.
 * This computer uses local IPC and the connected Matrix computer uses its canonical binding. SSH keeps its existing
 * shell action while inventory is unavailable.
 */
export function useDesktopTerminalChooser({ target, computerId, onManage, shellShortcut }: {
  target: NewTerminalTarget;
  computerId: string;
  onManage(): void;
  shellShortcut?: string;
}): (() => ReactNode) | undefined {
  const state = useComputerBinding();
  const onError = () => toast.error("Couldn't start that terminal.");
  if (target.kind === "local" && !target.machine) {
    return () => <SourcedTerminalChooser shellShortcut={shellShortcut} onManage={onManage} onError={onError}
      source={localTerminalChooserSource({ id: "local", name: computerIdentityStore.nameOf("local", "This computer"), kind: "local", connection: "connected" })} />;
  }
  if (target.kind !== "matrix" || (state.status === "unbound" && state.reason === "signed_out")) return undefined;
  // t1jb: never skip the chooser silently. The panel follows the binding while open: connecting or unreachable says so
  // and Shell opens the plain Studio terminal; once bound to this window's computer the agents appear.
  return () => <DesktopMatrixChooserPanel computerId={computerId} shellShortcut={shellShortcut} onManage={onManage} onError={onError} />;
}

function DesktopMatrixChooserPanel({ computerId, shellShortcut, onManage, onError }: { computerId: string; shellShortcut?: string; onManage(): void; onError(): void }) {
  const state = useComputerBinding();
  if (state.status === "bound" && state.binding.computerId === computerId) {
    return <BoundDesktopChooser key={state.binding.generation} binding={state.binding} shellShortcut={shellShortcut} onManage={onManage} onError={onError} />;
  }
  const connecting = state.status === "connecting";
  return <TerminalAgentChooser computer={{ id: computerId, name: computerIdentityStore.nameOf(computerId, "This computer"), kind: "matrix", connection: connecting ? "reconnecting" : "offline" }} agents={[]}
    note={connecting ? "Connecting to this computer… agents appear when it's ready." : "Couldn't reach this computer. Shell still opens a terminal."}
    shellAvailable shellShortcut={shellShortcut} onShell={() => { void openNewStudioTerminal(); }} onStart={() => undefined} onManage={onManage} />;
}

function BoundDesktopChooser({ binding, shellShortcut, onManage, onError }: { binding: ComputerBinding; shellShortcut?: string; onManage(): void; onError(): void }) {
  const slot = binding.target.runtimeSlot;
  const [source] = useState(() => hostedTerminalChooserSource({
    id: binding.computerId,
    name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot),
    kind: slot.startsWith("owned-") ? "owned" : "matrix",
    connection: "connected",
  }, binding, openHostedChooserTerminal));
  if (!source) return <TerminalAgentChooser computer={{ id: binding.computerId, name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot), kind: "matrix", connection: "offline" }} agents={[]}
    onShell={() => undefined} onStart={() => undefined} onManage={onManage} />;
  return <SourcedTerminalChooser source={source} shellShortcut={shellShortcut} onManage={onManage} onError={onError} />;
}
