"use client";
import { AppearanceControls } from '@matrix-os/ui/appearance';
import { useAppearanceMode } from '@/hooks/use-appearance-mode';

export function ThemeSettings() {
  const appearance = useAppearanceMode();
  if (!appearance.loaded) return <p role={appearance.loadError ? 'alert' : 'status'}>{appearance.loadError ? 'Could not load appearance. Reload before making changes.' : 'Loading appearance…'}</p>;
  return <AppearanceControls value={appearance.value} resolvedMode={appearance.resolvedMode} pending={appearance.busy} error={appearance.error} onChange={(patch) => void appearance.change(patch)} />;
}
