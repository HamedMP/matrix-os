/**
 * What every Mail view needs besides the state: the store, the providers, the
 * host bridge, the clock and the conversations being dragged.
 */
import { createContext, useContext } from "react";
import type { MailAccountEntry, MailStore } from "../model";

export interface MailUi {
  store: MailStore;
  entries: readonly MailAccountEntry[];
  now: () => number;
  timeZone: string;
  /** Lower-cased addresses of the connected mailboxes. */
  ownAddresses: readonly string[];
  /** Opens the Mail agent with the open conversation pinned as context (spec 2788 MAIL-6). */
  askAbout?: (label: string) => void;
  /** Leaves the Mail home for a list (spec 2788 MAIL-7); absent when the home is off. */
  leaveHome?: () => void;
}

export const MailUiContext = createContext<MailUi | null>(null);

export function useMailUi(): MailUi {
  const value = useContext(MailUiContext);
  if (!value) throw new Error("useMailUi must be used inside MailUiContext");
  return value;
}
