/**
 * Web Studio's Brain registration (program D12/D13). Standalone Desktop and Canvas windows
 * mount through WS-9's registerBuiltinSurface (register-brain-surface.tsx).
 */
import { Brain } from "lucide-react";
import { registerTabSurface, type StudioHost } from "@matrix-os/ui/studio";
import { BRAIN_BUILTIN_PATH, BRAIN_STUDIO_FLAG, registerBrainSettingsPage, registerBrainStudio as registerBrainEntries } from "@matrix-os/ui/brain-studio";
import { LazyShellBrain } from "./LazyShellBrain";

export function registerBrainStudio(host: StudioHost): () => void {
  const removeEntries = registerBrainEntries(host);
  const removeSurface = registerTabSurface({ id: "builtin:__brain__", kind: "builtin", path: BRAIN_BUILTIN_PATH, title: "Brain", icon: Brain, component: LazyShellBrain, flag: BRAIN_STUDIO_FLAG });
  const removeSettings = registerBrainSettingsPage(async () => (await import("./BrainSettingsPage")).default);
  return () => { removeSettings(); removeSurface(); removeEntries(); };
}
