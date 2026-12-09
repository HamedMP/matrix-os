"use client";

import { RabbitMark } from "@matrix-os/ui/matrix-agent";
import { TalkButton, useActiveTalkController } from "@matrix-os/ui/voice";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

/**
 * The rabbit and its talk mic in the Web top bars; nothing when the flags are off. Web Studio splits them:
 * `part="rabbit"` sits in the brand spot (one rabbit in the titlebar), `part="talk"` beside the sidebar toggle.
 */
export function ShellRabbitMark({ part = "both" }: { part?: "both" | "rabbit" | "talk" }) {
  const enabled = useShellMatrixAgentEnabled();
  const talk = useActiveTalkController();
  if (!enabled) return null;
  return <>{part !== "talk" ? <RabbitMark /> : null}{part !== "rabbit" && talk ? <TalkButton controller={talk} /> : null}</>;
}
