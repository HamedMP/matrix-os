import type { CanonicalProviderCatalog, ChatDefaultSelection } from "@matrix-os/contracts";
import { createCanonicalProviderCatalogFixture } from "../../contracts/fixtures/canonical-chat.js";

/** Two runnable harnesses: Codex (no options) and Claude (an enum effort option, two models). */
export function chatDefaultsCatalog(edit: (value: CanonicalProviderCatalog) => void = () => undefined): CanonicalProviderCatalog {
  const base = createCanonicalProviderCatalogFixture();
  const codex = base.instances[0]!;
  const value: CanonicalProviderCatalog = {
    ...base,
    drivers: [...base.drivers, { kind: "claude_code", displayName: "Claude", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
    instances: [codex, {
      ...codex, id: "claude_fixture", driverKind: "claude_code", displayName: "Claude fixture", supports: { ...codex.supports },
      models: [{ ...codex.models[0]!, id: "claude-opus-5", displayName: "Claude Opus 5" },
        { ...codex.models[0]!, id: "claude-sonnet-5", displayName: "Claude Sonnet 5" }],
      options: [{ id: "effort", label: "Effort", kind: "enum", placement: "composer",
        values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], defaultValue: "low" }],
      defaultSelection: { instanceId: "claude_fixture", model: "claude-sonnet-5" },
    }],
  };
  const copy = structuredClone(value);
  edit(copy);
  return copy;
}

export const opusDefault: ChatDefaultSelection = { instanceId: "claude_fixture", model: "claude-opus-5",
  options: [{ id: "effort", value: "high" }], interactionMode: "plan", permissionMode: "full_access" };
export const solDefault: ChatDefaultSelection = { instanceId: "codex_fixture", model: "gpt-5.6-sol" };
export const sonnetDefault: ChatDefaultSelection = { instanceId: "claude_fixture", model: "claude-sonnet-5" };
