"use client";

import { useMemo } from "react";
import { BrainSettingsPanel } from "@matrix-os/ui/brain";
import { createShellBrainClient } from "./shell-brain-client";

/** Settings → Brain in Web Desktop / Web Canvas. */
export default function BrainSettingsPage() {
  const client = useMemo(() => createShellBrainClient(), []);
  return <BrainSettingsPanel client={client} />;
}
