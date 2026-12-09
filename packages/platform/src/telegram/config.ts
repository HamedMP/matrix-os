import { z } from "zod/v4";

/**
 * Spec 2795 R-T1: one platform-owned bot. Secrets come from Secret Manager through env.
 * Telegram requires every bot username to end in "bot" (Q2: `@matrix_os_bot`).
 */
export interface TelegramConfig {
  botToken: string;
  botUsername: string;
  /** Accepted `X-Telegram-Bot-Api-Secret-Token` values; two during rotation. */
  webhookSecrets: string[];
  /** Accepted `/webhooks/telegram/:pathSecret` values; two during rotation. */
  pathSecrets: string[];
}

const ENV = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_USERNAME", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_WEBHOOK_PATH_SECRET"] as const;
const secretList = z.string().max(600).transform((value) => value.split(",").map((part) => part.trim()).filter(Boolean))
  .pipe(z.array(z.string().regex(/^[A-Za-z0-9_-]{32,256}$/)).min(1).max(2));
const ConfigSchema = z.object({
  botToken: z.string().regex(/^\d{5,20}:[A-Za-z0-9_-]{30,100}$/),
  botUsername: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{3,30}bot$/i),
  webhookSecrets: secretList,
  pathSecrets: secretList,
});

/** Unset: Telegram is off. Partly set or invalid: a startup error, never a half-configured bot. */
export function readTelegramConfig(env: Readonly<Record<string, string | undefined>>): TelegramConfig | undefined {
  if (ENV.every((name) => env[name] === undefined)) return undefined;
  const parsed = ConfigSchema.safeParse({ botToken: env.TELEGRAM_BOT_TOKEN, botUsername: env.TELEGRAM_BOT_USERNAME?.replace(/^@/, ""),
    webhookSecrets: env.TELEGRAM_WEBHOOK_SECRET, pathSecrets: env.TELEGRAM_WEBHOOK_PATH_SECRET });
  if (!parsed.success) throw new Error("Telegram configuration is invalid");
  return parsed.data;
}
