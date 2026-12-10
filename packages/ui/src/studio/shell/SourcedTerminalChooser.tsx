import { useEffect, useState, type ReactNode } from "react";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import type { MenuEntry } from "./Menu.js";
import type { ComputerBinding } from "../../computers/computer-binding.js";
import { bindTerminalChooser, isTerminalAgentId, TERMINAL_AGENT_OPTIONS } from "../../terminal/agent-launch.js";
import type { AgentMarkKind } from "../primitives/primitive-model.js";
import { TerminalAgentChooser, terminalChooserAgents, type TerminalChooserComputer } from "./TerminalAgentChooser.js";

type InventoryStates = Partial<Record<AgentMarkKind, "installed" | "missing" | "unknown">>;

/**
 * Where one 25.1 chooser reads and launches: the selected computer's inventory and create. Built when the chooser
 * opens, so a selection change afterwards can't redirect it. `install` only where the computer has a visible installer.
 */
export interface TerminalChooserSource {
  computer: TerminalChooserComputer;
  /** The agents this computer's catalog can launch at all. */
  offered: readonly AgentMarkKind[];
  inventory(signal: AbortSignal): Promise<InventoryStates>;
  /** Starts the terminal on `computer` and opens it in this host. */
  create(agent: AgentMarkKind | "shell"): Promise<void>;
  installers?: Partial<Record<AgentMarkKind, string>>;
  install?(agent: AgentMarkKind): Promise<void>;
}

/**
 * A Matrix computer's source through WS-1's bindTerminalChooser: inventory and create on the exact binding the chooser
 * opened with; `open` hands the returned pane to the host (openWebAgentTerminal / openAgentTerminal). Null when the
 * binding names another computer or has ended.
 */
export function hostedTerminalChooserSource(
  computer: TerminalChooserComputer,
  binding: ComputerBinding,
  open: (ref: { computerId: string; runtimeSlot: string; workspaceId: string; tabId: string; titleHint?: string }) => void | Promise<void>,
): TerminalChooserSource | null {
  const client = bindTerminalChooser(computer.id, binding);
  if (!client) return null;
  return {
    computer,
    offered: TERMINAL_AGENT_OPTIONS.map((option) => option.id),
    async inventory(signal) {
      return Object.fromEntries((await client.inventory(signal)).map((status) => [status.id, status.installState]));
    },
    async create(agent) {
      if (agent !== "shell" && !isTerminalAgentId(agent)) throw new Error("Terminal agent unavailable");
      const ref = await client.create(agent);
      const titleHint = TERMINAL_AGENT_OPTIONS.find(({ id }) => id === agent)?.shortLabel;
      await open(titleHint ? { ...ref, titleHint } : ref);
    },
  };
}

export interface SourcedTerminalChooserProps {
  source: TerminalChooserSource;
  shellShortcut?: string;
  onManage(): void;
  /** A failed create or install; the host shows its own message. */
  onError(): void;
}

/** 25.1 for one opening: reads the source's inventory once (cancelled when the menu closes) and launches through it. */
export function SourcedTerminalChooser({ source, shellShortcut, onManage, onError }: SourcedTerminalChooserProps) {
  const [opened] = useState(source);
  const [states, setStates] = useState<InventoryStates | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    opened.inventory(controller.signal).then(setStates, (err: unknown) => {
      if (controller.signal.aborted) return;
      // An inventory that can't be read leaves every agent startable (Couldn't check), as on This computer.
      console.warn("[studio] terminal chooser inventory failed", err instanceof Error ? err.name : "unknown");
      setStates({});
    });
    return () => controller.abort();
  }, [opened]);
  const run = (action: Promise<void>) => {
    action.catch((err: unknown) => {
      console.warn("[studio] terminal chooser launch failed", err instanceof Error ? err.name : "unknown");
      onError();
    });
  };
  return (
    <TerminalAgentChooser computer={opened.computer} shellShortcut={shellShortcut} onManage={onManage}
      agents={terminalChooserAgents({ offered: opened.offered, states, installers: opened.install ? opened.installers : undefined })}
      onShell={() => run(opened.create("shell"))}
      onStart={(_computerId, agent) => run(opened.create(agent))}
      onInstall={opened.install ? (_computerId, agent) => run(opened.install!(agent)) : undefined} />
  );
}

/** What a host hands a sidebar computer row whose "+" opens the chooser (item 7): the source taken at open, and handlers. */
export interface ComputerTerminalChooser {
  source: () => TerminalChooserSource | null;
  onManage(): void;
  onError(): void;
  shellShortcut?: string;
}

/** An entry under the chooser (a computer row's other New… items: New folder, From a Git URL). */
/** A New… entry under the chooser; the menu's own entry shape, so the two can't drift (fid-harness). */
export type TerminalChooserFooterEntry = Pick<MenuEntry, "id" | "label" | "icon" | "onSelect">;

export interface SourcedTerminalChooserMenuProps extends Omit<SourcedTerminalChooserProps, "source"> {
  /** The computer row's + ("new terminal on this computer"). */
  trigger: ReactNode;
  /** Called when the menu opens; null (no live binding for that computer) leaves the menu closed and reports onError. */
  source: () => TerminalChooserSource | null;
  align?: "start" | "end";
  container?: HTMLElement | null;
  /** The place's other New… entries, after the chooser, so a + that opens the chooser keeps them reachable. */
  footer?: readonly TerminalChooserFooterEntry[];
}

/** 25.1 opened straight from a computer row's + (t1jb): the source is taken when it opens. */
export function SourcedTerminalChooserMenu({ trigger, source, align = "start", container, footer, ...chooser }: SourcedTerminalChooserMenuProps) {
  const [opened, setOpened] = useState<TerminalChooserSource | null>(null);
  return (
    <DropdownPrimitive.Root modal={false} open={opened !== null} onOpenChange={(open) => {
      if (!open) { setOpened(null); return; }
      const next = source();
      if (next) setOpened(next);
      else chooser.onError();
    }}>
      <DropdownPrimitive.Trigger asChild>{trigger}</DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal container={container ?? undefined}>
        <DropdownPrimitive.Content className="st-root st-menu" aria-label="New terminal" align={align} sideOffset={4} collisionPadding={8}>
          {opened ? <SourcedTerminalChooser source={opened} {...chooser} /> : null}
          {opened && footer && footer.length > 0 ? (
            <>
              <DropdownPrimitive.Separator className="st-menu-separator" />
              {footer.map((entry) => (
                <DropdownPrimitive.Item key={entry.id} className="st-menu-item" onSelect={entry.onSelect}>
                  {entry.icon ? <entry.icon aria-hidden strokeWidth={1.75} /> : null}
                  <span className="st-menu-item-label">{entry.label}</span>
                </DropdownPrimitive.Item>
              ))}
            </>
          ) : null}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}
