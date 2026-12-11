import { brainAskTabRef } from "@matrix-os/ui/brain-studio";
import { useConnection } from "../../stores/connection";
import { useDesktopSurfaces } from "../../stores/desktop-surfaces";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useTabs } from "../../stores/tabs";

/** Called by the current authenticated view host after validating its captured owner. */
export function openDesktopBrainAsk(): boolean {
  const { runtimeSlot } = useConnection.getState();
  const ref = brainAskTabRef(`computer:${runtimeSlot}`);
  const tabs = useTabs.getState();
  const tabId = tabs.openTab({ kind: "studio", title: "Brain", studioRef: ref });
  tabs.replaceStudioRef(tabId, ref);
  useDesktopSurfaces.getState().maximizeToTab(tabId);
  useStudioShell.getState().setView("studio");
  return true;
}
