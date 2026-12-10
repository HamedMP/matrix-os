import type { ReactNode } from "react";
import { Command } from "lucide-react";
import { useRegistry } from "../registry/create-registry.js";
import { statusSegments, visibleEntries } from "../registry/registries.js";
import { StatusItem } from "../primitives/StatusItem.js";
import { formatShortcut } from "../primitives/primitive-model.js";
import { studioShortcut } from "../model/shortcuts.js";
import { PaneErrorBoundary } from "./PaneErrorBoundary.js";

export interface StatusBarProps {
  /** Fleet health and branch, supplied by the host from the computers store. */
  left?: ReactNode;
  isFlagOn: (flag: string) => boolean;
  onOpenPalette?: () => void;
  onSegmentError?: (name: string, errorName: string) => void;
}

/** Figma Status bar `3088:39507`: health and branch left; registered segments (working, need you, ports, usage) and the ⌘K hint right. */
export function StatusBar({ left, isFlagOn, onOpenPalette, onSegmentError }: StatusBarProps) {
  const segments = visibleEntries(useRegistry(statusSegments), isFlagOn);
  const render = (side: "left" | "right") => segments.filter((s) => s.side === side).map((segment) => (
    <PaneErrorBoundary key={segment.id} name={`status:${segment.id}`} silent onError={onSegmentError}>
      <segment.component />
    </PaneErrorBoundary>
  ));
  return (
    <footer className="st-statusbar" aria-label="Status">
      {left}
      {render("left")}
      <span className="st-statusbar-spacer" />
      {render("right")}
      <StatusItem icon={Command} onClick={onOpenPalette} label="Open command palette">{formatShortcut(studioShortcut("studio.palette")).replace(/^⌘/, "")}</StatusItem>
    </footer>
  );
}
