/**
 * WS-7's Studio registrations for Electron Desktop (program D12/D13), called once from
 * features/studio-registrations.ts with the shared Studio host.
 */
import { lazy } from "react";
import { Brain } from "lucide-react";
import { registerTabSurface, type StudioHost } from "@matrix-os/ui/studio";
import { BRAIN_BUILTIN_PATH, BRAIN_STUDIO_FLAG, registerBrainStudio as registerBrainEntries } from "@matrix-os/ui/brain-studio";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { isDesktopStudioFlagOn, useDesktopStudioGate } from "../studio/use-desktop-studio-flags";
import { OWNED_SHORTCUT_EVENT } from "../mission-control/shortcuts";
import { requestBrainCapture } from "@matrix-os/ui/brain";

const BrainView = lazy(() => import("./BrainView"));

export function registerBrainStudio(host: StudioHost): () => void {
  const removeEntries = registerBrainEntries(host);
  const removeSurface = registerTabSurface({ id: "builtin:__brain__", kind: "builtin", path: BRAIN_BUILTIN_PATH, title: "Brain", icon: Brain, component: BrainView, flag: BRAIN_STUDIO_FLAG });
  // App-wide ⌘⇧C (the brain.capture menu accelerator): open Brain and its capture overlay.
  const onShortcut = (event: Event) => {
    if ((event as CustomEvent<{ id?: string }>).detail?.id !== "brain.capture"
      || useDesktopStudioGate.getState().shell !== true || !isDesktopStudioFlagOn(BRAIN_STUDIO_FLAG)) return;
    requestBrainCapture();
    host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: BRAIN_BUILTIN_PATH }, { title: "Brain", focus: true });
  };
  window.addEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
  return () => { window.removeEventListener(OWNED_SHORTCUT_EVENT, onShortcut); removeSurface(); removeEntries(); };
}
