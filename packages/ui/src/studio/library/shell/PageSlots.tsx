"use client";

import { useState } from "react";
import { SquareTerminal } from "lucide-react";
import type { TerminalChooserSource } from "../../shell/SourcedTerminalChooser";
import { LibraryPageSlot, isLibraryPage } from "../pages/LibraryPageSlot";
import { SessionMark } from "../sessions";
import { Flyout, Row, Sheet } from "../ui";
import type { LibraryRenderState } from "./index";

type PageServices = Omit<Parameters<typeof LibraryPageSlot>[0], "state" | "dialogOnly">;

export function libraryPageSlots(services: PageServices) {
  return {
    renderPage: (state: LibraryRenderState) => isLibraryPage(state.route)
      ? <LibraryPageSlot state={state} {...services} /> : null,
    renderDialogs: (state: LibraryRenderState) => state.dialog && !isLibraryPage(state.route)
      ? <LibraryPageSlot state={state} {...services} dialogOnly /> : null,
  };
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
    <Sheet title="New agent" onClose={close}>
      {menu.source.offered.map(agent => <Row key={agent} onClick={() => {
        close();
        void menu.source.create(agent).catch((error: unknown) => {
          console.warn("[studio] Agent launch failed", error instanceof Error ? error.name : "UnknownError");
          reportError("Could not start this agent.");
        });
      }}><SessionMark driver={agent} label={agent} size={16} />{agent === "opencode" ? "OpenCode" : agent.charAt(0).toUpperCase() + agent.slice(1)}</Row>)}
      <Row onClick={() => {
        close();
        void menu.source.create("shell").catch((error: unknown) => {
          console.warn("[studio] Terminal launch failed", error instanceof Error ? error.name : "UnknownError");
          reportError("Could not start this terminal.");
        });
      }}><SquareTerminal />Shell</Row>
    </Sheet>
  </Flyout>;
  return { open, overlay };
}
