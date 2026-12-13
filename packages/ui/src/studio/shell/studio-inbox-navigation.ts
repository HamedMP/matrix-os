import { createContext } from "react";
import type { AttentionItemRef, StudioTabRef } from "@matrix-os/contracts/studio";
import { studioHost } from "../registry/studio-host.js";
import type { StudioAttention } from "./studio-attention.js";

export const STUDIO_INBOX_PATH = "__inbox__";
export type InboxShelf = "archive" | "settled";

export interface StudioInboxHost {
  attention: StudioAttention;
  /** Supply only current metadata for this exact stored ref. Archived/offline entries can have no live view. */
  titleFor?(item: AttentionItemRef): string | undefined;
}

export const StudioInboxContext = createContext<StudioInboxHost | null>(null);

let requested = { shelf: "archive" as InboxShelf, generation: 0 };
// One registered Inbox surface can occupy the renderer at a time.
let notifyRequest: (() => void) | null = null;
export function subscribeInboxRequest(listener: () => void) {
  notifyRequest = listener;
  return () => { if (notifyRequest === listener) notifyRequest = null; };
}
export const readInboxRequest = () => requested;

export function isStudioInboxRef(ref: StudioTabRef | null | undefined) {
  return ref?.kind === "builtin" && ref.path === STUDIO_INBOX_PATH;
}

export function openStudioInbox(shelf: InboxShelf = "archive") {
  requested = { shelf, generation: requested.generation + 1 };
  notifyRequest?.();
  studioHost.host.openTab({ kind: "builtin", computerId: "local", path: STUDIO_INBOX_PATH }, { title: "Inbox" });
}
