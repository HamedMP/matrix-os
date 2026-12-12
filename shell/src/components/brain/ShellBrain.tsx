"use client";

import { BoundBrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";

/** Owner vault mounted by Web Studio's builtin tab registry. */
export default function ShellBrain({ active }: { active: boolean }) {
  const captureKey = useBrainCaptureRequest();
  const isFlagOn = useShellFlagLookup();
  return <BoundBrainSurface openCaptureKey={captureKey} studioActive={active} memoryAvailable={isFlagOn("studio_v2_chat")} />;
}
