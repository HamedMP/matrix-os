/**
 * While composing with guests: who is overlaid on the grid in which colour,
 * whether their busy time loaded, and suggested free slots to pick from.
 */
import { RefreshCw } from "lucide-react";
import { Spinner } from "../../../_shared/office-ui";
import { instantToMs } from "../../../_shared/office-accounts/types/calendar";
import type { AssistantState } from "../model";
import type { Proposal } from "../model/proposals";
import { unknownAvailability } from "../model/slots";
import { personColorClass } from "./colors";
import { SLOT_LENGTH_HINT } from "./composerOptions";
import { durationLabel, formatShortDate, formatTime } from "./format";
import { dayKeyAt } from "../model/dates";

export interface SchedulingAssistantProps {
  assistant: AssistantState;
  proposals: readonly Proposal[];
  timeZone: string;
  /** Length of the meeting being searched for. */
  durationMinutes: number;
  /** False when that length cannot be searched for; the reason is shown instead of suggestions. */
  searchable: boolean;
  /** True once availability of the current guests and the owner's own events for the range are loaded. */
  ready: boolean;
  /** Why no time can be suggested (an account whose calendars did not load), or null. Suggestions are off while set. */
  unreadAccounts: string | null;
  onApply(proposalId: string): void;
  onFind(): void;
  onRetry(): void;
}

export function SchedulingAssistant({ assistant, proposals, timeZone, durationMinutes, searchable, ready, unreadAccounts, onApply, onFind, onRetry }: SchedulingAssistantProps) {
  if (assistant.attendees.length === 0) return null;
  // Until availability and events for these guests and this range are in, a suggestion may clash with someone;
  // so may any suggestion while an account's calendars are unread.
  const canSuggest = searchable && ready && unreadAccounts === null;
  const suggestions = canSuggest ? proposals.filter((proposal) => proposal.source === "assistant") : [];
  // Guests whose calendar cannot be read count as busy; they are labelled, not reported as a failure.
  const unknown = new Set(assistant.status === "ready" ? unknownAvailability(assistant.busy) : []);
  return (
    <section className="cal-assistant" aria-label="Scheduling assistant">
      <div className="cal-assistant__head">
        <h3>Availability</h3>
        {assistant.status === "loading" && <Spinner label="Loading availability" size={14} />}
      </div>
      <ul className="cal-assistant__legend" aria-label="Busy time colours">
        {assistant.attendees.map((address, index) => (
          <li key={address} className={personColorClass(index)}>
            <span className="cal-attendee__dot" aria-hidden="true" />
            {address}
            {unknown.has(address) && <span className="cal-assistant__unknown">Availability unknown</span>}
          </li>
        ))}
      </ul>
      {assistant.status === "error" && (
        <p className="cal-assistant__error" role="alert">
          {assistant.error ?? "Could not load availability."}{" "}
          <button type="button" className="oui-button oui-button--ghost" onClick={onRetry}>Retry</button>
        </p>
      )}
      <div className="cal-assistant__head">
        <h3>{searchable ? `Suggested times (${durationLabel(durationMinutes)})` : "Suggested times"}</h3>
        <button type="button" className="oui-icon-button" aria-label="Find times again" onClick={onFind} disabled={!canSuggest}>
          <RefreshCw size={14} />
        </button>
      </div>
      {unreadAccounts !== null && <p className="cal-assistant__error" role="alert">{unreadAccounts}</p>}
      {!searchable && <p className="cal-assistant__none">{SLOT_LENGTH_HINT}</p>}
      {canSuggest && suggestions.length === 0 && (
        <p className="cal-assistant__none">
          {unknown.size > 0
            ? "No time where everyone is known to be free. Guests with unknown availability count as busy."
            : "No common free time in this range. Try the next week."}
        </p>
      )}
      <ul className="cal-assistant__slots">
        {suggestions.map((proposal) => {
          const startMs = instantToMs(proposal.start);
          return (
            <li key={proposal.id}>
              <button type="button" className="oui-chip cal-assistant__slot" onClick={() => onApply(proposal.id)}>
                {formatShortDate(dayKeyAt(startMs, timeZone))}, {formatTime(startMs, timeZone)} – {formatTime(instantToMs(proposal.end), timeZone)}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
