"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useTerminalControls } from "@matrix-os/ui";
import type { Terminal } from "@xterm/xterm";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { getGatewayUrl } from "@/lib/gateway";
import { createWebTerminalControlsTransport } from "./terminal-controls-transport";
import { listenTerminalPaneActions } from "./terminal-pane-actions";
import { isAppleCommandPlatform } from "./terminal-xterm-runtime";
import { StudioClientPaneActionsContext, StudioPaneChromeContext } from "./studio-pane-chrome";

export function useWebTerminalControls(options: {
  paneId: string;
  sessionName: string | null;
  enabled: boolean;
  wsRef: RefObject<WebSocket | null>;
  termRef: RefObject<Terminal | null>;
}) {
  const { wsRef, termRef, paneId } = options;
  const gatewayUrl = getGatewayUrl();
  // Studio: pane keys and menu actions run on the Terminal tab's own pane tree, not the computer's Zellij panes.
  const clientPanes = useContext(StudioClientPaneActionsContext);
  const transport = useMemo(() => {
    const web = createWebTerminalControlsTransport(gatewayUrl);
    return clientPanes ? { ...web, paneAction: async (_session: string, action: TerminalPaneAction) => { clientPanes(paneId, action); return {}; } } : web;
  }, [gatewayUrl, clientPanes, paneId]);
  const sendInput = useCallback((data: string) => {
    const socket = wsRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "input", data }));
  }, [wsRef]);
  const focus = useCallback(() => termRef.current?.focus(), [termRef]);
  const controls = useTerminalControls({
    sessionName: options.sessionName,
    enabled: options.enabled,
    isMac: typeof navigator !== "undefined" && isAppleCommandPlatform(navigator.platform),
    transport, sendInput, focus,
  });
  const latestControls = useRef(controls);
  useLayoutEffect(() => { latestControls.current = controls; }, [controls]);
  const handleKeyEvent = useCallback((event: KeyboardEvent) => latestControls.current.handleKeyEvent(event), []);
  useEffect(() => listenTerminalPaneActions(paneId, (action) => {
    if (clientPanes) clientPanes(paneId, action);
    else void latestControls.current.runAction(action);
  }), [paneId, clientPanes]);
  // Figma 19.5: in Studio, right-click in the terminal opens the pane menu, not the terminal's own Copy/Paste menu.
  const paneMenu = useContext(StudioPaneChromeContext) !== null;
  return { controls, handleKeyEvent, paneMenu };
}
