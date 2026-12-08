import type { ReactElement, ReactNode } from "react";
import { GitBranch, LoaderCircle, Server } from "lucide-react";
import type { FleetHealth } from "../model/fleet-health.js";
import { StatusItem } from "../primitives/StatusItem.js";

export interface FleetStatusProps {
  health: FleetHealth;
  branch?: string;
  onOpenComputers?: () => void;
  popoverOpen?: boolean;
  /** Wraps the health segment, e.g. in the Computers popover trigger. */
  wrapHealth?: (segment: ReactElement) => ReactNode;
}

/** Status bar left side (R11): fleet health opens the Computers popover; reconnecting and branch follow. */
export function FleetStatus({ health, branch, onOpenComputers, popoverOpen, wrapHealth }: FleetStatusProps) {
  const segment = <StatusItem icon={Server} tone={health.tone} onClick={onOpenComputers ?? (wrapHealth ? () => undefined : undefined)} label={`Computers: ${health.text}`} aria-expanded={popoverOpen}>{health.text}</StatusItem>;
  return (
    <>
      {wrapHealth ? wrapHealth(segment) : segment}
      {health.reconnecting > 0 ? <StatusItem icon={LoaderCircle} tone="warn">{`${health.reconnecting} reconnecting`}</StatusItem> : null}
      {branch ? <StatusItem icon={GitBranch}>{branch}</StatusItem> : null}
    </>
  );
}
