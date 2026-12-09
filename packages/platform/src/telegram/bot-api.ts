/**
 * Telegram Bot API (spec 2795 C2). Every call: 10 s timeout, `redirect: "error"`, a fixed host,
 * link previews off (the GET of a link must never be triggered by a preview). Provider errors are
 * logged by name only; the token is never logged.
 */
export class TelegramSendError extends Error {
  /** True when Telegram may have delivered the message (timeouts, 5xx): never resend. */
  constructor(readonly ambiguous: boolean, options?: ErrorOptions) {
    super("Telegram request failed", options);
    this.name = "TelegramSendError";
  }
}

export interface TelegramInlineButton { text: string; callback_data: string }

export interface TelegramBotApi {
  sendMessage(chatId: string, text: string, buttons?: TelegramInlineButton[][]): Promise<void>;
}

export function createTelegramBotApi(token: string, fetchImpl: typeof fetch = fetch): TelegramBotApi {
  return {
    async sendMessage(chatId, text, buttons) {
      if (!/^[1-9]\d{0,19}$/.test(chatId)) throw new TelegramSendError(false);
      let response: Response;
      try {
        response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4096), link_preview_options: { is_disabled: true },
            ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) }),
        });
      } catch (error: unknown) {
        // A timeout after the request left may still have delivered the message.
        throw new TelegramSendError(true, { cause: error });
      }
      if (response.ok) return;
      throw new TelegramSendError(response.status >= 500);
    },
  };
}
