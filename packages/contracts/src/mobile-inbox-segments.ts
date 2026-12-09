import type { MergedInbox, MergedInboxItem } from "./mobile.js";

/** M4.1 segments (`3219:4018`). Activity is the same ordered stream as desktop Activity (MB-I1). */
export type InboxSegment = "needs_you" | "activity" | "done";

export interface InboxSection {
  title: string;
  /** Right side of the section header ("Oldest first"). */
  trailing: string | null;
  items: MergedInboxItem[];
}

const newestFirst = (a: MergedInboxItem, b: MergedInboxItem) => b.createdAt - a.createdAt;

function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** The sections one segment shows, empty ones left out. Needs you keeps the merged oldest-first order. */
export function inboxSegmentSections(merged: MergedInbox, segment: InboxSegment, now: number): InboxSection[] {
  const sections: InboxSection[] = segment === "needs_you"
    ? [
      { title: `Needs you · ${merged.needsYou.length}`, trailing: "Oldest first", items: merged.needsYou },
      { title: "Earlier today", trailing: null, items: merged.earlier.filter((item) => item.createdAt >= startOfDay(now)).sort(newestFirst) },
    ]
    : segment === "activity"
      ? [{ title: "Activity", trailing: "Newest first", items: [...merged.needsYou, ...merged.earlier].sort(newestFirst) }]
      : [{ title: "Done", trailing: null, items: merged.earlier.filter((item) => item.state === "done").sort(newestFirst) }];
  return sections.filter((section) => section.items.length > 0);
}
