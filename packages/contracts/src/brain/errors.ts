import { z } from "zod/v4";

/** Every Brain failure the client may see. Anything else is shown as a generic message. */
export const BRAIN_ERROR_CODES = [
  "invalid",
  "not_found",
  "forbidden",
  "conflict",
  "too_large",
  "capacity",
  "paused",
  "unavailable",
] as const;

export const BrainErrorCodeSchema = z.enum(BRAIN_ERROR_CODES);
export type BrainErrorCode = z.infer<typeof BrainErrorCodeSchema>;

export const BrainErrorBodySchema = z.object({
  error: z.string().max(120),
  code: BrainErrorCodeSchema,
});
export type BrainErrorBody = z.infer<typeof BrainErrorBodySchema>;

/** The HTTP status each code maps to; one table for the gateway and every client. */
export const BRAIN_ERROR_STATUS: Readonly<Record<BrainErrorCode, number>> = {
  invalid: 400,
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  too_large: 413,
  capacity: 429,
  paused: 423,
  unavailable: 503,
};

/** Safe, generic copy per code. Raw server text never reaches the UI. */
export const BRAIN_ERROR_COPY: Readonly<Record<BrainErrorCode, string>> = {
  invalid: "That request isn't valid.",
  not_found: "That note doesn't exist any more.",
  forbidden: "You can't open this Brain.",
  conflict: "This note changed somewhere else.",
  too_large: "That note is too large to save.",
  capacity: "Brain is busy. Try again in a moment.",
  paused: "Brain is paused.",
  unavailable: "Brain isn't available right now.",
};

export function brainErrorCopy(code: unknown): string {
  const parsed = BrainErrorCodeSchema.safeParse(code);
  return parsed.success ? BRAIN_ERROR_COPY[parsed.data] : "Something went wrong. Try again.";
}
