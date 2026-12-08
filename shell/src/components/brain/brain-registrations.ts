/**
 * WS-7's Studio registrations for Web Desktop / Web Canvas (program D12/D13), called once from
 * components/studio/studio-registrations.ts with the shared Studio host. The `__brain__` window
 * itself mounts through WS-9's registerBuiltinSurface (register-brain-surface.tsx).
 */
import type { StudioHost } from "@matrix-os/ui/studio";
import { registerBrainSettingsPage, registerBrainStudio as registerBrainEntries } from "@matrix-os/ui/brain-studio";

export function registerBrainStudio(host: StudioHost): () => void {
  const removeEntries = registerBrainEntries(host);
  const removeSettings = registerBrainSettingsPage(async () => (await import("./BrainSettingsPage")).default);
  return () => { removeSettings(); removeEntries(); };
}
