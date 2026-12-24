import { chmod, lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { join } from "node:path";
import {
  MATRIX_CHATGPT_PLAN_INSTANCE_ID,
  ProviderAccentColorSchema,
  ProviderConnectionAttemptSchema,
  ProviderGatewayPolicySchema,
  ProviderHarnessKindSchema,
  ProviderHarnessRouteSchema,
  ProviderLoginMethodSchema,
  type AiProviderSnapshotV3,
  type ProviderHarnessKind,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { GenericHarnessModelCatalog } from "./generic-harness-model-catalog.js";
import { antigravityReadyRoute, generatedNativeHarnessConfiguration } from "./provider-generated-native-route.js";
import { resolveProviderSettingsDriverId } from "./provider-settings-driver-id.js";

const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_PROVIDER_SETTINGS_RECEIPTS = 256;
const SafeRefSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);

export const HarnessConfigurationSchema = z.object({
  id: SafeRefSchema,
  driverId: SafeRefSchema,
  harness: ProviderHarnessKindSchema,
  displayName: z.string().min(1).max(120),
  accentColor: ProviderAccentColorSchema.nullable(),
  enabled: z.boolean(),
  nativeAccountGeneration: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  nativeAccountConsentRevision: z.number().int().nonnegative().optional(),
  enablementOrigin: z.enum(["generated_default", "owner_configuration"]).optional(),
  selectedAccountId: SafeRefSchema.nullable(),
  accessSourceId: SafeRefSchema.nullable(),
  route: ProviderHarnessRouteSchema,
}).strict();

export const AccountConfigurationSchema = z.object({
  id: SafeRefSchema,
  providerId: SafeRefSchema,
  displayName: z.string().min(1).max(120),
  authMethod: ProviderLoginMethodSchema,
  accessSourceId: SafeRefSchema,
}).strict();

const ReceiptSchema = z.object({
  key: SafeRefSchema,
  payloadHash: z.string().length(64).regex(/^[a-f0-9]+$/),
  appliedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  attempt: ProviderConnectionAttemptSchema.optional(),
}).strict();

export const ProviderSettingsConfigurationSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  harnesses: z.array(HarnessConfigurationSchema).max(128),
  accountProfiles: z.array(AccountConfigurationSchema).max(128),
  gatewayPolicy: ProviderGatewayPolicySchema.nullable(),
  receipts: z.array(ReceiptSchema).max(MAX_PROVIDER_SETTINGS_RECEIPTS),
}).strict().superRefine((config, context) => {
  const unique = (values: string[]) => new Set(values).size === values.length;
  if (!unique(config.harnesses.map((harness) => harness.id))) {
    context.addIssue({ code: "custom", path: ["harnesses"], message: "Duplicate harness id" });
  }
  if (!unique(config.accountProfiles.map((account) => account.id))) {
    context.addIssue({ code: "custom", path: ["accountProfiles"], message: "Duplicate account id" });
  }
  if (!unique(config.receipts.map((receipt) => receipt.key))) {
    context.addIssue({ code: "custom", path: ["receipts"], message: "Duplicate idempotency key" });
  }
  if (config.receipts.some((receipt) => receipt.appliedRevision > config.revision)) {
    context.addIssue({ code: "custom", path: ["receipts"], message: "Receipt exceeds settings revision" });
  }
});

const ProviderSecretDocumentSchema = z.object({
  version: z.literal(1),
  accounts: z.record(SafeRefSchema, z.string().min(1).max(64 * 1024)),
}).strict();

export type HarnessConfiguration = z.infer<typeof HarnessConfigurationSchema>;
export type AccountConfiguration = z.infer<typeof AccountConfigurationSchema>;
export type ProviderSettingsConfiguration = z.infer<typeof ProviderSettingsConfigurationSchema>;
export type ProviderSecretDocument = z.infer<typeof ProviderSecretDocumentSchema>;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function readBoundedJson(path: string): Promise<unknown> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_FILE_BYTES) {
    throw new Error("Unsafe provider settings file");
  }
  return JSON.parse(await readFile(path, "utf8"));
}

