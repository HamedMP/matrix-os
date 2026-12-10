import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";

/** The access source of the owner's native ChatGPT login for Codex. */
export const NATIVE_CODEX_SOURCE_ID = "owner_openai_profile";

/**
 * True only when the owner's single enabled Codex harness runs on their native ChatGPT login, signed in with current
 * consent: the harness is `authenticated` and the access source's readiness is `ready`. This is the readiness Codex
 * execution admission requires and the run-account proof (ENG-771) checks. The Settings projector reports it only
 * from a fresh verified native identity matched to the saved consent, so the snapshot must be read with
 * `includeNativeAccountMetadata` for the Codex harness.
 */
export function nativeCodexLoginReady(snapshot: ProviderSettingsSnapshot): boolean {
  const enabled = snapshot.harnesses.filter((harness) => harness.harness === "codex" && (harness.configuredEnabled ?? harness.enabled));
  const harness = enabled.length === 1 && enabled[0]!.enabled ? enabled[0]! : undefined;
  const source = harness && snapshot.accessSources.find((candidate) => candidate.id === harness.accessSourceId);
  if (!harness || !source || source.id !== NATIVE_CODEX_SOURCE_ID || source.kind !== "provider_account"
    || source.fundingKind !== "owner_account" || source.accountId === null || harness.selectedAccountId !== source.accountId) return false;
  const account = snapshot.accounts.find((candidate) => candidate.id === source.accountId);
  return account?.accessSourceId === source.id && account.authMethod === "terminal"
    && harness.authState === "authenticated" && source.readiness.state === "ready";
}
