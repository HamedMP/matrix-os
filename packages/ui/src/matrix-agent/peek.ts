import type { RabbitNeed } from "./rabbit-attention.js";

export const PEEK_VISIBLE_MS = 6_000;
/** Composer surfaces mark themselves so the peek can stay off them (OV-3). */
export const COMPOSER_SELECTOR = '[data-matrix-composer], [data-chat-composer], [data-slot="chat-composer"], [data-slot="shared-chat-composer"]';

export function peekText(need: RabbitNeed): string {
  const ask = need.message?.trim();
  return `${need.title} needs you${ask ? ` · ${ask}` : ""}`;
}
