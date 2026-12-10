"use client";

import { useMemo, useState } from "react";
import { lookupMatrixFlag, parseMatrixFlagsList } from "@matrix-os/contracts/studio";
import { BrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";
import { useWindowManager } from "@/hooks/useWindowManager";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { createShellBrainClient } from "./shell-brain-client";

const LOCAL_FLAGS = parseMatrixFlagsList(process.env.NEXT_PUBLIC_MATRIX_FLAGS);
const CHAT_FLAG = "studio_v2_chat";

/** App search results open their app as a window, like the launcher does. */
function openApp(slug: string, title: string): void {
  useWindowManager.getState().openWindow(title, `apps/${slug}/index.html`, 0);
}

/** `__brain__` in Web Studio, Desktop and Canvas. */
export default function ShellBrain({ active }: { active?: boolean }) {
  const client = useMemo(() => createShellBrainClient(), []);
  const captureKey = useBrainCaptureRequest();
  const [flags] = useState(getShellFeatureFlagSource);
  const chatEnabled = useFeatureFlag(flags, CHAT_FLAG);
  const companyEnabled = useFeatureFlag(flags, "brain_company");
  // swarm-stub: use the WS-3 registry flag lookup when the Web Studio host reaches this branch.
  const memoryAvailable = lookupMatrixFlag(LOCAL_FLAGS, CHAT_FLAG, Boolean(flags && chatEnabled));
  return (
    <BrainSurface client={client} computerName="this computer" onOpenApp={openApp} openCaptureKey={captureKey}
      companySampleAvailable={active !== undefined && lookupMatrixFlag(LOCAL_FLAGS, "brain_company", Boolean(flags && companyEnabled))}
      studioActive={active} memoryAvailable={active !== undefined && memoryAvailable} />
  );
}
