"use client";

import { createContext, type ReactNode } from "react";
import type { MachineConnection, StudioComputerIconKind, StudioTerminalPresence } from "@matrix-os/ui/studio";
import type { WebTerminalCloseTarget } from "../studio/web-end-terminal";
import type { TerminalPaneAction } from "@matrix-os/contracts";

/**
 * Studio's pane chrome for the Web Terminal (Figma 3b.1): with it, every pane gets the shared Studio pane header
 * (title, directory, computer, its controls) instead of the floating "Pane controls" bar. Desktop and Canvas
 * Terminal windows render without it and keep their own look.
 */
export interface StudioPaneChrome {
  windowId?: string;
  /** Whether the Studio host leaves this pane available to keyboard commands. */
  commandsEnabled?: boolean;
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection };
  /** Display title for the exact terminal, including the pane's working folder when inventory is incomplete. */
  titleOf: (sessionId: string | undefined, paneCwd?: string) => string | null;
  workspaceNameOf?: (workspaceId: string) => string | null;
  /** Names of this computer's terminals the host already lists: a split's new terminal is numbered past them. */
  terminalNames?: () => readonly string[];
  /** The terminal's start folder (relative to home) when the host knows it; the header prefers it to the pane's cwd. */
  cwdOf?: (sessionId: string | undefined) => string | null;
  /** Herdr presence for a pane's terminal. */
  presenceOf?: (sessionId: string | undefined) => StudioTerminalPresence | null;
  /** Herdr F2: renames a pane's terminal; omitted where renaming is unavailable. */
  rename?: (sessionId: string, name: string) => void;
  prepareRename?: (sessionId: string, isCurrent: () => boolean) => ((name: string) => void) | null;
  themeOf?: (sessionId: string | undefined) => {
    overrideId: string | null;
    onSelect(id: string | null): void;
    onEdit?: () => void;
  } | undefined;
  shareControl?(sessionId: string): ReactNode;
  /** Bumped by F2; the focused pane's header starts renaming. */
  renameRequest?: number;
  /** Bumped by Cmd+F; the focused pane opens its find bar. */
  findRequest?: number;
  /** The hint row's right slot: "2 panes · <focused name>" (Figma 3b.1 Pane hints). */
  summarySlot?: HTMLElement | null;
  terminalBindingGeneration?: number;
  requestCloseTerminal?: (target: Omit<WebTerminalCloseTarget, "incarnation">) => void;
  /** Confirmation for a program running in this pane. */
  paneOverlay?: (sessionId: string, paneId: string, windowId?: string) => ReactNode;
}

export interface StudioPaneRenameRequest {
  paneId: string;
  commit(name: string): void;
}

export const StudioPaneChromeContext = createContext<StudioPaneChrome | null>(null);

/**
 * Studio's Terminal tab runs pane actions (split, close, zoom, focus) on its own pane tree, as client-side views
 * (spec 2706 "Panes"), instead of the computer's Zellij panes. Null outside Studio.
 */
export const StudioClientPaneActionsContext = createContext<((paneId: string, action: TerminalPaneAction) => void) | null>(null);

/** The pane header's controls slot: undefined outside Studio (floating controls), null until it mounts. */
export const PaneControlsHostContext = createContext<HTMLElement | null | undefined>(undefined);
