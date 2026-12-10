import { afterEach, expect, it } from "vitest";
import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { createNativeCodexSettings } from "../fixtures/native-codex-settings.js";
import { nativeCodexLoginReady } from "../../packages/gateway/src/ai-providers/native-codex-consent.js";

// User outcome: a hidden Codex run (Source control's commit message draft) spends the owner's ChatGPT allowance only
// while a visible Codex Chat turn could: signed in, with current consent. Fault caught: a check that trusted a fresh
// native identity alone, or any one projected field, would run on a login the owner never consented to.
let settings: Awaited<ReturnType<typeof createNativeCodexSettings>> | undefined;
afterEach(async () => { await settings?.close(); settings = undefined; });

async function snapshot(options: { consent?: boolean } = {}, identity: "signed_in" | "signed_out" = "signed_in") {
  settings = await createNativeCodexSettings(options);
  settings.setIdentity(identity);
  return settings.store.getSnapshot({ suppressFundedProbes: true, includeNativeAccountMetadata: true, includeNativeAccountUsage: false, nativeAccountHarnesses: ["codex"] });
}

const codex = (value: ProviderSettingsSnapshot) => value.harnesses.find((harness) => harness.harness === "codex")!;
const source = (value: ProviderSettingsSnapshot) => value.accessSources.find((candidate) => candidate.id === "owner_openai_profile")!;

it("is ready for a consented, signed-in native ChatGPT login (real Settings projector)", async () => {
  expect(nativeCodexLoginReady(await snapshot())).toBe(true);
});

it.each([
  ["no saved consent", { consent: false }, "signed_in"],
  ["signed out after consent", {}, "signed_out"],
] as const)("is not ready with %s", async (_case, options, identity) => {
  expect(nativeCodexLoginReady(await snapshot(options, identity))).toBe(false);
});

it.each([
  ["the harness is not authenticated", (value: ProviderSettingsSnapshot) => { codex(value).authState = "auth_required"; }],
  ["the access source is not ready (consent not current)", (value: ProviderSettingsSnapshot) => { source(value).readiness.state = "auth_required"; }],
  ["the harness is disabled", (value: ProviderSettingsSnapshot) => { codex(value).enabled = false; }],
  ["the account is an API key, not the ChatGPT login", (value: ProviderSettingsSnapshot) => {
    value.accounts.find((account) => account.id === source(value).accountId)!.authMethod = "api_key";
  }],
  ["the harness selected another account", (value: ProviderSettingsSnapshot) => { codex(value).selectedAccountId = "owner_other"; }],
])("requires every clause: not ready when %s", async (_case, change) => {
  const value = structuredClone(await snapshot());
  change(value);
  expect(nativeCodexLoginReady(value)).toBe(false);
});
