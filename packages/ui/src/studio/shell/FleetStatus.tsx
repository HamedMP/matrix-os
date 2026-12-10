import type { ReactElement, ReactNode } from "react";
import { GitBranch, LoaderCircle, Server } from "lucide-react";
import type { FleetHealth } from "../model/fleet-health.js";
import type { ComputerIdentity } from "../computers/computer-identity.js";
import { ComputerMark } from "../primitives/ComputerMark.js";
import { StatusItem } from "../primitives/StatusItem.js";
import { STUDIO_COMPUTER_ICONS } from "../icon-map.js";

const MAX_STACKED_MARKS = 4;

export interface FleetStatusProps {
  health: FleetHealth;
  branch?: string;
  onOpenComputers?: () => void;
  popoverOpen?: boolean;
  /** Wraps the health segment, e.g. in the Computers popover trigger. */
  wrapHealth?: (segment: ReactElement) => ReactNode;
  /** The computers' identity marks (Figma Status bar · computers `3432:237192`); stacked when there are several. */
  marks?: readonly ComputerIdentity[];
}

/** Status bar left side (R11): fleet health opens the Computers popover; reconnecting and branch follow. */
export function FleetStatus({ health, branch, onOpenComputers, popoverOpen, wrapHealth, marks }: FleetStatusProps) {
  const stacked = marks && marks.length > 1 ? marks.slice(0, MAX_STACKED_MARKS) : null;
  const text = stacked ? (
    <span className="st-mark-stack-row">
      <span className="st-mark-stack">{stacked.map((mark) => <ComputerMark key={`${mark.color}:${mark.emoji}`} identity={mark} />)}</span>
      {health.text}
    </span>
  ) : health.text;
  // One computer shows its own kind's icon (Figma section 89: a cloud for a Matrix computer); several, the stack.
  const icon = stacked ? undefined : health.total === 1 && health.kind ? STUDIO_COMPUTER_ICONS[health.kind] : Server;
  const segment = <StatusItem icon={icon} tone={health.tone} onClick={onOpenComputers ?? (wrapHealth ? () => undefined : undefined)} label={`Computers: ${health.text}`} aria-expanded={popoverOpen}>{text}</StatusItem>;
  return (
    <>
      {wrapHealth ? wrapHealth(segment) : segment}
      {health.reconnecting > 0 ? <StatusItem icon={LoaderCircle} tone="warn">{`${health.reconnecting} reconnecting`}</StatusItem> : null}
      {branch ? <StatusItem icon={GitBranch}>{branch}</StatusItem> : null}
    </>
  );
}
