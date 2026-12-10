"use client";

import { Inbox } from "lucide-react";
import { useId } from "react";
import type { InboxItem, InboxSummary } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import "./gmail-chat.css";

/**
 * 81.15 "first inbox summary" (spec 2793 R-GM-5): three groups, a newsletter
 * count, and two next steps. Draft replies asks the host for the second Gmail
 * grant; the morning routine is WS-6's hatch. Nothing here reports content
 * to analytics.
 */
export interface InboxSummaryCardProps {
  summary: InboxSummary;
  /** Starts drafting; the host asks for the second (compose) grant first. */
  onDraftReplies?: () => void;
  onMorningRoutine?: () => void;
}

const GROUPS = [
  { key: "needsReply", title: "Needs a reply" },
  { key: "waitingOnOthers", title: "Waiting on others" },
  { key: "fyi", title: "FYI" },
] as const;

function Group({ title, items, reply }: { title: string; items: readonly InboxItem[]; reply: boolean }) {
  const id = useId();
  const count = items.length;
  return (
    <section className="growth-inbox-group" aria-labelledby={id}>
      <h4 id={id} aria-label={title + ", " + count + (count === 1 ? " email" : " emails")}>
        {title}<span data-reply={reply} aria-hidden="true">{count}</span>
      </h4>
      {count === 0 ? <p>Nothing here</p> : (
        <ul>
          {items.map((item) => (
            <li key={item.threadRef}>
              <span>{item.from}</span><span>{item.subject}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function InboxSummaryCard({ summary, onDraftReplies, onMorningRoutine }: InboxSummaryCardProps) {
  const { needsReply, waitingOnOthers, fyi } = summary.groups;
  const empty = needsReply.length + waitingOnOthers.length + fyi.length + summary.newsletterCount === 0;
  if (empty) {
    return <section className="growth-inbox-summary ph-no-capture" data-testid="growth-inbox-summary"><p>Nothing new since yesterday</p></section>;
  }
  return (
    <section className="growth-inbox-summary ph-no-capture" aria-label="Inbox summary" data-testid="growth-inbox-summary">
      {GROUPS.map((group) => <Group key={group.key} title={group.title} items={summary.groups[group.key]} reply={group.key === "needsReply"}/>)}
      {summary.newsletterCount > 0 && <p className="growth-inbox-newsletters"><Inbox size={14} aria-hidden="true" />
        <span>{summary.newsletterCount} {summary.newsletterCount === 1 ? "newsletter" : "newsletters"}</span>
      </p>}
      <div className="growth-gmail-actions">
        {onDraftReplies && needsReply.length > 0 && <Button tone="studio" size="sm" onClick={onDraftReplies}>Draft replies</Button>}
        {onMorningRoutine && <Button tone="studio" size="sm" variant="outline" onClick={onMorningRoutine}>Make this a morning routine</Button>}
      </div>
    </section>
  );
}
