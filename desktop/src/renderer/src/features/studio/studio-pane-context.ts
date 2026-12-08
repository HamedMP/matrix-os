import { createContext } from "react";

/**
 * True for tab panes rendered by Electron Studio (DesktopStudioRoot). Shared panes (TabPane) use it for
 * Studio-only presentation, such as a terminal following the app's Light/Dark mode (D42), while the same
 * pane in Desktop or Canvas keeps its look.
 */
export const InStudioPaneContext = createContext(false);
