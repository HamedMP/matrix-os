import { Monitor } from "lucide-react";
import { Pill } from "../studio/primitives/Pill";

export type ComputerStatus = "connected" | "connecting" | "reconnecting" | "offline";

const STATUS = {
  connected: { tone: "done", label: "Connected" },
  connecting: { tone: "working", label: "Connecting" },
  reconnecting: { tone: "working", label: "Reconnecting" },
  offline: { tone: "neutral", label: "Offline" },
} as const;

/** Figma 3g.8 `3049:12637`: a computer's state pill, a status dot and a monitor mark before the label. */
export function ComputerStatusPill({ status }: { status: ComputerStatus }) {
  const { tone, label } = STATUS[status];
  return (
    <Pill tone={tone}>
      <span className="mx-computer-pill__dot" data-status={status} aria-hidden="true" />
      <Monitor className="mx-computer-pill__icon" aria-hidden size={11} strokeWidth={1.75} />
      {label}
    </Pill>
  );
}
