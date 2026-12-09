import { describe, expect, it } from "vitest";

import { harnessRowsFromSnapshot, providerRowDetail } from "../../packages/contracts/src/mobile.js";
import type { ProviderSettingsSnapshot } from "../../packages/contracts/src/provider-settings.js";

const harness = (over: Record<string, unknown>) => ({
  id: "h_codex", harness: "codex", displayName: "Codex", installState: "installed", authState: "authenticated", enabled: true,
  selectedAccountId: "acc_1", accessSourceId: "src_1", loginMethods: ["browser"], ...over,
});

const snapshot = {
  accounts: [{ id: "acc_1", displayName: "ChatGPT Pro" }],
  accessSources: [{ id: "src_1", displayName: "Pro" }],
  access: { mode: "writable" },
  supportedActions: ["start_login"],
  harnesses: [
    harness({}),
    harness({ id: "h_pi", harness: "pi", displayName: "Pi", authState: "unauthenticated", selectedAccountId: null, accessSourceId: null }),
    harness({ id: "h_oc", harness: "opencode", displayName: "OpenCode", installState: "not_installed", selectedAccountId: null }),
  ],
} as unknown as ProviderSettingsSnapshot;

describe("M12.5 Agents and providers rows (Figma 3233:10782)", () => {
  it("reads each harness's account, status and what pays, and offers Sign in only when it can start", () => {
    const rows = harnessRowsFromSnapshot(snapshot);
    expect(rows.map((row) => [row.name, providerRowDetail(row), row.paidThrough, row.canSignIn])).toEqual([
      ["Codex", "ChatGPT Pro · Ready", "Pro", false],
      ["Pi", "Not signed in", null, true],
      ["OpenCode", "Not installed", null, false],
    ]);
  });
});
