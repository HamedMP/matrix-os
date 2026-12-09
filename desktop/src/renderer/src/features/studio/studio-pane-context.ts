import { createContext } from "react";

/**
 * True for tab panes rendered by Electron Studio (DesktopStudioRoot). Shared panes (TabPane) use it for
 * Studio-only presentation, such as a terminal following the app's Light/Dark mode (D42), while the same
 * pane in Desktop or Canvas keeps its look.
 */
export const InStudioPaneContext = createContext(false);

/**
 * The Studio pane header's controls slot (Figma 3b.1): a Studio terminal renders its own pane controls (split
 * right, split below, maximize) there through TerminalView's `controlsHost`. Null until the header mounts.
 */
export const StudioPaneControlsHostContext = createContext<HTMLElement | null>(null);

/** Herdr Cmd+F in a Studio terminal: bumped per request; TerminalView opens its find bar when it grows. */
export const StudioPaneFindRequestContext = createContext(0);
