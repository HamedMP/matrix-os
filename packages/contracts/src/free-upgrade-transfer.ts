import { z } from "zod/v4";

export const FREE_UPGRADE_CONTROL_PATH = "/api/internal/free-upgrade";
export const FREE_UPGRADE_STORAGE_PATH = "/internal/free-upgrade-storage";
export const FREE_UPGRADE_CHUNK_BYTES = 8 * 1024 * 1024;
export const FREE_UPGRADE_MANIFEST_BYTES = 32 * 1024 * 1024;
export const FREE_UPGRADE_DATA_LIMIT = 40 * 1024 ** 3;
export const FREE_UPGRADE_READ_ONLY_MS = 15 * 60_000;
export const FREE_UPGRADE_WATCH_MS = 24 * 60 * 60_000;
export const FREE_UPGRADE_PAID_MS = 2 * 60 * 60_000;
export const FREE_UPGRADE_CREDENTIAL_BYTES = 256 * 1024 ** 2;
export const FREE_UPGRADE_MAX_OBJECTS = 150_000;
export const FreeUpgradeDigest = z.string().regex(/^[0-9a-f]{64}$/);
export const FreeUpgradeObjectName = z.union([
  FreeUpgradeDigest,
  z.enum(["warm", "final", "rollback"]),
]);
export const FreeUpgradeOperation = z.enum([
  "capture_warm", "restore_warm", "quiesce", "capture_final", "restore_final",
  "verify", "probe", "activate", "resume_source", "discard", "capture_rollback", "thaw_rollback", "refresh_source_tokens",
]);
export type FreeUpgradeOperation = z.infer<typeof FreeUpgradeOperation>;

export const FreeUpgradeCommand = z.strictObject({
  id: z.uuid(),
  owner: z.string().regex(/^user_[A-Za-z0-9]{1,128}$/),
  machine: z.string().min(1).max(128),
  operation: FreeUpgradeOperation,
  expiresAt: z.number().int().positive(),
  storageToken: FreeUpgradeDigest.optional(),
  dataKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  runtimeTokens: z.strictObject({
    epoch: z.number().int().min(2).max(2_147_483_647),
    tokens: z.strictObject({ sync: FreeUpgradeDigest, fundedAi: FreeUpgradeDigest, speech: FreeUpgradeDigest }),
  }).optional(),
}).refine(command => (command.operation === "refresh_source_tokens") === (command.runtimeTokens !== undefined));
export type FreeUpgradeCommand = z.infer<typeof FreeUpgradeCommand>;

export function freeUpgradeCommandProofInput(command: FreeUpgradeCommand): string {
  return JSON.stringify([
    "matrix-free-upgrade-v1", command.id, command.owner, command.machine, command.operation,
    command.expiresAt, command.storageToken ?? null, command.dataKey ?? null,
    ...(command.runtimeTokens ? [[command.runtimeTokens.epoch, command.runtimeTokens.tokens.sync,
      command.runtimeTokens.tokens.fundedAi, command.runtimeTokens.tokens.speech]] : []),
  ]);
}

export const FreeUpgradeStorageRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("thaw") }),
  z.strictObject({ action: z.literal("read"), object: FreeUpgradeObjectName }),
  z.strictObject({ action: z.literal("write"), object: FreeUpgradeObjectName,
    size: z.number().int().positive().max(FREE_UPGRADE_MANIFEST_BYTES) }),
]);
export const FreeUpgradeStorageResponse = z.union([
  z.strictObject({ exists: z.literal(true) }),
  z.strictObject({ url: z.url({ protocol: /^https$/ }) }),
]);
