/**
 * What the owner may read from the gateway (AGENTS.md → client stores
 * allowlist server error strings). The gateway already sends fixed words, but
 * the host shows only the ones listed here; anything else, or anything long,
 * becomes the generic message.
 */
export const GENERIC_MESSAGE = "Something went wrong. Try again.";
export const TIMEOUT_MESSAGE = "Matrix took too long. Your view is unchanged.";
export const STOPPED_MESSAGE = "Stopped. Your view is unchanged.";
export const UNSAVED_MESSAGE = "Your change is not saved yet. Matrix will try again with your next change.";
export const LOST_EDIT_MESSAGE = "This view changed, so one of your changes could not be kept.";

const MAX_LENGTH = 200;

const KNOWN = new Set<string>([
  GENERIC_MESSAGE,
  TIMEOUT_MESSAGE,
  STOPPED_MESSAGE,
  // compose.ts → COMPOSE_MESSAGES
  "This view changed while Matrix was working.",
  "Your space changed while Matrix was working.",
  "Matrix could not build that view. Try saying it another way.",
  // compose-reasons.ts → INVALID_MESSAGES: why a view could not be built
  ...[
    "it used a block Matrix does not have",
    "it gave a block a setting that block does not have",
    "it put the wrong number of blocks inside another",
    "it asked for data the view cannot read",
    "it typed figures instead of reading them from your data",
    "the view broke Matrix's design rules",
    "the AI's answer was not something Matrix can draw",
  ].map((reason) => `Matrix could not build that view: ${reason}. Try saying it another way.`),
  "Matrix stopped before saving. Your view is unchanged.",
  "Matrix could not reach your AI model. Check AI providers in Settings.",
  "Your Matrix AI credit is used up. Add credit or connect your own AI in Settings.",
  "The question expired. Your view is unchanged.",
  // compose-routes.ts → refusals and limits
  "No AI model is ready. Connect one in Settings, under Agents & providers.",
  "Matrix is already changing this view.",
  "Matrix is already working on three changes. Try again when one finishes.",
  "Too many changes in a minute. Try again shortly.",
  "Matrix is busy. Try again shortly.",
  "That question is no longer open.",
]);

/** The server's words when they are on the list; the generic message otherwise. */
export function safeMessage(value: unknown): string {
  return typeof value === "string" && value.length <= MAX_LENGTH && KNOWN.has(value) ? value : GENERIC_MESSAGE;
}

/** Reads `{ error }` from a JSON reply without trusting its shape. */
export async function replyMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    return safeMessage(typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined);
  } catch (error) {
    console.warn("[blackboard] unreadable reply:", error instanceof Error ? error.name : "unknown");
    return GENERIC_MESSAGE;
  }
}

/** Logs the error's kind only: messages can carry paths or provider detail. */
export function logFailure(what: string, error: unknown): void {
  console.warn(`[blackboard] ${what} failed:`, error instanceof Error ? error.name : "unknown");
}
