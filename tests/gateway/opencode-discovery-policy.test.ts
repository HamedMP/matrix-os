import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAgentLauncher } from "../../packages/gateway/src/agent-launcher.js";
import { createGenericHarnessModelCatalogReader } from "../../packages/gateway/src/ai-providers/generic-harness-model-catalog.js";
import { createOpenCodeCodingAgentProvider } from "../../packages/gateway/src/coding-agents/opencode-provider.js";
import { createNativeCodingModelCatalogSource } from "../../packages/gateway/src/chat/native-coding-model-catalog.js";
import { openCodeOwnerDisabled, shouldDiscoverOpenCodeForMutation } from "../../packages/gateway/src/ai-providers/opencode-discovery-policy.js";

describe("disabled OpenCode passive discovery", () => {
  it("keeps installation visible and the old route off without running version or model commands", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "opencode-passive-settings-"));
    try {
      const settingsPath = join(homePath, "system/ai-providers/settings.json");
      const command = join(homePath, ".local/bin/opencode");
      await Promise.all([mkdir(dirname(settingsPath), { recursive: true }), mkdir(dirname(command), { recursive: true })]);
      await writeFile(command, "fixture is never executed", { mode: 0o700 });
      const route = { id: "harness_opencode", driverId: "opencode", harness: "opencode", displayName: "OpenCode", accentColor: null,
        enabled: false, selectedAccountId: null, accessSourceId: null, route: { kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5" },
        enablementOrigin: "owner_configuration" };
      const settings = { schemaVersion: 1, revision: 1, harnesses: [route], accountProfiles: [], gatewayPolicy: null, receipts: [] };
      await writeFile(settingsPath, JSON.stringify(settings));
      const disabled = () => openCodeOwnerDisabled(homePath);
      expect(await disabled()).toBe(true);
      const enable = { type: "set_harness_enabled" as const, harnessInstanceId: route.id, expectedRevision: 1,
        idempotencyKey: "enable_opencode", enabled: true };
      expect(await shouldDiscoverOpenCodeForMutation(settingsPath, enable)).toBe(true);
      expect(await shouldDiscoverOpenCodeForMutation(settingsPath, { ...enable, expectedRevision: 0 })).toBe(false);
      expect(await shouldDiscoverOpenCodeForMutation(settingsPath, { ...enable, harnessInstanceId: "harness_pi" })).toBe(false);

      const runCommand = vi.fn(async (_command: string) => ({ stdout: "fixture 1.0.0", stderr: "" }));
      const launcher = createAgentLauncher({ runtimeHome: homePath, openCodeDisabled: disabled, runCommand });
      const inventory = await launcher.detectAgentInstallations();
      expect(inventory.agents.find(agent => agent.id === "opencode")).toMatchObject({ installState: "installed", installed: true });
      expect(runCommand.mock.calls.some(([binary]) => binary === "opencode")).toBe(false);

      runCommand.mockClear();
      const provider = createOpenCodeCodingAgentProvider({ homePath, command, runCommand, resolveCredentialLaunch: vi.fn() });
      const summary = await provider.getSummary!({ now: () => new Date(), principal: { userId: "owner", source: "jwt" }, signal: AbortSignal.timeout(1000) });
      expect(summary.installStatus).toBe("installed");
      const readModels = createNativeCodingModelCatalogSource({ homePath, openCodeCommand: command, runCommand });
      expect(await readModels({ ...summary, availability: "available" })).toBeNull();
      expect(runCommand).not.toHaveBeenCalled();

      const listModels = vi.fn(async () => ({ stdout: "opencode/big-pickle\n", stderr: "" }));
      const reader = createGenericHarnessModelCatalogReader({ homePath, enabledHarnesses: ["opencode"], run: listModels });
      expect((await reader.getCatalog({ refresh: true })).accessSources).toEqual([]);
      expect(listModels).not.toHaveBeenCalled();
      expect((await reader.getCatalog({ includeDisabledOpenCodeDiscovery: true })).accessSources).toHaveLength(1);
      expect(listModels).toHaveBeenCalledOnce();

      route.enablementOrigin = "generated_default";
      await writeFile(settingsPath, JSON.stringify(settings));
      expect(await disabled()).toBe(false);
    } finally { await rm(homePath, { recursive: true, force: true }); }
  });
});
