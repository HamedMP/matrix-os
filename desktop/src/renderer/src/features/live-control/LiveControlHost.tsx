import { LiveControl, LiveControlTargetPicker, createLiveControlMic, resolveLiveControlWorkletUrl, type LiveControlPorts } from "@matrix-os/ui/live-control";
import { useEffect, useState } from "react";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { useDesktopSurfaces } from "../../stores/desktop-surfaces";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { OWNED_SHORTCUT_EVENT } from "../mission-control/shortcuts";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";
import { loadDesktopLiveControlCapabilities } from "./capabilities";
import { buildLiveControlWsUrl } from "./live-control-url";
import { useMacScreen } from "./use-mac-screen";


function showBrowser(): void {
  const tabId = useTabs.getState().openTab({ kind: "app", slug: "browser-lab", appIdentity: "matrix-browser", title: "Browser" });
  useDesktopSurfaces.getState().activateSurface(tabId);
}

/** Native app views paint above the renderer, so the open bar holds an overlay lease to stay visible. */
function LiveControlOverlayLease() {
  const acquireRendererOverlay = useUi((state) => state.acquireRendererOverlay);
  const releaseRendererOverlay = useUi((state) => state.releaseRendererOverlay);
  useEffect(() => {
    acquireRendererOverlay();
    return releaseRendererOverlay;
  }, [acquireRendererOverlay, releaseRendererOverlay]);
  return null;
}

/**
 * Live Control on Electron Desktop. The bar is the shared one the web shell
 * mounts; this host supplies the gateway connection (the trusted core adds the
 * credential), the microphone, the Talk shortcut and room above native app views.
 */
export default function LiveControlHost() {
  const status = useConnection((state) => state.status);
  const api = useConnection((state) => state.api);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const [featureFlags] = useState(createDesktopFeatureFlagSource);
  const [mic] = useState(() => createLiveControlMic({ workletUrl: resolveLiveControlWorkletUrl() }));
  const [toggle, setToggle] = useState({ seq: 0, voice: true });
  const mac = useMacScreen();

  useEffect(() => {
    const onShortcut = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; phase?: string }>).detail;
      if (detail?.id === "voice.talk" && detail.phase === "down") setToggle((current) => ({ seq: current.seq + 1, voice: true }));
    };
    window.addEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
    return () => window.removeEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
  }, []);
  if (status !== "signed-in" || !api || !platformHost) return null;
  const ports: LiveControlPorts = {
    openSocket: async () => new WebSocket(buildLiveControlWsUrl(platformHost, runtimeSlot)),
    mic,
    // Only the Browser can be opened by name here so far; other apps report that they could not be.
    runShellAction: (_kind, target) => { if (!/^(matrix )?browser$/i.test(target.trim())) return false; showBrowser(); return true; },
    onSessionStart: showBrowser,
    // An app on this Mac, when the owner picked one; otherwise the Matrix Browser.
    screen: mac.screen,
  };
  const picker = mac.supported ? (
    <LiveControlTargetPicker value={mac.value} targets={mac.targets} onChange={mac.select} onOpen={() => { void mac.refresh(); }}
      notice={mac.needsPermission ? { text: "To control apps on this Mac, allow Matrix OS under Accessibility in System Settings, then pick the app again.", action: "Open System Settings", onAction: mac.openSettings } : undefined} />
  ) : undefined;
  return <LiveControl key={`${platformHost}:${runtimeSlot}:${authGeneration}`} ports={ports} loadCapabilities={(signal) => loadDesktopLiveControlCapabilities(api, signal)} featureFlags={featureFlags}
    zIndex={DESKTOP_Z_INDEX.liveControl} toggle={toggle} whileOpen={LiveControlOverlayLease} shortcutHint="⌘⇧Space" launcherExtra={picker} />;
}
