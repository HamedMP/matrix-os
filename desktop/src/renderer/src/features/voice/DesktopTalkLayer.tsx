import { useEffect, useMemo } from "react";
import { TalkBar, useTalkHost, useTalkShortcut, type VoiceTransport } from "@matrix-os/ui/voice";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { OWNED_SHORTCUT_EVENT } from "../mission-control/shortcuts";
import { createDesktopVoiceTransport } from "./desktop-voice-transport";

/** Talk mode for Electron Desktop, keyed to the connected computer. */
export default function DesktopTalkLayer() {
  const api = useConnection((state) => state.api);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const transport = useMemo(() => (api ? createDesktopVoiceTransport({ api, platformHost, runtimeSlot }) : null), [api, platformHost, runtimeSlot]);
  if (!transport) return null;
  return <TalkLayer key={`${platformHost}:${runtimeSlot}`} transport={transport} />;
}

function TalkLayer({ transport }: { transport: VoiceTransport }) {
  const controller = useTalkHost({ transport, surface: "electron_desktop" });
  useTalkShortcut(controller);
  useEffect(() => {
    // The main process takes ⌘⇧Space before the page and announces voice.talk.
    const onShortcut = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: unknown }>).detail;
      if (detail?.id === "voice.talk") void (controller.isActive() ? controller.stop() : controller.start("hands_free"));
    };
    window.addEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
    return () => window.removeEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
  }, [controller]);
  return <TalkBar controller={controller} zIndex={DESKTOP_Z_INDEX.matrixAgent} />;
}
