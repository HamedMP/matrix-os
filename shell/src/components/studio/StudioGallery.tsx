"use client";

import { AdoptedTerminalPreview } from "@matrix-os/ui/setup-import";
import { StudioGallery, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { useShellStudioFlags, useShellFlagLookup } from "./use-shell-studio-flags";

/** Web host for the Figma comparison gallery; renders nothing unless both Studio flags are on. */
export function WebStudioGallery() {
  const flags = useShellStudioFlags();
  const flagOn = useShellFlagLookup();
  const enabled = flags.shell === true;
  useStudioRootAttributes(enabled);
  if (flags.shell === null) return null;
  if (!enabled) return <p style={{ padding: 24 }}>Studio is not enabled for this account.</p>;
  return <div style={{ position: "fixed", inset: 0 }}><StudioGallery>{flagOn("studio_v2_setup_import") && <AdoptedTerminalPreview />}</StudioGallery></div>;
}
