import { createContext } from "react";
import type { StudioTerminalPresence } from "@matrix-os/ui/studio";
import type { ActiveSpaceChip } from "@matrix-os/ui/terminal-pane-layout";
import type { LocalTerminalEndProof } from "../../../../shared/local-terminals";

/**
 * True for tab panes rendered by Electron Studio (DesktopStudioRoot). Shared panes (TabPane) use it for
 * Studio-only presentation, such as a terminal following the app's Light/Dark mode (D42), while the same
 * pane in Desktop or Canvas keeps its look.
 */
export const InStudioPaneContext = createContext(false);

/** Studio's current-runtime terminal data also serves restored aggregate tabs. */
export const StudioHostedTerminalFactsContext = createContext<{
  titleOf(name: string): string;
  presenceOf(name: string): StudioTerminalPresence | null;
} | null>(null);

/**
 * The Studio pane header's controls slot (Figma 3b.1): a Studio terminal renders its own pane controls (split
 * right, split below, maximize) there through TerminalView's `controlsHost`. Null until the header mounts.
 */
export const StudioPaneControlsHostContext = createContext<HTMLElement | null>(null);

/** Herdr Cmd+F in a Studio terminal: bumped per request; TerminalView opens its find bar when it grows. */
export const StudioPaneFindRequestContext = createContext(0);

export const StudioPaneActionsContext = createContext<{
  title: string;
  hideTab(): void;
  endPane?: (terminal: string) => void;
  rename?: (name: string) => void;
  renameRequest?: number;
} | null>(null);

/** What a pane header shows for a terminal in a split Studio tab (title, folder, computer, Herdr presence). */
export interface StudioPaneDescription extends Pick<StudioTerminalPresence, "stale" | "explain" | "children"> {
  title: string;
  space?: ActiveSpaceChip;
  cwd?: string | null;
  onOpenFolder?: () => void;
  computer?: { name: string; kind: import("@matrix-os/ui/studio").StudioComputerIconKind; connection: import("@matrix-os/ui/studio").MachineConnection };
  agent?: string | null;
  status?: import("@matrix-os/ui/studio").StudioStatusKind;
  activity?: string | null;
  /** Why it needs you (Herdr): "limit" offers "Choose another account" in the pane header. */
  kind?: StudioTerminalPresence["kind"];
  program?: { name: string } | null;
  nativeEnd?: LocalTerminalEndProof;
}

/** Describes any terminal of the Studio tab, so each split pane gets its own Figma header (3b.1). */
export const StudioPaneDescribeContext = createContext<((terminal: string) => StudioPaneDescription) | null>(null);