/** Read saved intent for run admission without canonical inventory or a mutating reconcile. */
export async function readSavedProviderSettingsConfiguration(path: string): Promise<ProviderSettingsConfiguration | null> {
  try {
    return ProviderSettingsConfigurationSchema.parse(await readBoundedJson(path));
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export async function writeProviderJsonAtomic(path: string, value: unknown): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const metadata = await lstat(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("Unsafe provider settings directory");
  await chmod(directory, 0o700);
  const temporaryPath = join(directory, `.${basename(path)}.tmp`);
  let temporaryCreated = false;
  try {
    try {
      const temporaryMetadata = await lstat(temporaryPath);
      if (!temporaryMetadata.isFile() || temporaryMetadata.isSymbolicLink()) {
        throw new Error("Unsafe provider settings temporary file");
      }
      await unlink(temporaryPath);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    temporaryCreated = true;
    await chmod(temporaryPath, 0o600);
    // Keep rename as the final fallible step so a rejected write always leaves
    // the previously durable document in place for saga compensation.
    await rename(temporaryPath, path);
    temporaryCreated = false;
  } catch (error) {
    if (temporaryCreated) {
      await unlink(temporaryPath).catch((cleanupError: unknown) => {
        if (!isMissing(cleanupError)) console.warn("[provider-settings] Failed to clean temporary settings file");
      });
    }
    throw error;
  }
}

function driverIdForHarness(kind: ProviderHarnessKind, canonical: AiProviderSnapshotV3): string {
  return resolveProviderSettingsDriverId({
    driverId: kind === "claude" ? "kernel" : kind,
    harness: kind,
    canonical,
  });
}

function harnessKindForDriver(driverId: string): ProviderHarnessKind | null {
  if (driverId === "claude_code") return "claude";
  if (["hermes", "openclaw", "pi", "opencode", "codex", "antigravity"].includes(driverId)) {
    return ProviderHarnessKindSchema.parse(driverId);
  }
  return null;
}

function defaultAccountConfigurations(canonical: AiProviderSnapshotV3): AccountConfiguration[] {
  return canonical.accounts.flatMap((account) => {
    if (account.authMethod === null) return [];
    const instance = canonical.instances.find((candidate) => {
      if (candidate.accountId !== account.id) return false;
      const source = canonical.accessSources.find((value) => value.id === candidate.accessSourceId);
      return account.authMethod === "api_key"
        ? source?.fundingKind === "owner_api_key"
        : source?.fundingKind === "owner_account";
    });
    if (!instance) return [];
    return [{
      id: account.id,
      providerId: account.vendor,
      displayName: account.accountLabel ?? `${account.vendor} account`,
      authMethod: account.authMethod === "provider_profile" ? "terminal" as const
        : account.authMethod === "oauth_pkce" ? "oauth" as const : "api_key" as const,
      accessSourceId: instance.accessSourceId,
    }];
  });
}

function nativeClaudeSource(canonical: AiProviderSnapshotV3) {
  return canonical.accessSources.find(source => source.id === "owner_claude_profile"
    && source.vendor === "anthropic" && source.fundingKind === "owner_account"
    && canonical.accounts.some(account => account.id === source.id && account.vendor === "anthropic" && account.authMethod === "provider_profile")
    && canonical.instances.some(instance => instance.driverId === "claude_code" && instance.vendor === "anthropic"
      && instance.accessSourceId === source.id && instance.accountId === source.id));
}

function sourceForHarness(
  harness: ProviderHarnessKind,
  canonical: AiProviderSnapshotV3,
) {
  // This source executes on its paired device, never through a native CLI profile.
  const candidates = canonical.accessSources.filter((source) =>
    source.id !== MATRIX_CHATGPT_PLAN_INSTANCE_ID && source.eligibleModelIds.some((modelId) => canonical.models.some((model) =>
      model.id === modelId && model.vendor === source.vendor
        && model.status !== "retired" && model.status !== "unavailable")));
  if (harness === "codex") {
    return candidates.find((source) => source.id === "owner_openai_profile") ?? null;
  }
  if (harness === "claude") {
    // Native Claude cannot execute Matrix-funded routes. Prefer its own CLI
    // profile over the SDK profile, which can describe a different login.
    const ownerCandidates = candidates.filter((source) => source.vendor === "anthropic"
      && (source.fundingKind === "owner_account" || source.fundingKind === "owner_api_key"));
    return ownerCandidates.find((source) => source.id === canonical.active.accessSourceId
      && source.id !== "owner_anthropic_profile")
      ?? ownerCandidates.find((source) => source.id === "owner_claude_profile"
        && canonical.instances.some((instance) => instance.driverId === "claude_code"
          && instance.accessSourceId === source.id && instance.accountId === "owner_claude_profile"))
      ?? ownerCandidates.find((source) => source.id === canonical.active.accessSourceId)
      ?? ownerCandidates.find((source) => source.id === "owner_anthropic_profile")
      ?? ownerCandidates.find((source) => source.id === "owner_anthropic_key")
      ?? null;
  }
  const portableCandidates = harness === "pi" || harness === "opencode"
    ? candidates.filter((source) => source.fundingKind === "matrix_included"
      || source.fundingKind === "matrix_addon" || source.fundingKind === "owner_api_key")
    : candidates;
  return portableCandidates.find((source) => source.id === "matrix_cloudflare" && source.state === "ready")
    ?? portableCandidates.find((source) => source.id === canonical.active.accessSourceId)
    ?? portableCandidates.find((source) => source.state === "ready")
    ?? portableCandidates.find((source) => source.fundingKind === "matrix_included")
    ?? portableCandidates[0]
    ?? null;
}

function defaultHarnessConfiguration(
  driver: AiProviderSnapshotV3["drivers"][number],
  canonical: AiProviderSnapshotV3,
  genericModelCatalog?: GenericHarnessModelCatalog,
  now = new Date(),
): HarnessConfiguration | null {
  if (driver.installState !== "installed") return null;
  const native = generatedNativeHarnessConfiguration(driver, genericModelCatalog, now);
  if (native || driver.id === "antigravity") return native;
  const harness = harnessKindForDriver(driver.id);
  if (harness === null) return null;
  const source = sourceForHarness(harness, canonical);
  if (source === null) return null;
  const instance = canonical.instances.find((candidate) =>
    candidate.driverId === driver.id && candidate.accessSourceId === source.id)
    ?? canonical.instances.find((candidate) => candidate.accessSourceId === source.id);
  const modelId = instance?.defaultModelId
    ?? source.eligibleModelIds.find((candidate) => canonical.models.some((model) =>
      model.id === candidate && model.vendor === source.vendor
        && model.status !== "retired" && model.status !== "unavailable"));
  if (!modelId) return null;
  const accountId = source.fundingKind === "matrix_included" || source.fundingKind === "matrix_addon"
    ? null
    : instance?.accountId
      ?? canonical.accounts.find((account) => account.vendor === source.vendor)?.id
      ?? null;
  return {
    id: `harness_${driver.id}`,
    driverId: driver.id,
    harness,
    displayName: driver.displayName,
    accentColor: null,
    enabled: harness === "claude" || harness === "codex",
    enablementOrigin: "generated_default",
    selectedAccountId: accountId,
    accessSourceId: source.id,
    route: {
      kind: harness === "claude" || harness === "codex" ? "fixed" : "configurable",
      providerId: source.vendor,
      modelId,
    },
  };
}

function reconcileProviderSettingsConfiguration(
  config: ProviderSettingsConfiguration,
  canonical: AiProviderSnapshotV3,
  genericModelCatalog?: GenericHarnessModelCatalog, now = new Date(),
): { config: ProviderSettingsConfiguration; changed: boolean } {
  let changed = false;
  const realClaude = canonical.drivers.find((driver) => driver.id === "claude_code");
  const defaultClaude = realClaude && defaultHarnessConfiguration(realClaude, canonical);
  const hasRealClaude = config.harnesses.some((harness) => harness.driverId === "claude_code");
  let migratedClaude = false;
  config.harnesses = config.harnesses.flatMap((harness) => {
    if (harness.driverId !== "kernel") return [harness];
    changed = true;
    if (hasRealClaude || migratedClaude || !defaultClaude) return [];
    migratedClaude = true;
    return [{
      ...harness,
      driverId: defaultClaude.driverId,
      harness: defaultClaude.harness,
      displayName: defaultClaude.displayName,
    }];
  });
  for (const driver of canonical.drivers) {
    const fallback = defaultHarnessConfiguration(driver, canonical, genericModelCatalog, now);
    const existing = config.harnesses.find((harness) => harness.driverId === driver.id);
    const nativeClaude = driver.id === "claude_code" ? nativeClaudeSource(canonical) : undefined;
    // Older generated Claude rows used the kernel alias for this same HOME
    // profile. Align only that default; explicit sources and Off stay owned.
    if (existing?.harness === "claude" && existing.enablementOrigin === "generated_default"
      && existing.accessSourceId === "owner_anthropic_profile" && existing.selectedAccountId === "owner_anthropic"
      && existing.route.kind === "fixed" && existing.route.providerId === "anthropic"
      && nativeClaude?.eligibleModelIds.includes(existing.route.modelId)) {
      existing.accessSourceId = nativeClaude.id;
      existing.selectedAccountId = nativeClaude.id;
      changed = true;
    }
    if (genericModelCatalog && existing?.enablementOrigin === "generated_default"
      && (existing.harness === "pi" || existing.harness === "opencode" || existing.harness === "hermes" || existing.harness === "openclaw")) {
      const native = generatedNativeHarnessConfiguration(driver, genericModelCatalog, now);
      // Bind an unconfigured generated default once. Fresh availability never
      // rewrites durable permission or replaces a previously usable native route.
      if (!existing.enabled && native?.enabled) {
        Object.assign(existing, { enabled: true, selectedAccountId: null, accessSourceId: native.accessSourceId, route: native.route });
        changed = true;
      }
    }
    // Owners cannot choose an Antigravity route; follow agy's live catalog
    // when the saved model disappears, keeping the owner's on/off decision.
    const antigravity = existing?.harness === "antigravity" ? antigravityReadyRoute(genericModelCatalog) : null;
    if (existing && antigravity && !antigravity.eligibleModelIds.has(existing.route.modelId)) {
      Object.assign(existing, { selectedAccountId: null, accessSourceId: antigravity.source.id, route: antigravity.route });
      changed = true;
    }
    if (!fallback || config.harnesses.some((harness) => harness.driverId === driver.id)) continue;
    if (config.harnesses.length >= 128) break;
    config.harnesses.push(fallback);
    changed = true;
  }
  for (const account of defaultAccountConfigurations(canonical)) {
    if (config.accountProfiles.some((candidate) => candidate.id === account.id)) continue;
    if (config.accountProfiles.length >= 128) break;
    config.accountProfiles.push(account);
    changed = true;
  }
  return { config, changed };
}

export function initialProviderSettingsConfiguration(canonical: AiProviderSnapshotV3, genericModelCatalog?: GenericHarnessModelCatalog, now = new Date()): ProviderSettingsConfiguration {
  const harnesses = canonical.drivers.flatMap((driver) => {
    const harness = defaultHarnessConfiguration(driver, canonical, genericModelCatalog, now);
    return harness ? [harness] : [];
  });
  const gateway = canonical.accessSources.find((source) =>
    source.fundingKind === "matrix_included" || source.fundingKind === "matrix_addon");
  return {
    schemaVersion: 1,
    revision: 0,
    harnesses,
    accountProfiles: defaultAccountConfigurations(canonical),
    gatewayPolicy: gateway ? {
      accessSourceId: gateway.id,
      monthlyBudgetMicrousd: null,
      allowedModelIds: [...new Set(canonical.accessSources.filter((source) =>
        source.fundingKind === "matrix_included" || source.fundingKind === "matrix_addon")
        .flatMap((source) => source.eligibleModelIds))],
      topUpEnabled: false,
    } : null,
    receipts: [],
  };
}

export function providerDriverId(kind: ProviderHarnessKind, canonical: AiProviderSnapshotV3): string {
  return driverIdForHarness(kind, canonical);
}

export async function readProviderSettingsConfiguration(
  path: string,
  canonical: AiProviderSnapshotV3, genericModelCatalog?: GenericHarnessModelCatalog, now = new Date(),
): Promise<ProviderSettingsConfiguration> {
  let value: ProviderSettingsConfiguration;
  try {
    value = ProviderSettingsConfigurationSchema.parse(await readBoundedJson(path));
    await chmod(path, 0o600);
  } catch (error) {
    if (isMissing(error)) {
      const initial = initialProviderSettingsConfiguration(canonical, genericModelCatalog, now);
      await writeProviderJsonAtomic(path, initial);
      return initial;
    }
    throw error;
  }
  const reconciled = reconcileProviderSettingsConfiguration(value, canonical, genericModelCatalog, now);
  if (!reconciled.changed) return reconciled.config;
  const validated = ProviderSettingsConfigurationSchema.parse(reconciled.config);
  await writeProviderJsonAtomic(path, validated);
  return validated;
}

export async function readProviderSecrets(path: string): Promise<ProviderSecretDocument> {
  try {
    const value = ProviderSecretDocumentSchema.parse(await readBoundedJson(path));
    await chmod(path, 0o600);
    return value;
  } catch (error) {
    if (isMissing(error)) return { version: 1, accounts: {} };
    throw error;
  }
}
