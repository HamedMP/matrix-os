import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3, ProviderSettingsSnapshot } from "@matrix-os/contracts";

// Codex round 2, P0-2: Ask's prompt carries vault snippets. When the owner's active route is their
// Claude subscription profile and they switch to another route while the request waits for the
// profile lease, nothing may be sent to the Claude route they left.

const EMAIL = "owner@example.test";
const CLAUDE_MODEL = "claude-sonnet-5";
const MANAGED_MODEL = "@cf/test/model-a";
const mocks = vi.hoisted(() => ({
  generate: vi.fn(async () => ({ text: "profile result" })),
  launch: vi.fn(async (homePath: string) => ({ env: { HOME: homePath } })),
}));
vi.mock("@matrix-os/kernel", async (original) => ({ ...(await original<Record<string, unknown>>()), generateAppText: mocks.generate }));
vi.mock("../../../packages/gateway/src/kernel-credentials.js", async (original) => ({ ...(await original<Record<string, unknown>>()), buildKernelCredentialLaunch: mocks.launch }));
vi.mock("../../../packages/gateway/src/ai-providers/claude-native-account-metadata.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createClaudeNativeAccountMetadataReader: () => async () => ({
    accountLabel: "owner@example.test", authMethod: "terminal", checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 30_000).toISOString(),
  }),
}));
import { createAppAiRouteRuntime } from "../../../packages/gateway/src/app-ai/runtime.js";
import { createKernelBrainAnswer } from "../../../packages/gateway/src/brain/ask/kernel-answer.js";

const CLAUDE_ROUTE = { harnessId: "harness_claude", accountId: "claude_account", accessSourceId: "owner_claude_profile", modelId: CLAUDE_MODEL };
let home: string;
let active: "claude" | "managed";
let onAcquire: () => void | Promise<void>;
const release = vi.fn(async () => {});

function settings(): ProviderSettingsSnapshot {
  return {
    projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 1 },
    harnesses: [{ id: "harness_claude", harness: "claude", displayName: "Claude", enabled: true, installState: "installed", authState: "authenticated", connectivity: "online", selectedAccountId: "claude_account", accessSourceId: "owner_claude_profile", route: { kind: "fixed", providerId: "anthropic", modelId: CLAUDE_MODEL } }],
    accounts: [{ id: "claude_account", authState: "authenticated", authMethod: "terminal", accessSourceId: "owner_claude_profile", lastCheckedAt: new Date().toISOString(), connectionDetails: { email: EMAIL } }],
    accessSources: [{ id: "owner_claude_profile", kind: "provider_account", providerId: "anthropic", accountId: "claude_account", fundingKind: "owner_account", eligibleModelIds: [CLAUDE_MODEL], readiness: { state: "unknown", staleAfter: null } }],
    modelProviders: [{ id: "anthropic", displayName: "Anthropic", models: [{ id: CLAUDE_MODEL, displayName: "Sonnet", enabled: true }] }],
  } as unknown as ProviderSettingsSnapshot;
}
function canonical(): AiProviderSnapshotV3 {
  return {
    instances: [
      { id: "claude_instance", driverId: "claude_code", accountId: "claude_account", accessSourceId: "owner_claude_profile", modelIds: [CLAUDE_MODEL] },
      { id: "managed_instance", driverId: "kernel", accountId: null },
    ],
    active: active === "claude"
      ? { providerInstanceId: "claude_instance", accessSourceId: "owner_claude_profile", modelId: CLAUDE_MODEL }
      : { providerInstanceId: "managed_instance", accessSourceId: "matrix_cloudflare", modelId: MANAGED_MODEL },
    accessSources: [{ id: "matrix_cloudflare", state: "ready", checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 60_000).toISOString(), eligibleModelIds: [MANAGED_MODEL] }],
    models: [{ id: MANAGED_MODEL, status: "current", eligibleAccessSourceIds: ["matrix_cloudflare"] }],
  } as unknown as AiProviderSnapshotV3;
}
function port() {
  const appAi = createAppAiRouteRuntime({
    homePath: home, ownerIds: ["owner"],
    providerSnapshotReader: { getSnapshot: async () => canonical() },
    providerSettingsReader: { getSnapshot: async () => settings() },
    nativeProfileGuard: { acquire: async () => { await onAcquire(); return release; }, run: vi.fn() } as never,
  });
  return createKernelBrainAnswer({ appAi: () => appAi });
}
const signal = () => AbortSignal.timeout(5_000);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "brain-claude-switch-"));
  await mkdir(join(home, "system"));
  await writeFile(join(home, "system/app-ai.json"), JSON.stringify({ apps: ["brain"] }));
  active = "claude";
  onAcquire = () => {};
  vi.clearAllMocks();
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it("answers on the owner's active Claude profile route while it stays the selection", async () => {
  const ask = port();
  const route = await ask.describe(signal());
  expect(route).toMatchObject({ available: true, label: `Claude · ${CLAUDE_MODEL}` });
  expect(await ask.complete("prompt with snippets", signal(), route)).toBe("profile result");
  expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ model: CLAUDE_MODEL, prompt: "prompt with snippets" }));
  expect(release).toHaveBeenCalledOnce();
});

it("sends nothing to the Claude route when the owner switches routes while the request waits for the profile lease", async () => {
  const ask = port();
  const route = await ask.describe(signal());
  expect(route.available).toBe(true);
  onAcquire = () => { active = "managed"; };
  await expect(ask.complete("prompt with snippets", signal(), route)).rejects.toThrow("BrainAskRouteUnavailable");
  expect(mocks.generate).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("sends nothing when the owner switches routes after the first check under the lease", async () => {
  const ask = port();
  const route = await ask.describe(signal());
  mocks.launch.mockImplementationOnce(async (homePath: string) => { active = "managed"; return { env: { HOME: homePath } }; });
  await expect(ask.complete("prompt with snippets", signal(), route)).rejects.toThrow("BrainAskRouteUnavailable");
  expect(mocks.generate).not.toHaveBeenCalled();
});

it("keeps sending to a Claude route the owner fixed for app AI, whatever the active route is", async () => {
  await writeFile(join(home, "system/app-ai.json"), JSON.stringify({ apps: ["brain"], route: CLAUDE_ROUTE }));
  const ask = port();
  const route = await ask.describe(signal());
  expect(route.available).toBe(true);
  onAcquire = () => { active = "managed"; };
  expect(await ask.complete("prompt with snippets", signal(), route)).toBe("profile result");
});
