import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { MatrixAgentOverlay, MinimizedRabbit, matrixAgentStore, overlayTalkAction, useMatrixAgentInboxFeed, type AgentInboxTarget } from "@matrix-os/ui/matrix-agent";
import { OWNED_SHORTCUT_EVENT } from "../mission-control/shortcuts";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { invoke } from "../../lib/operator";
import { openCodingAgentThread } from "../../lib/project-chat";
import { openTerminalSession } from "../mission-control/navigation-roots";
import { useConnection } from "../../stores/connection";
import { useNativeDesktopMode } from "../../stores/native-desktop-mode";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { useUi } from "../../stores/ui";
import { talkStore, useTalk } from "@matrix-os/ui/voice";
import { useMatrixAgent } from "@matrix-os/ui/matrix-agent";
import { openProviderSettings } from "../settings/open-provider-settings";
import { desktopMatrixAgentPort } from "./desktop-matrix-agent-port";
import { useActiveTalkController, useTalkNotice } from "@matrix-os/ui/voice";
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
interface HostProps {
  showMinimizedRabbit?: boolean;
  onboardingContent?: ReactNode;
}

export default function DesktopMatrixAgentHost({ showMinimizedRabbit = true, onboardingContent }: HostProps) {
  const enabled = useDesktopMatrixAgentEnabled();
  const generation = useConnection((state) => state.authGeneration);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  return enabled ? <EnabledHost key={`${generation}:${runtimeSlot}`} generation={generation} runtimeSlot={runtimeSlot} showMinimizedRabbit={showMinimizedRabbit} onboardingContent={onboardingContent} /> : null;
}

function EnabledHost({ generation, runtimeSlot, showMinimizedRabbit, onboardingContent }: HostProps & { generation: number; runtimeSlot: string }) {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const mode = useNativeDesktopMode((state) => state.mode);
  const load = useCallback(() => {
    // Only the computer this host was keyed to may feed the store.
    if (useConnection.getState().authGeneration !== generation || useConnection.getState().runtimeSlot !== runtimeSlot) return Promise.reject(new Error("Runtime changed"));
    return invoke("runtime:get-summary", {});
  }, [generation, runtimeSlot]);
  useMatrixAgentInboxFeed({ load, terminalTabs });
  // No fixed ⌘J listener here: main matches the owner's (re)bound key and announces agent.toggle.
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
  const talk = useActiveTalkController();
  const talkNotice = useTalkNotice();
  const startTalk = useMemo(() => overlayTalkAction(talk, () => matrixAgentStore.close()), [talk]);
  return <>
    {showMinimizedRabbit ? <MinimizedRabbit view={mode === "canvas" ? "canvas" : "desktop"} zIndex={DESKTOP_Z_INDEX.matrixAgent} onOpenTarget={openTarget} /> : null}
    <MatrixAgentOverlay port={desktopMatrixAgentPort} onboardingContent={onboardingContent} zIndex={DESKTOP_Z_INDEX.matrixAgent} onChangeModel={openProviderSettings} onTalk={startTalk} talkNotice={talkNotice} />
    <DesktopTalkLayer />
  </>;
}
