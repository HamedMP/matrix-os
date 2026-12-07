// SPIKE (ENG-732): panes mounted inside Studio read these to drop chrome that
// Studio already provides (Chat's navigation rail, the terminal controls strip).
import { createContext } from "react";

export const StudioPresentationContext = createContext(false);

/** Where the active terminal portals its controls; undefined outside Studio. */
export const StudioTerminalControlsHost = createContext<HTMLElement | null | undefined>(undefined);
