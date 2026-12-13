import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { useDecide } from "@/lib/inbox/use-decide";
import { useInbox, type InboxState } from "@/lib/inbox/use-inbox";
import type { DecisionView } from "@/lib/inbox/decide";
import type { ApprovalOption } from "@/lib/inbox/contract";
import type { MergedInboxItem } from "@/lib/inbox/model";
import { studioTotals } from "@matrix-os/contracts/mobile";
import { mergeTerminalAgentPresence } from "@/lib/studio/terminal-agent-presence";
import { useTerminalAgentStreams } from "@/lib/studio/terminal-agent-streams";
import { useStudioComputers, type StudioComputersState } from "@/lib/studio/use-studio-computers";

export interface InboxContextValue {
  inbox: InboxState;
  studio: StudioComputersState;
  computerCount: number;
  /** Whether a computer's connection is down past the grace window (approve is disabled, MB-I4). */
  isOffline: (computerId: string) => boolean;
  decide: (item: MergedInboxItem, option: ApprovalOption) => Promise<void>;
  undo: (item: MergedInboxItem) => Promise<"revoked" | "conflict" | "failed">;
  viewOf: (item: MergedInboxItem) => DecisionView | undefined;
  decidedItem: (computerId: string, itemId: string) => MergedInboxItem | undefined;
}

const InboxContext = createContext<InboxContextValue | null>(null);

/** One inbox for every Studio v2 screen, so the tab badge, list and item agree (one ordered source per computer). */
export function InboxProvider({ children }: { children: ReactNode }) {
  const studio = useStudioComputers();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const inbox = useInbox(studio, now);
  const terminalStreams = useTerminalAgentStreams(studio.computers);
  const presence = mergeTerminalAgentPresence(studio.computers, studio.states, terminalStreams.states, inbox.merged, now);
  const { decide: send, undo, viewOf, decidedItem } = useDecide(() => void inbox.refresh());
  // Unreachable: the computer's connection is down, or its Inbox did not answer the last read (MB-I4).
  const isOffline = (computerId: string) => {
    const view = studio.connection?.[computerId];
    return view === "offline" || view === "reconnecting" || (inbox.failing?.includes(computerId) ?? false);
  };
  const value: InboxContextValue = {
    inbox: { ...inbox, merged: presence.inbox },
    studio: {
      ...studio,
      states: presence.states,
      totals: studioTotals(studio.computers.filter((computer) => computer.availability === "available").map((computer) => presence.states[computer.id] ?? { kind: "loading" })),
    },
    computerCount: studio.computers.length,
    isOffline,
    // Checked again on submit: the screen may still show controls from before the failure.
    decide: async (item, option) => {
      if (isOffline(item.computerId)) return;
      await send(item, option);
    },
    undo,
    viewOf,
    decidedItem,
  };
  return <InboxContext.Provider value={value}>{terminalStreams.subscriptions}{children}</InboxContext.Provider>;
}

export function useInboxContext(): InboxContextValue {
  const value = useContext(InboxContext);
  if (!value) throw new Error("useInboxContext needs InboxProvider");
  return value;
}
