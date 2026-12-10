import { describe, expect, it, vi } from "vitest";
import { createSettingsAllowanceObservations } from "../../packages/gateway/src/ai-providers/settings-allowance-observations.js";
import type { CodexNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/codex-native-account-metadata.js";

describe("Codex Settings observations", () => {
  it("proves the account while allowance data is still loading", async () => {
    const now = new Date("2026-12-10T15:11:00Z");
    const metadata = { accountLabel: "Codex account", authMethod: "terminal" as const,
      checkedAt: now.toISOString(), staleAfter: "2026-12-10T15:11:30Z" };
    const allowance = Promise.withResolvers<typeof metadata | null>();
    const observeIdentity = vi.fn(async () => ({ metadata, state: "observed" as const }));
    const codex: CodexNativeAccountMetadataReader = Object.assign(vi.fn(() => allowance.promise), { observeIdentity });
    const prepare = createSettingsAllowanceObservations();
    const result = prepare({ generation: 1, now: () => now,
      options: { backgroundNativeAccountUsage: true },
      drivers: [{ id: "codex", displayName: "Codex", kind: "cli", installState: "installed", health: "ready", capabilities: [], setupActions: [] }],
      codex,
    });

    try {
      await expect(result.codex?.()).resolves.toEqual({ metadata, state: "observed" });
      expect(observeIdentity).toHaveBeenCalledOnce();
      expect(codex).not.toHaveBeenCalled();
      result.startCodexUsage?.();
      expect(codex).toHaveBeenCalledOnce();
    } finally {
      allowance.resolve(null);
    }
  });
});
