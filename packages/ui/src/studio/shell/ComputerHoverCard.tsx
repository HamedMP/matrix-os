import { useLayoutEffect, useState, type RefObject } from "react";
import type { StudioComputerIconKind } from "../icon-map.js";
import type { ComputerIdentity } from "../computers/computer-identity.js";
import { ComputerMark } from "../primitives/ComputerMark.js";
import { Pill } from "../primitives/Pill.js";
import type { MachineConnection, PillTone } from "../primitives/primitive-model.js";

const KIND_LABEL: Record<StudioComputerIconKind, string> = { matrix: "Matrix computer", owned: "Your machine", local: "This device", ssh: "SSH" };
const CONNECTION: Record<MachineConnection, { label: string; tone: PillTone }> = {
  connected: { label: "Online", tone: "done" },
  reconnecting: { label: "Reconnecting", tone: "working" },
  offline: { label: "Offline", tone: "neutral" },
  "signed-out": { label: "Not signed in", tone: "neutral" },
  unavailable: { label: "Unavailable", tone: "failed" },
};
const TAB_STATUS: Record<string, { label: string; tone: PillTone }> = {
  working: { label: "Working", tone: "working" },
  "needs-you": { label: "Needs you", tone: "needs-you" },
  done: { label: "Done", tone: "done" },
};

export interface ComputerHoverCardProps {
  id: string;
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection; identity: ComputerIdentity };
  tabTitle: string;
  badge?: string;
  /** The tab it belongs to; the card sits 6 px below it (portaled, so the scrolling tab strip can't clip it). */
  anchorRef?: RefObject<HTMLElement | null>;
}

/**
 * Figma Studio/Computer hover card `3432:237297`: the computer (mark, name, kind, connection) and this tab's
 * status. CPU/memory bars are not shown until a computer resource producer exists.
 */
export function ComputerHoverCard({ id, computer, tabTitle, badge, anchorRef }: ComputerHoverCardProps) {
  const connection = CONNECTION[computer.connection];
  const status = (badge && TAB_STATUS[badge]) || { label: "Idle", tone: "neutral" as const };
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const rect = anchorRef?.current?.getBoundingClientRect();
    if (rect) setPosition({ top: rect.bottom + 6, left: rect.left });
  }, [anchorRef]);
  return (
    <div role="tooltip" id={id} className="st-computer-card" style={position ? { top: position.top, left: position.left } : undefined}>
      <div className="st-computer-card-head">
        <ComputerMark identity={computer.identity} label={computer.name} size="lg" />
        <span className="st-computer-card-who">
          <span className="st-computer-card-name">{computer.name}</span>
          <span className="st-computer-card-kind">{KIND_LABEL[computer.kind]}</span>
        </span>
        <Pill tone={connection.tone}>{connection.label}</Pill>
      </div>
      <div className="st-computer-card-tab">
        <span className="st-computer-card-title">{tabTitle}</span>
        <Pill tone={status.tone}>{status.label}</Pill>
      </div>
    </div>
  );
}
