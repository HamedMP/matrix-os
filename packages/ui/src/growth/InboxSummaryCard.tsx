"use client";

import type { CSSProperties } from "react";
import type { InboxItem, InboxSummary } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";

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

const styles = {
  card: {
    width: "100%", maxWidth: 520, boxSizing: "border-box", padding: 16, display: "flex", flexDirection: "column", gap: 12,
    background: "var(--matrix-card)", color: "var(--matrix-card-fg, var(--matrix-fg))", border: "1px solid var(--matrix-border)",
    borderRadius: "var(--matrix-radius-lg)", fontFamily: "var(--matrix-font-sans)",
  },
  heading: { margin: 0, fontSize: "0.8125rem", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", opacity: 0.7 },
  list: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 },
  from: { fontWeight: 600, fontSize: "0.875rem" },
  subject: { fontSize: "0.875rem", opacity: 0.85 },
  muted: { margin: 0, fontSize: "0.8125rem", opacity: 0.6 },
  actions: { display: "flex", gap: 8, flexWrap: "wrap" },
} satisfies Record<string, CSSProperties>;

const GROUPS = [
  { key: "needsReply", title: "Needs a reply" },
  { key: "waitingOnOthers", title: "Waiting on others" },
  { key: "fyi", title: "FYI" },
] as const;

function Group({ title, items }: { title: string; items: readonly InboxItem[] }) {
  const id = `matrix-inbox-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id}>
      <h4 id={id} style={styles.heading}>{title}</h4>
      {items.length === 0 ? <p style={styles.muted}>Nothing here</p> : (
        <ul style={styles.list}>
          {items.map((item) => (
            <li key={item.threadRef}>
              <span style={styles.from}>{item.from}</span> <span style={styles.subject}>{item.subject}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function InboxSummaryCard({ summary, onDraftReplies, onMorningRoutine }: InboxSummaryCardProps) {
  const { needsReply, waitingOnOthers, fyi } = summary.groups;
  const empty = needsReply.length + waitingOnOthers.length + fyi.length === 0;
  if (empty) {
    return <section style={styles.card} data-testid="growth-inbox-summary"><p style={{ margin: 0 }}>Nothing new since yesterday</p></section>;
  }
  return (
    <section style={styles.card} aria-label="Inbox summary" data-testid="growth-inbox-summary">
      {GROUPS.map((group) => <Group key={group.key} title={group.title} items={summary.groups[group.key]}/>)}
      {summary.newsletterCount > 0 ? <p style={styles.muted}>{summary.newsletterCount} {summary.newsletterCount === 1 ? "newsletter" : "newsletters"}</p> : null}
      <div style={styles.actions}>
        {onDraftReplies && needsReply.length > 0 ? <Button onClick={onDraftReplies}>Draft replies</Button> : null}
        {onMorningRoutine ? <Button variant="secondary" onClick={onMorningRoutine}>Set up a morning routine</Button> : null}
      </div>
    </section>
  );
}
