"use client";

import { useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { bindingFromKeyEvent, SHORTCUT_ACTIONS } from "@matrix-os/contracts/keyboard-shortcuts";
import { MatrixAgentPanel, matrixAgentStore, type MatrixAgentBodyProps } from "@matrix-os/ui/matrix-agent";
import { isMacPlatform, studioCommands } from "@matrix-os/ui/studio";

export const WEB_AGENT_PANEL = "voice-dock";
export const DOCK_COMMAND = "ws14.matrix-agent.dock";
const dockKeys = SHORTCUT_ACTIONS.find(action => action.id === "agent.side-panel")!.defaults;

// The registry tab and the chat host are siblings. Only the currently mounted tab supplies a portal target.
const useOutlet = create<{ node: HTMLDivElement | null }>(() => ({ node: null }));
function bindOutlet(node: HTMLDivElement | null) {
  if (!node) return;
  useOutlet.setState({ node });
  return () => { if (useOutlet.getState().node === node) useOutlet.setState({ node: null }); };
}

export function ShellMatrixAgentPanelSlot() {
  return <div ref={bindOutlet} />;
}

export function requestWebAgentPanel(openRightPanel: (tab: string) => void) {
  openRightPanel(WEB_AGENT_PANEL);
  const agent = matrixAgentStore.getSnapshot();
  if (useOutlet.getState().node?.isConnected && !(agent.open && agent.surface === "panel")) {
    matrixAgentStore.open({ surface: "panel" });
  }
}

export function ShellMatrixAgentPanel(props: MatrixAgentBodyProps) {
  const node = useOutlet(state => state.node);
  useEffect(() => {
    const platform = isMacPlatform() ? "mac" : "other";
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.getModifierState("AltGraph")) return;
      const binding = bindingFromKeyEvent(event, platform);
      if (!binding || !dockKeys[platform].includes(binding)) return;
      const command = studioCommands.get(DOCK_COMMAND);
      if (command) { event.preventDefault(); command.run(); }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useLayoutEffect(() => {
    if (!node) return;
    matrixAgentStore.open({ surface: "panel" });
    return () => {
      if (matrixAgentStore.getSnapshot().surface === "panel") {
        matrixAgentStore.close();
        matrixAgentStore.setSurface("overlay");
      }
    };
  }, [node]);
  return node ? createPortal(<MatrixAgentPanel {...props} />, node) : null;
}
