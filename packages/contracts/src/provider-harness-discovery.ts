import { z } from "zod/v4";

export const ProviderDiscoveredHarnessKindSchema = z.enum([
  "claude", "codex", "opencode", "pi", "cursor", "antigravity", "kiro", "fx", "muse", "hermes", "openclaw",
]);
const AcpIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);
export const ProviderDiscoveredHarnessIdSchema = z.union([
  ProviderDiscoveredHarnessKindSchema, z.custom<`acp:${string}`>(value => typeof value === "string"
    && value.startsWith("acp:") && AcpIdSchema.safeParse(value.slice(4)).success),
]);
export const ProviderLocalAcpAgentSchema = z.object({
  id: AcpIdSchema,
  displayName: z.string().trim().min(1).max(80),
  executable: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
}).strict();
export const ProviderLocalAcpAgentsSchema = z.array(ProviderLocalAcpAgentSchema).max(12)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length);

export const ProviderHarnessBinarySchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("checking") }).strict(),
  z.object({ state: z.literal("not_found_on_path") }).strict(),
  z.object({ state: z.literal("blocked"), reason: z.literal("unsafe_location") }).strict(),
  z.object({ state: z.literal("found"), version: z.string().max(64).nullable(),
    pathLabel: z.string().min(1).max(64), source: z.enum(["path", "runtime", "common", "override"]) }).strict(),
]);
export const ProviderHarnessDiscoveryEntrySchema = z.object({
  id: ProviderDiscoveredHarnessIdSchema,
  displayName: z.string().trim().min(1).max(80),
  binary: ProviderHarnessBinarySchema,
  overrideSet: z.boolean(),
  models: z.object({ count: z.number().int().min(0).max(4096), live: z.boolean() }).strict().optional(),
}).strict();
export const ProviderHarnessDiscoverySchema = z.object({
  state: z.enum(["checking", "ready", "unavailable"]),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  canSetPath: z.boolean(),
  harnesses: z.array(ProviderHarnessDiscoveryEntrySchema).max(23),
}).strict();
export const ProviderHarnessPathInputSchema = z.object({
  baseRevision: ProviderHarnessDiscoverySchema.shape.revision,
  path: z.string().min(1).max(4096).refine(value => !/[\x00-\x1f\x7f]/.test(value)).nullable(),
}).strict();

export type ProviderDiscoveredHarnessId = z.infer<typeof ProviderDiscoveredHarnessIdSchema>;
export type ProviderHarnessBinary = z.infer<typeof ProviderHarnessBinarySchema>;
export type ProviderHarnessDiscoveryEntry = z.infer<typeof ProviderHarnessDiscoveryEntrySchema>;
export type ProviderHarnessDiscovery = z.infer<typeof ProviderHarnessDiscoverySchema>;
export type ProviderLocalAcpAgent = z.infer<typeof ProviderLocalAcpAgentSchema>;
