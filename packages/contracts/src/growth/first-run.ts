import { z } from "zod/v4";

/**
 * 81.4 "First run on the free cloud computer · start an agent" (spec 2793
 * R-FR-1..5). Shown on a free cloud computer with no activation yet, until the
 * owner dismisses it. Own machines and paid computers never see it.
 */
export const FIRST_RUN_HARNESSES = ["opencode", "claude", "codex"] as const;
export const FirstRunHarnessSchema = z.enum(FIRST_RUN_HARNESSES);
export type FirstRunHarness = z.infer<typeof FirstRunHarnessSchema>;

export const FirstRunHiddenReasonSchema = z.enum(["not_free", "activated", "dismissed", "unknown"]);

export const FirstRunStateSchema = z.discriminatedUnion("visible", [
  z.strictObject({
    visible: z.literal(true),
    /** WS-15's configured sleep threshold in minutes, when known. */
    sleepAfterMinutes: z.number().int().min(1).max(10_080).optional(),
  }),
  z.strictObject({ visible: z.literal(false), reason: FirstRunHiddenReasonSchema }),
]);
export type FirstRunState = z.infer<typeof FirstRunStateSchema>;

export const FirstRunStartRequestSchema = z.strictObject({ harness: FirstRunHarnessSchema });
export const FirstRunStartResponseSchema = z.strictObject({
  ref: z.strictObject({ workspaceId: z.string().min(1).max(128), tabId: z.string().min(1).max(128) }),
});
export type FirstRunStartResponse = z.infer<typeof FirstRunStartResponseSchema>;

/** Platform → gateway: the owner's plan and activation (runtime bearer). */
export const RuntimeGrowthStateSchema = z.strictObject({ free: z.boolean(), activated: z.boolean() });
export type RuntimeGrowthState = z.infer<typeof RuntimeGrowthStateSchema>;

/** R-FR-3: example prompts prefill, never send. */
export const FIRST_RUN_EXAMPLE_PROMPTS = [
  "Fix the failing test in this project",
  "Make me a habit tracker app",
] as const;
