import { RabbitMark } from "@matrix-os/ui/matrix-agent";
import { TalkButton, useActiveTalkController } from "@matrix-os/ui/voice";
import { useDesktopMatrixAgentEnabled } from "./use-desktop-matrix-agent-enabled";

/** The rabbit in the Electron Desktop top bar; nothing when the flags are off. */
export default function DesktopRabbitMark() {
  const enabled = useDesktopMatrixAgentEnabled();
  const talk = useActiveTalkController();
  if (!enabled) return null;
  return <><RabbitMark />{talk ? <TalkButton controller={talk} /> : null}</>;
}
