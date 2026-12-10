import { createContext } from "react";

/** IDs in Computers sidebar order, including when a full page hides the sidebar. */
export const StudioComputerOrderContext = createContext<readonly string[] | undefined>(undefined);
