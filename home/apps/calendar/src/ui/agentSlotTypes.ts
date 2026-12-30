/**
 * The props the agent slot passes to `ui/agent` (`CalendarAgentPanel`, a
 * named export of `ui/agent/index.ts`). Declared here as the subset the slot
 * passes, so the app shell does not depend on the panel's own types.
 */
import type { BusyBlock, IsoInstant } from "../../../_shared/office-accounts/types/calendar";
import type { CalendarStore } from "../model";

/** A time chip the owner clicked in the agent panel. */
export type AgentHighlight =
  | { type: "event"; id: string; start: string; end: string }
  | { type: "slot"; id: string; start: string; end: string };

export interface AgentSlotPanelProps {
  store: CalendarStore;
  /** Free-busy from a provider; without it the panel asks the store's provider lookup (`readFreeBusy`). */
  getFreeBusy?: (addresses: string[], start: IsoInstant, end: IsoInstant) => Promise<BusyBlock[]>;
  onHighlight?: (target: AgentHighlight) => void;
  onClose?: () => void;
  now?: () => number;
  /** A request from the Today home's Ask a rabbit; each new object runs once. */
  initialRequest?: { text: string } | null;
  /** Called once the panel has taken `initialRequest`, so a reopened panel does not run it again. */
  onRequestTaken?: () => void;
  /** Agent proposals whose start has passed cannot be opened (spec 2788 CAL-2, office flag on). */
  expireProposals?: boolean;
  /** True for a proposal declined on Today whose Undo window is still open. */
  isDeclined?: (proposalId: string) => boolean;
}
