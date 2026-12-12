/** Web Studio's personal vault registration (program D12/D13). */
import { createElement } from "react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { Brain } from "lucide-react";
import { registerTabSurface, type StudioHost, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { BRAIN_BUILTIN_PATH, BRAIN_STUDIO_FLAG, registerBrainStudio as registerBrainEntries } from "@matrix-os/ui/brain-studio";
import { LazyShellBrain } from "./LazyShellBrain";
import { WebBrainComputer } from "./web-brain-computer";

/** The tab surface takes TabSurfaceProps itself, so the registration doesn't depend on next/dynamic's prop typing. */
function BrainTabSurface({ active, tabRef }: TabSurfaceProps) {
  const computerId = tabRef.kind === "builtin" && tabRef.computerId !== STUDIO_LOCAL_COMPUTER_ID ? tabRef.computerId : undefined;
  return createElement(WebBrainComputer, { computerId, children: createElement(LazyShellBrain, { active }) });
}

export function registerBrainStudio(host: StudioHost): () => void {
  const removeEntries = registerBrainEntries(host);
  const removeSurface = registerTabSurface({ id: "builtin:__brain__", kind: "builtin", path: BRAIN_BUILTIN_PATH, title: "Brain", icon: Brain, component: BrainTabSurface, flag: BRAIN_STUDIO_FLAG });
  return () => { removeSurface(); removeEntries(); };
}
