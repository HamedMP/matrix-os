/**
 * Card chat factory mode (spec 2730, 2699 amendment). While a card's factory
 * run is active, the gateway hands a typed message to the factory and refuses
 * to start the chat's own agent with `409 chat_busy`. These exact safe messages
 * are the closed allowlist renderers recognize; any other text stays generic.
 * Only FACTORY_CHAT_ROUTED means the factory received the message.
 */
export const FACTORY_CHAT_ROUTED = "The factory is working on this card. Your message was passed to it.";
export const FACTORY_CHAT_RATE_LIMITED = "Too many messages. Try again in a minute.";
/** The turn had no text (attachments only) or its text was over the factory's 8 KiB limit. */
export const FACTORY_CHAT_TEXT_ONLY = "Messages to the factory are text only, up to 8 KiB.";
/** The factory could not take the message for another reason. */
export const FACTORY_CHAT_NOT_DELIVERED = "The factory could not take this message. Try again.";
/** Shown in the chat instead of an error once a message reached the factory. */
export const FACTORY_CHAT_SENT_NOTICE = "Sent to the factory";

export type FactoryChatSendOutcome = "sent" | "rate_limited" | "text_only" | "not_delivered";

const OUTCOMES: ReadonlyMap<string, FactoryChatSendOutcome> = new Map([
  [FACTORY_CHAT_ROUTED, "sent"],
  [FACTORY_CHAT_RATE_LIMITED, "rate_limited"],
  [FACTORY_CHAT_TEXT_ONLY, "text_only"],
  [FACTORY_CHAT_NOT_DELIVERED, "not_delivered"],
]);

const FAILURE_COPY: Record<Exclude<FactoryChatSendOutcome, "sent">, string> = {
  rate_limited: FACTORY_CHAT_RATE_LIMITED,
  text_only: FACTORY_CHAT_TEXT_ONLY,
  not_delivered: FACTORY_CHAT_NOT_DELIVERED,
};

/** Classifies a canonical Chat safe error body; null when it is not a factory-mode answer. */
export function factoryChatSendOutcome(error: unknown): FactoryChatSendOutcome | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, safeMessage } = error as { code?: unknown; safeMessage?: unknown };
  if (code !== "chat_busy" || typeof safeMessage !== "string") return null;
  return OUTCOMES.get(safeMessage) ?? null;
}

/** The copy for a factory-mode send that did not reach the factory; null for a successful hand-off or no outcome. */
export function factoryChatFailureCopy(outcome: FactoryChatSendOutcome | null | undefined): string | null {
  if (!outcome || outcome === "sent") return null;
  return FAILURE_COPY[outcome];
}
