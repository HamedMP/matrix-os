import type { ReactNode } from "react";
import { toast } from "sonner";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import {
  computerIdentityStore, hostedTerminalChooserSource, SourcedTerminalChooser,
  type ComputerTerminalChooser, type TerminalChooserComputer, type TerminalChooserSource,
} from "@matrix-os/ui/studio";
import type { LocalTerminalAgent } from "../../../../shared/local-terminals";
import { invoke } from "../../lib/operator";
import { useTabs } from "../../stores/tabs";
import { openAgentTerminal } from "../agents/open-agent-terminal";
import { openLocalTerminalTab } from "../terminal/open-single-terminal-tab";
import { resolveNewTerminalTarget, useStudioTarget } from "./studio-actions";

/** The agents This computer's terminal can start (local-terminal:create's agent list). */
const LOCAL_AGENTS: readonly LocalTerminalAgent[] = ["claude", "codex", "opencode", "pi"];
const isLocalAgent = (agent: string): agent is LocalTerminalAgent => (LOCAL_AGENTS as readonly string[]).includes(agent);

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
        }, binding, (ref) => openAgentTerminal({ kind: "terminal", workspaceId: ref.workspaceId, tabId: ref.tabId }, ref.runtimeSlot));
      },
    };
  };
}

/**
 * Electron's New… › New terminal chooser (Figma 25.1). Uses the same computer selection as the shell shortcut.
 * This computer uses local IPC and the connected Matrix computer uses its canonical binding. SSH keeps its existing
 * shell action while inventory is unavailable.
 */
export function useDesktopTerminalChooser({ onManage, shellShortcut }: { onManage(): void; shellShortcut?: string }): (() => ReactNode) | undefined {
  const selection = useStudioTarget((state) => state.selection);
  const currentComputerId = useStudioTarget((state) => state.currentComputerId);
  const activeTab = useTabs((state) => state.tabs.find((tab) => tab.id === state.activeTabId));
  const target = resolveNewTerminalTarget(selection, activeTab, currentComputerId);
  const state = useComputerBinding();
  const onError = () => toast.error("Couldn't start that terminal.");
  if (target.kind === "local" && !target.machine) {
    return () => <SourcedTerminalChooser shellShortcut={shellShortcut} onManage={onManage} onError={onError}
      source={localTerminalChooserSource({ id: "local", name: computerIdentityStore.nameOf("local", "This computer"), kind: "local", connection: "connected" })} />;
  }
  if (target.kind !== "matrix" || state.status !== "bound") return undefined;
  const binding = state.binding;
  if (selection !== "all" && binding.computerId !== selection) return undefined;
  return () => {
    const slot = binding.target.runtimeSlot;
    const source = hostedTerminalChooserSource({
      id: binding.computerId,
      name: computerIdentityStore.nameOf(binding.computerId, slot === "primary" ? "Main computer" : slot),
      kind: slot.startsWith("owned-") ? "owned" : "matrix",
      connection: "connected",
    }, binding, (ref) => openAgentTerminal({ kind: "terminal", workspaceId: ref.workspaceId, tabId: ref.tabId }, ref.runtimeSlot));
    if (!source) {
      toast.error("Couldn't reach this computer. Try again.");
      return null;
    }
    return <SourcedTerminalChooser source={source} shellShortcut={shellShortcut} onManage={onManage} onError={onError} />;
  };
}
