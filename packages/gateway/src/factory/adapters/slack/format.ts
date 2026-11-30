/**
 * Fixed-copy Slack text for factory thread messages. Text is plain; the
 * platform escapes Slack markup once, so mentions and broadcasts in a body
 * never ping anyone.
 */
import type { MessageRow } from "../../store/threads-store.js";
import type { RunRow } from "../../store/runs-store.js";

export const SLACK_POST_MAX_BYTES = 4 * 1024;

const CHANNEL_LABELS: Record<string, string> = {
  chat: "the card chat", control_tower: "Control Tower", slack: "Slack", linear: "Linear", github: "GitHub",
};

export function truncateBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const ellipsis = "…";
  let cut = Buffer.from(text, "utf8").subarray(0, maxBytes - Buffer.byteLength(ellipsis, "utf8")).toString("utf8");
  if (cut.endsWith("�")) cut = cut.slice(0, -1);
  return cut + ellipsis;
}

/**
 * `Ada: …` for factory and employee messages; `[Nima via Linear] …` for people writing elsewhere.
 * An employee posting under its own Slack persona (`persona`) already shows its name, so the body stands alone.
 */
export function formatSlackMessage(message: Pick<MessageRow, "author" | "author_name" | "channel" | "body">, options: { persona?: boolean } = {}): string {
  const factoryAuthored = /^(factory|employee|agent|system):/.test(message.author);
  const name = message.author_name?.trim() || (factoryAuthored ? "Factory" : "Someone");
  if (options.persona && message.author.startsWith("employee:")) return truncateBytes(message.body, SLACK_POST_MAX_BYTES);
  const text = factoryAuthored
    ? `${name}: ${message.body}`
    : `[${name} via ${CHANNEL_LABELS[message.channel] ?? "Matrix"}] ${message.body}`;
  return truncateBytes(text, SLACK_POST_MAX_BYTES);
}

/** The root message of a run's Slack thread. */
export function formatRunRoot(run: Pick<RunRow, "task_key" | "title" | "factory_id"> | undefined): string {
  if (!run) return "Factory run";
  const title = run.title.trim() || "Untitled card";
  return truncateBytes(`${run.task_key ? `${run.task_key} · ` : ""}${title} (factory ${run.factory_id}). Reply in this thread to talk to the factory.`, SLACK_POST_MAX_BYTES);
}
