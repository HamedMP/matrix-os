import { useState, type ReactNode } from "react";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import { ChevronRight, Download, Terminal } from "lucide-react";
import type { StudioComputerIconKind } from "../icon-map.js";
import { HerdrAgentMark } from "../../terminal/HerdrAgentMark.js";
import { Kbd } from "../primitives/Kbd.js";
import { MachineChip } from "../primitives/MachineChip.js";
import type { AgentMarkKind, MachineConnection } from "../primitives/primitive-model.js";

/** What the selected computer reports for one agent: `unknown` means the check failed, so the agent stays startable. */
export type TerminalChooserAgentState = "installed" | "missing" | "checking" | "unknown";

export interface TerminalChooserAgent {
  id: AgentMarkKind;
  label: string;
  state: TerminalChooserAgentState;
  /** A missing agent this computer can install in a visible terminal (Antigravity's official installer). */
  installable?: boolean;
  /** After "Not installed · " for an installable agent: "official installer, about 40 s". */
  installNote?: string;
}

export interface TerminalChooserComputer {
  id: string;
  name: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
}

export interface TerminalAgentChooserProps {
  /** The computer the menu opened for. Every callback names it, even if the selection changes while the menu is open. */
  computer: TerminalChooserComputer;
  /** The agents the computer's catalog offers, in menu order; the host leaves out ones it can't launch at all. */
  agents: readonly TerminalChooserAgent[];
  /** Only when the host really binds it (Web can't use ⌘T). */
  shellShortcut?: string;
  onShell(computerId: string): void;
  onStart(computerId: string, agent: AgentMarkKind): void;
  /** Without it a missing agent only says so. */
  onInstall?(computerId: string, agent: AgentMarkKind): void;
  /** Settings › Agents & providers. */
  onManage(): void;
  /** A line under the header, e.g. while the computer is still connecting (t1jb: never skip the chooser silently). */
  note?: string;
  /** Shell can start even when the computer isn't reachable (the host's plain terminal path); defaults to reachable. */
  shellAvailable?: boolean;
}

function agentStatus(agent: TerminalChooserAgent, canInstall: boolean): string {
  switch (agent.state) {
    case "installed": return "Installed";
    case "checking": return "Checking…";
    case "unknown": return "Couldn't check";
    case "missing": return canInstall && agent.installNote ? `Not installed · ${agent.installNote}` : "Not installed";
  }
}

/**
 * Figma 25.1 Terminal + menu (3127:74396), the content of an open dropdown: L7.1 New… swaps to it for New terminal
 * (t1jb), and a computer row's + may open it directly (TerminalAgentChooserMenu). The computer is fixed when the
 * chooser opens; facts that arrive for another computer show as being checked.
 */
