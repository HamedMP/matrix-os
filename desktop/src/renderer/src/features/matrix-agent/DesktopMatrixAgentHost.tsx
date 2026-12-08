import { useCallback, useEffect, useMemo } from "react";
import { MatrixAgentOverlay, MinimizedRabbit, matrixAgentStore, useMatrixAgentInboxFeed, useMatrixAgentShortcut, type AgentInboxTarget } from "@matrix-os/ui/matrix-agent";
import { OWNED_SHORTCUT_EVENT } from "../mission-control/shortcuts";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { invoke } from "../../lib/operator";
import { openCodingAgentThread } from "../../lib/project-chat";
import { openTerminalSession } from "../mission-control/navigation-roots";
import { useConnection } from "../../stores/connection";
import { useNativeDesktopMode } from "../../stores/native-desktop-mode";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { useHermesChat } from "../../stores/hermes-chat";
import { useUi } from "../../stores/ui";
import { talkStore, useTalk } from "@matrix-os/ui/voice";
import { useMatrixAgent } from "@matrix-os/ui/matrix-agent";
import { openProviderSettings } from "../settings/open-provider-settings";
import { desktopMatrixAgentPort, overlayTranscript } from "./desktop-matrix-agent-port";
import { useActiveTalkController } from "@matrix-os/ui/voice";
import DesktopTalkLayer from "../voice/DesktopTalkLayer";
import { useDesktopMatrixAgentEnabled } from "./use-desktop-matrix-agent-enabled";

function openTarget(target: AgentInboxTarget | undefined): void {
  if (!target) return;
  if (target.kind === "thread") { void openCodingAgentThread(target.threadId); return; }
  openTerminalSession(target.key);
}

/**
 * Mounted once inside the signed-in Electron shell: feeds the one agent store the
 * top-bar rabbit, the minimized rabbit and the overlay all read, and renders the
 * minimized rabbit.
 */
export default function DesktopMatrixAgentHost() {
  const enabled = useDesktopMatrixAgentEnabled();
  const generation = useConnection((state) => state.authGeneration);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  return enabled ? <EnabledHost key={`${generation}:${runtimeSlot}`} generation={generation} runtimeSlot={runtimeSlot} /> : null;
}

function EnabledHost({ generation, runtimeSlot }: { generation: number; runtimeSlot: string }) {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const mode = useNativeDesktopMode((state) => state.mode);
  const load = useCallback(() => {
    // Only the computer this host was keyed to may feed the store.
    if (useConnection.getState().authGeneration !== generation || useConnection.getState().runtimeSlot !== runtimeSlot) return Promise.reject(new Error("Runtime changed"));
    return invoke("runtime:get-summary", {});
  }, [generation, runtimeSlot]);
  useMatrixAgentInboxFeed({ load, terminalTabs });
  useMatrixAgentShortcut();
  // Owner-specific state never crosses an account or computer switch (this host is keyed to it).
  useEffect(() => () => { matrixAgentStore.reset(); talkStore.dispatch({ type: "close" }); }, []);
  // Native app and browser views paint above the renderer; hold the overlay lease while
  // the agent or the talk bar must show above them.
  const agentOpen = useMatrixAgent((snapshot) => snapshot.open);
  const talkOpen = useTalk((state) => state.open);
  useEffect(() => {
    if (!agentOpen && !talkOpen) return;
    useUi.getState().acquireRendererOverlay();
    return () => useUi.getState().releaseRendererOverlay();
  }, [agentOpen, talkOpen]);
  useEffect(() => {
    // On macOS the main process takes Cmd+J before the page and announces agent.toggle.
    const onShortcut = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: unknown }>).detail;
      if (detail?.id === "agent.toggle") matrixAgentStore.toggle();
    };
    window.addEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
    return () => window.removeEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
  }, []);
  const messages = useHermesChat((state) => state.messages);
  const working = useHermesChat((state) => state.status !== "idle");
  const transcript = useMemo(() => overlayTranscript(messages), [messages]);
  const talk = useActiveTalkController();
  const startTalk = useMemo(() => (talk ? () => { matrixAgentStore.close(); void talk.start(); } : undefined), [talk]);
  return <>
    <MinimizedRabbit view={mode === "canvas" ? "canvas" : "desktop"} zIndex={DESKTOP_Z_INDEX.matrixAgent} onOpenTarget={openTarget} />
    <MatrixAgentOverlay port={desktopMatrixAgentPort} zIndex={DESKTOP_Z_INDEX.matrixAgent} transcript={transcript} working={working} onChangeModel={openProviderSettings} onTalk={startTalk} />
    <DesktopTalkLayer />
  </>;
}
