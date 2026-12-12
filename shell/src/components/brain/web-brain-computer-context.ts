"use client";

import { createContext } from "react";
import type { ComputerBinding } from "@matrix-os/ui/computers";

/** Undefined means the computer serving the document, including the All computers scope. */
export const WebBrainComputerContext = createContext<string | undefined>(undefined);

/** The Web host supplies a verified owner binding for a selected hosted slot. */
export type WebHostedComputerBindingFactory = (slot: string, signal: AbortSignal) => Promise<ComputerBinding | null>;
export const WebBrainComputerFactoryContext = createContext<WebHostedComputerBindingFactory | null>(null);

export function webBrainComputerSelection(selected: string | undefined, documentAlias: string, documentId: string): string | undefined {
  return selected === documentAlias || selected === documentId ? undefined : selected;
}
