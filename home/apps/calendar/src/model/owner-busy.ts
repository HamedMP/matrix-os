/**
 * The owner's own events as busy time, for every free-time search: the
 * composer's suggestions and every agent answer (find slots, propose times,
 * drafts and moves) read it from here.
 */
import { allDayDate, type BusyBlock, type CalendarEvent } from "../../../_shared/office-accounts/types/calendar";
import { dayStartMs, zonedInstant } from "./dates";

/** Whether an event keeps the owner from another meeting: not declined and not shown as free. */
export function blocksOwnerTime(event: CalendarEvent): boolean {
  return event.myResponse !== "declined" && event.showAs !== "free";
}

/**
 * One event as busy time, or null when it does not block. An all-day event
 * covers its dates (end date exclusive) from midnight to midnight in
 * `timeZone`, the owner's zone, so a day that changes the clocks keeps its
 * real length.
 */
export function eventBusyBlock(event: CalendarEvent, owner: string, timeZone: string): BusyBlock | null {
  if (!blocksOwnerTime(event)) return null;
  const status = event.showAs === "outOfOffice" ? "outOfOffice" : event.myResponse === "tentative" ? "tentative" : "busy";
  if (!event.allDay) return { address: owner, start: event.start, end: event.end, status };
  const startMs = dayStartMs(allDayDate(event.start), timeZone);
  const endMs = dayStartMs(allDayDate(event.end), timeZone);
  if (endMs <= startMs) return null;
  return { address: owner, start: zonedInstant(startMs, timeZone), end: zonedInstant(endMs, timeZone), status };
}

/** Every event's busy time, as `owner` (`me` when unknown); `excludeEventId` (the event being moved) does not block. */
export function ownerBusyBlocks(events: readonly CalendarEvent[], owner: string | null, timeZone: string, excludeEventId?: string): BusyBlock[] {
  const address = owner || "me";
  const blocks: BusyBlock[] = [];
  for (const event of events) {
    if (event.id === excludeEventId) continue;
    const block = eventBusyBlock(event, address, timeZone);
    if (block) blocks.push(block);
  }
  return blocks;
}
