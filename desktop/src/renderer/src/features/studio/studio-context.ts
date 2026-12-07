// SPIKE (ENG-732): panes mounted inside Studio read this to drop chrome that
// Studio already provides (for example Chat's own navigation rail).
import { createContext } from "react";

export const StudioPresentationContext = createContext(false);
