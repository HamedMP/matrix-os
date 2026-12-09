"use client";

import { useContext, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { TerminalControls } from "@matrix-os/ui";
import { PaneControlsHostContext } from "./studio-pane-chrome";

const STUDIO_HEADER_THEME = { background: "var(--studio-surface-base)", foreground: "var(--studio-text-primary)" };

/**
 * A pane's controls (split, zoom, attach, more). Outside Studio they float over the pane; in Studio they render
 * in the pane header's slot (Figma 3b.1), as Electron's TerminalView does with `controlsHost`.
 */
export function PaneControls(props: ComponentProps<typeof TerminalControls>) {
  const host = useContext(PaneControlsHostContext);
  if (host === undefined) return <TerminalControls {...props} />;
  return host ? createPortal(<TerminalControls {...props} placement="header" theme={STUDIO_HEADER_THEME} />, host) : null;
}
