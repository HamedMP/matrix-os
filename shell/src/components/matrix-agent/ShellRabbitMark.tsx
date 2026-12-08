"use client";

import { RabbitMark } from "@matrix-os/ui/matrix-agent";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

/** The rabbit in the Web Desktop and Web Canvas top bars; nothing when the flags are off. */
export function ShellRabbitMark() {
  const enabled = useShellMatrixAgentEnabled();
  return enabled ? <RabbitMark /> : null;
}
