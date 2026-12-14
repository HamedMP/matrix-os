"use client";

import { SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { TERMINAL_AGENT_OPTIONS } from "../../../terminal/agent-launch";
import type { TerminalChooserSource } from "../../shell/SourcedTerminalChooser";
import { SessionMark } from "../sessions";
import { Flyout, Row, Sheet } from "../ui";

export function LibraryAgentChoices({ source, shell, shortcut, close, reportError }: {
  source: TerminalChooserSource | null;
  shell?: () => void;
  shortcut?: string;
  close: () => void;
  reportError: (message: string) => void;
}) {
  const started = useRef(false);
  const [inventory, setInventory] = useState<Awaited<ReturnType<TerminalChooserSource["inventory"]>>>();
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    void source.inventory(controller.signal).then(status => {
      if (!controller.signal.aborted) setInventory(status);
    }, (error: unknown) => {
      if (!controller.signal.aborted) console.warn("[studio] Agent inventory unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => controller.abort();
  }, [source]);

  function start(agent: Parameters<TerminalChooserSource["create"]>[0]) {
    if (started.current) return;
    started.current = true;
    close();
    if (source) {
      void source.create(agent).catch((error: unknown) => {
        console.warn("[studio] Terminal launch failed", error instanceof Error ? error.name : "UnknownError");
        reportError(agent === "shell" ? "Could not start this terminal." : "Could not start this agent.");
      });
    } else if (agent === "shell") shell?.();
  }

  return <Sheet title="New agent" onClose={close}>
    {source ? source.offered.filter(agent => agent !== "shell").map(agent => {
      const label = TERMINAL_AGENT_OPTIONS.find(option => option.id === agent)?.label ?? agent;
      return <Row key={agent} disabled={inventory?.[agent] === "missing"} onClick={() => start(agent)}>
        <SessionMark driver={agent} label={label} size={16} />{label}
      </Row>;
    }) : <p>Agents are unavailable on this computer.</p>}
    {(source || shell) && <Row onClick={() => start("shell")}><SquareTerminal />Shell{shortcut && <kbd>{shortcut}</kbd>}</Row>}
  </Sheet>;
}

export function useLibraryAgentLaunch(reportError: (message: string) => void) {
  const [menu, setMenu] = useState<{ anchor: HTMLElement; source: TerminalChooserSource; open: boolean }>();
  const close = () => setMenu(current => current?.open ? { ...current, open: false } : current);
  function open(source: TerminalChooserSource | null) {
    const anchor = document.activeElement;
    if (!source || !(anchor instanceof HTMLElement) || !anchor.closest(".st-lib-shell")) {
      reportError("Open the computer that runs this session to start an agent.");
      return;
    }
    setMenu({ anchor, source, open: true });
  }
  const overlay = menu && <Flyout anchor={menu.anchor} open={menu.open} label="New agent" onClose={close}>
    <LibraryAgentChoices key={menu.source.computer.id} source={menu.source} close={close} reportError={reportError} />
  </Flyout>;
  return { open, overlay };
}
