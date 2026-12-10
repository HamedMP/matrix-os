import { z } from "zod/v4";

/**
 * The account pool (spec 2792 LC-18, Figma 34.11 3148:94294 and 5.5
 * 3063:19360): several accounts per harness, an ordered fallback list and one
 * policy for what happens at a limit. Auto-switch targets are only team
 * seats, API keys and Matrix AI credit, never a personal consumer
 * subscription (provider terms; open question 27b). A personal subscription
 * can be in the list, marked "manual only".
 */
export const POOL_HARNESSES = ["claude", "codex", "opencode", "pi", "antigravity", "hermes"] as const;
export type PoolHarness = (typeof POOL_HARNESSES)[number];
export const PoolHarnessSchema = z.enum(POOL_HARNESSES);

export const POOL_ACCOUNT_KINDS = ["personal_subscription", "team_seat", "api_key", "matrix_credit"] as const;
export type PoolAccountKind = (typeof POOL_ACCOUNT_KINDS)[number];

export const POOL_LIMIT_POLICIES = ["ask", "switch", "handoff"] as const;
export type PoolLimitPolicy = (typeof POOL_LIMIT_POLICIES)[number];

export const MAX_POOL_MEMBERS_PER_HARNESS = 8;
export const MAX_POOL_MEMBERS = 16;
/** Older hosts strictly validate the original JSON representation. */
export const RUN_POLICY_MEDIA_TYPE = "application/vnd.matrix.account-pool-policy.v2+json";
/** Separately negotiates the new explicit consent on a v2 pool response. */
export const MID_TASK_SWITCH_PREFERENCE = "include-mid-task-switch";
export const MEMBER_LIMIT_PREFERENCE = "include-member-limits";
export const PoolLimitResetRequestSchema = z.strictObject({ observationId: z.uuid() });
export const PoolLimitResetReceiptSchema = z.strictObject({
  memberId: z.uuid(), observationId: z.uuid(), resetAt: z.iso.datetime(),
});
export type PoolLimitResetReceipt = z.infer<typeof PoolLimitResetReceiptSchema>;
const runPreferences = {
  offerResumeOnAnotherAccount: z.boolean().optional(),
  midTaskAutoSwitch: z.boolean().optional(),
  askBeforePayAsYouGo: z.boolean().optional(),
};

const Ref = z.string().min(1).max(64).regex(/^[A-Za-z0-9._:-]+$/);
const Label = z.string().trim().min(1).max(64);
const Provider = z.string().min(1).max(32).regex(/^[a-z0-9_-]+$/);

export const PoolMemberSchema = z.object({
  id: z.uuid(),
  harness: PoolHarnessSchema,
  accountRef: Ref,
  label: Label,
  provider: Provider,
  kind: z.enum(POOL_ACCOUNT_KINDS),
  position: z.number().int().min(0).max(MAX_POOL_MEMBERS_PER_HARNESS - 1),
  enabled: z.boolean(),
  /** False for a personal subscription: it never becomes an automatic target. */
  autoSwitchTarget: z.boolean(),
  observedLimit: z.strictObject({
    id: z.uuid(), observedAt: z.iso.datetime(), cooldownUntil: z.iso.datetime().nullable(),
  }).optional(),
}).strict();
export type PoolMember = z.infer<typeof PoolMemberSchema>;

export const AccountPoolSchema = z.object({
  ...runPreferences,
  harness: PoolHarnessSchema,
  members: z.array(PoolMemberSchema).max(MAX_POOL_MEMBERS_PER_HARNESS),
  onLimit: z.enum(POOL_LIMIT_POLICIES),
  autoContinue: z.boolean(),
  /** 0 before the first write. Writes send it back as `baseRevision`. */
  revision: z.number().int().min(0),
}).strict();
export type AccountPool = z.infer<typeof AccountPoolSchema>;

export const AccountPoolUpdateSchema = z.object({
  ...runPreferences,
  harness: PoolHarnessSchema,
  members: z.array(z.object({
    accountRef: Ref, label: Label, provider: Provider, kind: z.enum(POOL_ACCOUNT_KINDS), enabled: z.boolean(),
  }).strict()).max(MAX_POOL_MEMBERS_PER_HARNESS)
    .refine((members) => new Set(members.map((member) => member.accountRef)).size === members.length, "duplicate account"),
  onLimit: z.enum(POOL_LIMIT_POLICIES),
  autoContinue: z.boolean(),
  baseRevision: z.number().int().min(0),
}).strict();
export type AccountPoolUpdate = z.infer<typeof AccountPoolUpdateSchema>;

/** An account the owner can add (from Provider V3, plus Matrix AI credit). */
export const PoolCandidateSchema = z.object({
  accountRef: Ref, label: Label, provider: Provider, kind: z.enum(POOL_ACCOUNT_KINDS),
}).strict();
export type PoolCandidate = z.infer<typeof PoolCandidateSchema>;

/** `accountPool.choices(harness)` for WS-4's spawn picker: enabled members in order. */
export const AccountPoolChoicesSchema = z.object({
  harness: PoolHarnessSchema,
  choices: z.array(z.object({
    memberId: z.uuid(), label: Label, kind: z.enum(POOL_ACCOUNT_KINDS), autoSwitchTarget: z.boolean(),
  }).strict()).max(MAX_POOL_MEMBERS_PER_HARNESS),
}).strict();

export function isAutoSwitchTarget(kind: PoolAccountKind): boolean {
  return kind !== "personal_subscription";
}
