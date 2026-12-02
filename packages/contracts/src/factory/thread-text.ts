/**
 * How thread messages are shown to agents (spec 2730 "Talking to employees",
 * "Security"): every message gets a label naming its author and whether they
 * are a project member, and no body or name can forge another label. The
 * runner (typed messages, `thread.md`) and the coordinator (dispatch digest)
 * use the same text.
 */
import type { RelayThreadMessage } from "./messages.js";

/** An author name on one line, without brackets. */
export function safeAuthorName(name: string): string {
  return name.replace(/[\r\n[\]]/g, " ").slice(0, 120);
}

export function messageLabel(message: Pick<RelayThreadMessage, "authorName" | "channel" | "member">): string {
  const name = safeAuthorName(message.authorName);
  return message.member
    ? `[Message from ${name} via ${message.channel}]`
    : `[Comment from ${name}, not a project member]`;
}

/**
 * A body cannot forge another author's label: label-like openings are defused
 * and every continuation line is indented, so no line of a body starts a new
 * labelled message.
 */
export function safeMessageBody(body: string): string {
  return body
    .replace(/\r\n?/g, "\n")
    .replace(/\[(\s*(?:message|comment)\s+from)/gi, "(quoted) ($1")
    .split("\n")
    .map((line, index) => (index === 0 ? line : `    ${line}`))
    .join("\n");
}

export function formatThreadMessage(message: Pick<RelayThreadMessage, "authorName" | "channel" | "member" | "body">): string {
  return `${messageLabel(message)} ${safeMessageBody(message.body)}`;
}

/** A stored thread message as a digest line; factory and employee posts count as trusted authors. */
export function digestLine(row: { author: string; author_name: string | null; body: string; channel: string; member: boolean }): string {
  const trusted = row.member || row.author.startsWith("factory:") || row.author.startsWith("employee:");
  return formatThreadMessage({
    authorName: row.author_name ?? (trusted ? row.author : "Someone"), channel: row.channel as RelayThreadMessage["channel"], member: trusted, body: row.body,
  });
}
