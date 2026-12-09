"use client";

export const TERMINAL_INPUT_EVENT = "matrix-os:terminal-input";

export interface TerminalInputEventDetail {
  paneId: string;
  data?: string;
  /** "clear": clear the scrollback (Studio pane menu, Figma 19.5). */
  action?: "input" | "paste" | "search" | "clear";
  submit?: boolean;
}
