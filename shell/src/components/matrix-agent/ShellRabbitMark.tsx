"use client";

import { RabbitMark } from "@matrix-os/ui/matrix-agent";
import { TalkButton, useActiveTalkController } from "@matrix-os/ui/voice";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

/** The rabbit and its talk mic in the Web Desktop and Web Canvas top bars; nothing when the flags are off. */
export function ShellRabbitMark() {
  const enabled = useShellMatrixAgentEnabled();
  const talk = useActiveTalkController();
  if (!enabled) return null;
  return <><RabbitMark />{talk ? <TalkButton controller={talk} /> : null}</>;
}
