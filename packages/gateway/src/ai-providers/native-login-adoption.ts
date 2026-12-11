import { createHash } from "node:crypto";
import type {
  AiProviderSnapshotV3, NativeLoginAdoptionResult, NativeLoginAdoptionRow, NativeLoginHarness,
  ProviderSettingsMutation, ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import { assertClaudeNativeLoginSelection } from "./claude-native-login-completion.js";
import { assertCodexNativeLoginSelection } from "./codex-native-login-completion.js";
import type { CodexNativeAccountMetadata } from "./codex-native-account-metadata.js";
import {
  nativeAccountPrincipalFingerprint, sameBoundNativeAccountPrincipal, verifyNativeAccountMetadata,
  type NativeAccountCompletionProof,
} from "./native-account-metadata-binding.js";
import { ProviderSettingsStoreError } from "./provider-settings-errors.js";
import { applyProviderConfigurationMutation } from "./provider-settings-mutations.js";
import type { ProviderSettingsConfiguration } from "./provider-settings-persistence.js";
import type { ProviderSettingsRuntimeMutationInput } from "./provider-settings-coordinators.js";

const harnesses = {
  claude: { driverId: "claude_code", sourceId: "owner_claude_profile", assertSelection: assertClaudeNativeLoginSelection },
  codex: { driverId: "codex", sourceId: "owner_openai_profile", assertSelection: assertCodexNativeLoginSelection },
} as const;
const nativeHarnesses = ["claude", "codex"] as const;

export interface NativeLoginCandidate {
  harness: NativeLoginHarness;
  harnessInstanceId: string;
  proof: NativeAccountCompletionProof;
}

export interface NativeLoginAdoptionStore {
  prepareNativeLoginAdoption(signal: AbortSignal): Promise<{
    revision: number;
    rows: NativeLoginAdoptionRow[];
    candidates: NativeLoginCandidate[];
    loginDiscovery?: "none";
  }>;
  reconcileNativeLoginAdoption(input: NativeLoginAdoptionReceiptRequest): Promise<NativeLoginAdoptionResult>;
  applyNativeLoginAdoption(input: NativeLoginAdoptionAttempt): Promise<NativeLoginAdoptionResult>;
}

export interface NativeLoginAdoptionAttempt {
  key: string;
  payloadHash: string;
  loginIds: string[];
  offer?: { revision: number; candidates: NativeLoginCandidate[]; isCurrent(): boolean | Promise<boolean> };
}

export type NativeLoginAdoptionReceiptRequest = Pick<NativeLoginAdoptionAttempt, "key" | "payloadHash" | "loginIds">;

export type NativeLoginObservation = {
  metadata: CodexNativeAccountMetadata | null;
  signedOut: boolean;
};

function selection(harness: NativeLoginHarness, harnessInstanceId: string, revision: number, idempotencyKey: string) {
  return { type: "select_access_source", harnessInstanceId, accessSourceId: harnesses[harness].sourceId,
    enableHarness: true, expectedRevision: revision, idempotencyKey } satisfies ProviderSettingsMutation;
}

function isEligible(harness: NativeLoginHarness, mutation: ProviderSettingsMutation, snapshot: ProviderSettingsSnapshot): boolean {
  try {
    harnesses[harness].assertSelection({ mutation, snapshot });
    return true;
  } catch (error: unknown) {
    if (error instanceof ProviderSettingsStoreError && error.code === "invalid_route") return false;
    throw error;
  }
}

export function previewNativeLoginAdoption(input: {
  config: ProviderSettingsConfiguration;
  snapshot: ProviderSettingsSnapshot;
  observations: Record<NativeLoginHarness, NativeLoginObservation>;
  canAdopt: boolean;
}) {
  const { config, snapshot, observations, canAdopt } = input;
  const rows: NativeLoginAdoptionRow[] = [];
  const candidates: NativeLoginCandidate[] = [];
  for (const harness of nativeHarnesses) {
    const saved = config.harnesses.filter(row => row.driverId === harnesses[harness].driverId && row.harness === harness);
    const instance = saved.length === 1 ? snapshot.harnesses.find(row => row.id === saved[0].id) : undefined;
    const source = snapshot.accessSources.find(row => row.id === harnesses[harness].sourceId);
    const observation = observations[harness];
    const native = observation.metadata;
    const proven = native?.authMethod === "terminal" && nativeAccountPrincipalFingerprint(native) !== null;
    const label = snapshot.modelProviders.find(row => row.id === instance?.route.providerId)
      ?.models.find(model => model.id === instance?.route.modelId)?.displayName;
    let state: NativeLoginAdoptionRow["state"] = "unavailable";
    if (instance?.installState === "missing") state = "not_installed";
    if (instance?.installState === "installed") {
      const connected = proven && instance.enabled && instance.accessSourceId === source?.id
        && instance.selectedAccountId === source?.accountId && instance.authState === "authenticated"
        && (harness === "claude" || source?.readiness.state === "ready");
      if (connected) state = "signed_in";
      else if (observation.signedOut) state = "needs_sign_in";
      else if (proven && canAdopt && isEligible(harness, selection(harness, instance.id, config.revision, "preview"), snapshot)) {
        state = "needs_sign_in";
        candidates.push({ harness, harnessInstanceId: instance.id, proof: async current => sameBoundNativeAccountPrincipal(native, current) });
      }
    }
    rows.push({ harness, state, ...(label ? { modelLabel: label } : {}) });
  }
  const confirmedEmpty = rows.every(row => row.state === "not_installed"
    || row.state === "needs_sign_in" && observations[row.harness].signedOut);
  return { revision: config.revision, rows, candidates, ...(confirmedEmpty ? { loginDiscovery: "none" as const } : {}) };
}

export function nativeLoginSettled(input: NativeLoginAdoptionReceiptRequest, revision: number): NativeLoginAdoptionResult {
  return { status: "settled", revision, results: input.loginIds.map(loginId => ({ loginId, status: "adopted" })) };
}

export async function nativeLoginProofsCurrent(candidates: NativeLoginCandidate[], observations: Record<NativeLoginHarness, NativeLoginObservation>) {
  const current = await Promise.all(candidates.map(async candidate => {
    const account = await verifyNativeAccountMetadata(observations[candidate.harness].metadata);
    return account?.authMethod === "terminal" && await candidate.proof(account);
  }));
  return current.every(Boolean);
}

export function planNativeLoginAdoption(input: {
  attempt: NativeLoginAdoptionAttempt;
  candidates: NativeLoginCandidate[];
  config: ProviderSettingsConfiguration;
  canonical: AiProviderSnapshotV3;
  snapshot: ProviderSettingsSnapshot;
  observations: Record<NativeLoginHarness, NativeLoginObservation>;
  id: () => string;
  now: Date;
}): ProviderSettingsRuntimeMutationInput[] | null {
  const { attempt, candidates, config, canonical, snapshot, observations, id, now } = input;
  const mutations: ProviderSettingsRuntimeMutationInput[] = [];
  for (const candidate of candidates) {
    const { harness, harnessInstanceId } = candidate;
    const runtimeKey = createHash("sha256").update(JSON.stringify([attempt.key, attempt.payloadHash, harness])).digest("hex");
    const mutation = selection(harness, harnessInstanceId, config.revision, `onboarding-runtime-${runtimeKey}`);
    if (!isEligible(harness, mutation, snapshot)) return null;
    const before = structuredClone(config);
    const target = config.harnesses.find(row => row.id === harnessInstanceId && row.driverId === harnesses[harness].driverId);
    const account = snapshot.accounts.find(row => row.accessSourceId === mutation.accessSourceId && row.authMethod === "terminal" && row.authState === "authenticated");
    if (!target || !account) return null;
    const profile = config.accountProfiles.find(row => row.id === account.id);
    if (profile) profile.authMethod = "terminal";
    else config.accountProfiles.push({ id: account.id, providerId: account.providerId,
      displayName: account.displayName, authMethod: "terminal", accessSourceId: account.accessSourceId });
    applyProviderConfigurationMutation({ mutation, config, canonical, snapshot, id, now });
    if (harness === "codex") {
      const native = observations.codex.metadata;
      const generation = native && nativeAccountPrincipalFingerprint(native);
      if (!generation) return null;
      target.nativeAccountGeneration = generation;
      target.nativeAccountConsentRevision = config.revision + 1;
    }
    mutations.push({ mutation, before, after: structuredClone(config), canonical, snapshot, idempotencyKey: mutation.idempotencyKey,
      ...(harness === "codex" ? { codexNativeCompletion: true } : { claudeNativeCompletion: true }) });
  }
  return mutations;
}