export function TerminalAgentChooser({ computer, agents, shellShortcut, onShell, onStart, onInstall, onManage, note, shellAvailable }: TerminalAgentChooserProps) {
  const [opened] = useState(computer);
  const current = computer.id === opened.id;
  // t22n: an unreachable computer can't start a terminal; say so rather than fail after the click.
  const reachable = opened.connection === "connected" || opened.connection === "reconnecting";
  return (
    <div className="st-terminal-chooser" role="none">
      <div className="st-terminal-chooser-head" role="none">
        <span>New terminal on</span>
        <MachineChip name={opened.name} kind={opened.kind} connection={opened.connection} />
      </div>
      {note ? <p className="st-terminal-chooser-note" role="note">{note}</p>
        : reachable ? null : <p className="st-terminal-chooser-note" role="note">Reconnect to start a terminal</p>}
      <DropdownPrimitive.Item className="st-menu-item st-terminal-chooser-row" data-testid="studio-terminal-shell" disabled={!(shellAvailable ?? reachable)} onSelect={() => onShell(opened.id)}>
        <HerdrAgentMark decorative size={14} />
        <span className="st-terminal-chooser-text"><span className="st-terminal-chooser-name">Shell</span></span>
        {shellShortcut ? <Kbd shortcut={shellShortcut} /> : null}
      </DropdownPrimitive.Item>
      {agents.map((listed) => {
        const agent: TerminalChooserAgent = current ? listed : { ...listed, state: "checking" };
        const canInstall = agent.state === "missing" && agent.installable === true && onInstall !== undefined;
        const blocked = !reachable || (agent.state === "missing" && !canInstall);
        return (
          <DropdownPrimitive.Item key={agent.id} className="st-menu-item st-terminal-chooser-row" data-agent-state={agent.state} disabled={blocked}
            aria-label={canInstall ? `Install ${agent.label}` : undefined}
            onSelect={() => (canInstall ? onInstall!(opened.id, agent.id) : onStart(opened.id, agent.id))}>
            <HerdrAgentMark agent={agent.id} decorative size={14} />
            <span className="st-terminal-chooser-text">
              <span className="st-terminal-chooser-name">{agent.label}</span>
              <span className="st-terminal-chooser-sub">{agentStatus(agent, canInstall)}</span>
            </span>
            {canInstall ? <span className="st-terminal-chooser-install" aria-hidden><Download strokeWidth={1.75} />Install</span> : null}
          </DropdownPrimitive.Item>
        );
      })}
      <DropdownPrimitive.Separator className="st-menu-separator" />
      <DropdownPrimitive.Item className="st-menu-item st-terminal-chooser-row" onSelect={onManage}>
        <Terminal aria-hidden strokeWidth={1.75} />
        <span className="st-terminal-chooser-text">
          <span className="st-terminal-chooser-name">Manage agents…</span>
          <span className="st-terminal-chooser-sub">Settings › Agents &amp; providers</span>
        </span>
        <ChevronRight aria-hidden strokeWidth={1.75} className="st-menu-item-chevron" />
      </DropdownPrimitive.Item>
    </div>
  );
}

export interface TerminalAgentChooserMenuProps extends TerminalAgentChooserProps {
  /** The computer row's + ("new terminal on this computer"). */
  trigger: ReactNode;
  align?: "start" | "end";
  container?: HTMLElement | null;
  /** Open on first render (the gallery fixture). */
  defaultOpen?: boolean;
}

/** 25.1 opened straight from a button: the sidebar computer row's + (t1jb). */
export function TerminalAgentChooserMenu({ trigger, align = "start", container, defaultOpen, ...chooser }: TerminalAgentChooserMenuProps) {
  return (
    <DropdownPrimitive.Root modal={false} defaultOpen={defaultOpen}>
      <DropdownPrimitive.Trigger asChild>{trigger}</DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal container={container ?? undefined}>
        <DropdownPrimitive.Content className="st-root st-menu" aria-label="New terminal" align={align} sideOffset={4} collisionPadding={8}>
          <TerminalAgentChooser {...chooser} />
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}

/** Figma 25.1's agent order. */
const CHOOSER_ORDER: readonly AgentMarkKind[] = ["claude", "codex", "opencode", "pi", "hermes", "antigravity"];
const CHOOSER_LABELS: Partial<Record<AgentMarkKind, string>> = {
  claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi", hermes: "Hermes", antigravity: "Antigravity",
};

/**
 * One computer's chooser rows: the agents its catalog offers, in Figma order, with the inventory's states (null while it
 * loads: Checking…; an agent it leaves out: unknown, so still startable). `installers` names the agents this computer
 * can install in a visible terminal, with the note shown after "Not installed · ".
 */
export function terminalChooserAgents(input: {
  offered: readonly AgentMarkKind[];
  states: Partial<Record<AgentMarkKind, "installed" | "missing" | "unknown">> | null;
  installers?: Partial<Record<AgentMarkKind, string>>;
}): TerminalChooserAgent[] {
  return CHOOSER_ORDER.filter((id) => input.offered.includes(id) && CHOOSER_LABELS[id]).map((id) => {
    const note = input.installers?.[id];
    return {
      id, label: CHOOSER_LABELS[id]!,
      state: input.states === null ? "checking" : input.states[id] ?? "unknown",
      ...(note !== undefined ? { installable: true, installNote: note } : {}),
    };
  });
}
