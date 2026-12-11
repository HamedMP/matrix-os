import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { BRAIN_BUILTIN_PATH } from "@matrix-os/ui/brain-studio";
import { useDesktopSurfaces } from "../../stores/desktop-surfaces";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useTabs } from "../../stores/tabs";

// A fresh canonical ref carries one in-memory launch request without creating a new tab key.
let latestAsk: { ref: StudioTabRef; generation: number } | null = null;

export function desktopBrainAskRequest(ref?: StudioTabRef): StudioTabRef | undefined {
  const request = latestAsk;
  if (!request || request.ref !== ref || !isCurrentRuntimeGeneration(request.generation)) return undefined;
  return request.ref;
}

/** Apply to the mounted Brain, then retire only the request that performed navigation. */
export function applyDesktopBrainAskRequest(ref: object, navigate: () => void): void {
  const request = latestAsk;
  if (!request || request.ref !== ref || !isCurrentRuntimeGeneration(request.generation)) return;
  navigate();
  if (latestAsk === request) latestAsk = null;
}

/** Called by the current authenticated view host after validating its captured owner. */
export function openDesktopBrainAsk(): boolean {
  const ref = { kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: BRAIN_BUILTIN_PATH } as const;
  latestAsk = { ref, generation: captureRuntimeGeneration() };
  const tabs = useTabs.getState();
  const tabId = tabs.openTab({ kind: "studio", title: "Brain", studioRef: ref });
  tabs.replaceStudioRef(tabId, ref);
  useDesktopSurfaces.getState().maximizeToTab(tabId);
  useStudioShell.getState().setView("studio");
  return true;
}
