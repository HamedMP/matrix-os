import { canonicalAgentFailure } from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { ChatAccountLimit } from "./provider-adapter.js";

const AssistantApiErrorSchema = z.object({
  type: z.literal("assistant"),
  error: z.literal("rate_limit"),
  isApiErrorMessage: z.literal(true),
  message: z.object({
    role: z.literal("assistant"),
    content: z.array(z.object({ type: z.literal("text"), text: z.string().max(4_000) })).min(1).max(4),
  }),
});

const ResultErrorSchema = z.object({
  type: z.literal("result"),
  is_error: z.boolean().optional(),
  subtype: z.string().max(128).optional(),
  result: z.string().max(4_000).optional(),
  errors: z.array(z.string().max(4_000)).max(4).optional(),
}).refine((value) => value.is_error === true || value.subtype === "error");

function validatedResetTime(text: string, observedAt: number): Date | undefined {
  // The native yearless format is meaningful only within the current weekly
  // window. Do not guess local timezones, DST abbreviations or expired dates.
  const match = /^You've hit your weekly limit · resets (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{1,2})(?::([0-5]\d))?(am|pm) \(UTC\)$/.exec(text);
  if (!match) return undefined;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(match[1]!);
  const day = Number(match[2]);
  const hour = Number(match[3]);
  if (day < 1 || day > 31 || hour < 1 || hour > 12) return undefined;
  const minute = Number(match[4] ?? 0);
  const utcHour = hour % 12 + (match[5] === "pm" ? 12 : 0);
  const year = new Date(observedAt).getUTCFullYear();
  for (const candidateYear of [year, year + 1]) {
    const timestamp = Date.UTC(candidateYear, month, day, utcHour, minute);
    const date = new Date(timestamp);
    if (date.getUTCMonth() !== month || date.getUTCDate() !== day) continue;
    if (timestamp <= observedAt || timestamp - observedAt > 7 * 24 * 60 * 60_000) continue;
    return date;
  }
  return undefined;
}

const RateLimitEventSchema = z.object({
  type: z.literal("rate_limit_event"),
  rate_limit_info: z.object({
    status: z.enum(["allowed", "allowed_warning", "rejected"]),
    resetsAt: z.number().int().positive().optional(),
    rateLimitType: z.string().max(64).optional(),
  }),
});

function eventWindow(type: string | undefined): ChatAccountLimit["window"] {
  if (type === "five_hour") return "5h";
  return type?.startsWith("seven_day") ? "week" : "unknown";
}

/**
 * The account limit behind a classified Claude failure (5.5 mid-task switch). Only a
 * classified error envelope proves the Run stopped; the weekly-limit text proves an
 * account limit, and Claude's structured `rate_limit_event` (status `rejected`) proves
 * one for a throttled Run and supplies the exact window and reset. Throttling alone does not.
 */
export function createClaudeAccountLimitObserver(now: () => number = Date.now) {
  let rejected: ChatAccountLimit | undefined;
  return {
    observe(line: unknown): void {
      const event = RateLimitEventSchema.safeParse(line);
      if (!event.success || event.data.rate_limit_info.status !== "rejected") return;
      const { resetsAt, rateLimitType } = event.data.rate_limit_info;
      const resetMs = resetsAt === undefined ? NaN : resetsAt * 1000;
      const exact = Number.isSafeInteger(resetMs) && resetMs > now() && resetMs - now() <= 8 * 24 * 60 * 60_000;
      rejected = { window: eventWindow(rateLimitType), resetsAt: exact ? new Date(resetMs).toISOString() : null };
    },
    completion(failure: ReturnType<typeof classifyClaudeUsageFailure>): { accountLimit?: ChatAccountLimit } {
      const accountLimit = failure ? rejected ?? failure.accountLimit : undefined;
      return accountLimit ? { accountLimit } : {};
    },
  };
}

// Only error envelopes may supply classification evidence. Ordinary generated
// assistant text is not authoritative about account allowance.
export function classifyClaudeUsageFailure(value: unknown) {
  const assistant = AssistantApiErrorSchema.safeParse(value);
  const result = ResultErrorSchema.safeParse(value);
  const evidence = assistant.success
    ? assistant.data.message.content.map((block) => block.text)
    : result.success ? [result.data.result, ...(result.data.errors ?? [])].filter((text): text is string => text !== undefined) : [];
  const quotaText = evidence.find((text) => /^You've hit your weekly limit(?:[ .·]|$)/i.test(text));
  if (quotaText === undefined && assistant.success && evidence.some((text) => /^Too many requests\b/i.test(text))) {
    return {
      category: "rate_limited" as const,
      safeError: canonicalAgentFailure("rate_limited")!,
      // Temporary throttling is not an account limit unless Claude's rate_limit_event rejected the account.
      accountLimit: undefined,
    };
  }
  if (quotaText === undefined) return undefined;
  const resetsAt = validatedResetTime(quotaText, Date.now());
  const shown = resetsAt && `${resetsAt.toISOString().slice(0, 10)} ${resetsAt.toISOString().slice(11, 16)} UTC`;
  return {
    category: "quota_exhausted" as const,
    safeError: {
      code: "run_failed" as const,
      safeMessage: shown
        ? `Usage limit reached. Resets ${shown}.`
        : "Usage limit reached. Wait for reset.",
      retryable: false,
    },
    accountLimit: { window: "week", resetsAt: resetsAt?.toISOString() ?? null } as ChatAccountLimit,
  };
}
