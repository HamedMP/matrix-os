import { createContext } from "react";

/** The current renderer's entry into Studio. A null value keeps the legacy view menu. */
export const StudioViewMenuContext = createContext<(() => void) | null>(null);
