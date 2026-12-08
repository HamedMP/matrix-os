/**
 * WS-7's Studio registrations for Electron Desktop (program D12/D13), called once from
 * features/studio-registrations.ts with the shared Studio host.
 */
import { lazy } from "react";
import { Brain } from "lucide-react";
import { registerTabSurface, type StudioHost } from "@matrix-os/ui/studio";
import { BRAIN_BUILTIN_PATH, BRAIN_STUDIO_FLAG, registerBrainStudio as registerBrainEntries } from "@matrix-os/ui/brain-studio";

const BrainView = lazy(() => import("./BrainView"));

export function registerBrainStudio(host: StudioHost): () => void {
  const removeEntries = registerBrainEntries(host);
  const removeSurface = registerTabSurface({ id: "builtin:__brain__", kind: "builtin", path: BRAIN_BUILTIN_PATH, title: "Brain", icon: Brain, component: BrainView, flag: BRAIN_STUDIO_FLAG });
  return () => { removeSurface(); removeEntries(); };
}
