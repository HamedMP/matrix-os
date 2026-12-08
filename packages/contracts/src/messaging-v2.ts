/**
 * Messaging v2 (spec 2795). Slack storage rule R-S8: Matrix stores only the
 * messages sent to it (a DM or an @mention) plus its own replies. Fetched
 * thread or channel history, search results and MCP reads stay in memory for
 * one run and are never written to a table, log or Brain source.
 */
export const SLACK_STORED_CONTENT = ["mention", "dm", "matrix_reply"] as const;
export type SlackStoredContent = (typeof SLACK_STORED_CONTENT)[number];

/**
 * Before 2795, fetched thread context was appended to the persisted request at
 * this marker. The owner-side scrub truncates legacy rows here.
 */
export const SLACK_THREAD_CONTEXT_MARKER = "\n\nSlack thread (untrusted source material";
/** The legacy Company Brain capture appended thread context at this marker. */
export const SLACK_BRAIN_THREAD_CONTEXT_MARKER = "\nBounded thread context:";
/** Stored instead of context when this run has no transient context available. */
export const SLACK_CONTEXT_UNAVAILABLE_NOTE = "\n(Slack thread context unavailable.)";
/** Stored when the run's thread context is held in memory for this run only. */
export const SLACK_CONTEXT_TRANSIENT_NOTE = "\n(Slack thread context was provided for this run only and is not stored.)";
/** Upper bound for one run's transient Slack context. */
export const SLACK_EPHEMERAL_CONTEXT_MAX_BYTES = 16_384;

export function isSlackStoredContent(value: unknown): value is SlackStoredContent {
  return typeof value === "string" && (SLACK_STORED_CONTENT as readonly string[]).includes(value);
}
