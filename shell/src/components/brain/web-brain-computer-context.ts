"use client";

import { createContext } from "react";

/** Undefined means the computer serving the document, including the All computers scope. */
export const WebBrainComputerContext = createContext<string | undefined>(undefined);

export function webBrainComputerSelection(selected: string | undefined, documentAlias: string, documentId: string): string | undefined {
  return selected === documentAlias || selected === documentId ? undefined : selected;
}
