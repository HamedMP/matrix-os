import { RabbitMark } from "@matrix-os/ui/matrix-agent";
import { useDesktopMatrixAgentEnabled } from "./use-desktop-matrix-agent-enabled";

/** The rabbit in the Electron Desktop top bar; nothing when the flags are off. */
export default function DesktopRabbitMark() {
  const enabled = useDesktopMatrixAgentEnabled();
  return enabled ? <RabbitMark /> : null;
}
