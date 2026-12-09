import { RabbitMark } from "@matrix-os/ui/matrix-agent";
import { TalkButton, useActiveTalkController } from "@matrix-os/ui/voice";
import { useDesktopMatrixAgentEnabled } from "./use-desktop-matrix-agent-enabled";

/**
 * The rabbit in the Electron top bar; nothing when the flags are off. Studio splits it: `part="rabbit"` sits in
 * the brand spot (one rabbit in the titlebar), `part="talk"` beside the sidebar toggle.
 */
export default function DesktopRabbitMark({ part = "both" }: { part?: "both" | "rabbit" | "talk" }) {
  const enabled = useDesktopMatrixAgentEnabled();
  const talk = useActiveTalkController();
  if (!enabled) return null;
  return <>{part !== "talk" ? <RabbitMark /> : null}{part !== "rabbit" && talk ? <TalkButton controller={talk} /> : null}</>;
}
