"use client";

import { useMemo } from "react";
import { BrainSurface } from "@matrix-os/ui/brain";
import { createShellBrainClient } from "./shell-brain-client";

/** `__brain__` in Web Desktop and Web Canvas. */
export default function ShellBrain() {
  const client = useMemo(() => createShellBrainClient(), []);
  return <BrainSurface client={client} computerName="this computer" />;
}
