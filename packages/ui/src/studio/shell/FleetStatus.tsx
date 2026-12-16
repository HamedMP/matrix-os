import { GitBranch, LoaderCircle, Server } from "lucide-react";
import type { FleetHealth } from "../model/fleet-health.js";
import { StatusItem } from "../primitives/StatusItem.js";

export interface FleetStatusProps {
  health: FleetHealth;
  branch?: string;
  onOpenComputers?: () => void;
  popoverOpen?: boolean;
}

/** Status bar left side (R11): fleet health opens the Computers popover; reconnecting and branch follow. */
export function FleetStatus({ health, branch, onOpenComputers, popoverOpen }: FleetStatusProps) {
  return (
    <>
      <StatusItem icon={Server} tone={health.tone} onClick={onOpenComputers} label={`Computers: ${health.text}`} aria-expanded={popoverOpen}>{health.text}</StatusItem>
      {health.reconnecting > 0 ? <StatusItem icon={LoaderCircle} tone="warn">{`${health.reconnecting} reconnecting`}</StatusItem> : null}
      {branch ? <StatusItem icon={GitBranch}>{branch}</StatusItem> : null}
    </>
  );
}
