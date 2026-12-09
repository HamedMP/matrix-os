import { z } from "zod/v4";
import { PoolHarnessSchema } from "./pool.js";

/**
 * Every pool account is out (spec 2792 LC-19, Figma 5.6b). The owner is asked
 * once per session and picks how the paused session goes on. "credit" is
 * offered only when WS-16's credit state reports a balance; "wait" resumes the
 * session at the reset time.
 */
export const NO_ACCOUNTS_CHOICES = ["wait", "handoff", "credit", "keep_paused"] as const;
export type NoAccountsChoiceId = (typeof NO_ACCOUNTS_CHOICES)[number];

export const ExhaustedPromptSchema = z.object({
  eventId: z.uuid(),
  sessionRef: z.string().min(1).max(128),
  harness: PoolHarnessSchema,
  resetsAt: z.iso.datetime().nullable(),
  /** The ways forward this computer can offer now, in display order. */
  options: z.array(z.enum(NO_ACCOUNTS_CHOICES)).max(4),
  choice: z.enum(NO_ACCOUNTS_CHOICES).nullable(),
  createdAt: z.iso.datetime(),
}).strict();
export type ExhaustedPrompt = z.infer<typeof ExhaustedPromptSchema>;

export const ExhaustedChoiceRequestSchema = z.strictObject({ choice: z.enum(NO_ACCOUNTS_CHOICES) });
