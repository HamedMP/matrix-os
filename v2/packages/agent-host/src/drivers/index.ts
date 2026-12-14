import { ComputerId, type HarnessKind } from "../chat.ts";
import { claude } from "../adapters/ClaudeAdapterV2.ts";
import { codex } from "../adapters/CodexAdapterV2.ts";
import { probe } from "../provider/probe.ts";
import { localProfiles } from "../provider/profiles.ts";
import type { ProviderAdapter } from "../provider/ProviderAdapter.ts";
import { antigravity, cursor, kiro, opencode, fx } from "./acp.ts";
import { pi } from "./pi.ts";
import { muse } from "./muse.ts";
import { localRegistryDriver } from "./registry.ts";

function checked(harness: HarnessKind, adapter: ProviderAdapter): ProviderAdapter {
  return async (input) => {
    const status = await probe(harness, ComputerId.parse("cmp_local"));
    if (
      status.binary !== input.binary ||
      !status.models.some((m) => m.id === input.selection.model) ||
      input.selection.effort
    )
      throw new Error("Check agent authentication and model");
    return adapter(input);
  };
}

const registry = localProfiles().acp;
export const drivers = {
  "claude-code": claude,
  codex,
  antigravity: checked("antigravity", antigravity),
  opencode: checked("opencode", opencode),
  cursor: checked("cursor", cursor),
  kiro: checked("kiro", kiro),
  fx: checked("fx", fx),
  pi: checked("pi", pi),
  muse: checked("muse", muse),
  ...(registry ? { acp: checked("acp", localRegistryDriver(registry.args)) } : {}),
};
