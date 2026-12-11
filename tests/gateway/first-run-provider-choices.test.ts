import { expect, it, vi } from "vitest";
import type { CanonicalProviderCatalog, CanonicalProviderInstanceDescriptor } from "@matrix-os/contracts";
import { readFirstRunNativeModels, readFirstRunProviderChoices } from "../../packages/gateway/src/ai-providers/first-run-provider-choices.js";

const principal = { source: "jwt", userId: "owner-disposable" } as const;

function catalog(fields: Partial<CanonicalProviderInstanceDescriptor> = {}): CanonicalProviderCatalog {
  const instance: CanonicalProviderInstanceDescriptor = {
    id: "opencode_default", driverKind: "opencode", displayName: "OpenCode", availability: "available",
    localObservation: { state: "not_required", checkedAt: null, staleAfter: null },
    supports: { rootChat: true, resume: false, cancellation: true, attachments: [], tools: [],
      approvals: false, userInput: false, worktrees: "none", resources: [], interactionModes: [], permissionModes: [] },
    workspaceRequirement: "none", catalogRevision: "fixture",
    models: [{ id: "opencode:big-pickle", displayName: "Big Pickle", availability: "available",
      capabilities: [], supportsToolUse: false, supportsVision: false }],
    options: [], skills: [], commands: [], setupActions: [],
    defaultSelection: { instanceId: "opencode_default", model: "opencode:big-pickle" },
    ...fields,
  };
  return { revision: "fixture", drivers: [], instances: [instance] };
}
const matrix = (state: "ready" | "credit_required") => catalog({
  id: "matrix_pi_default", driverKind: "matrix_pi", displayName: "Matrix AI",
  availability: state === "ready" ? "available" : "unavailable", connectionState: state,
  defaultSelection: undefined, localObservation: undefined,
});

it("projects only two exact read-only canonical choices for this owner", async () => {
  const read = vi.fn(async (_principal, selection) => selection.instanceId === "matrix_pi_default" ? matrix("ready") : catalog());
  const signal = new AbortController().signal;
  await expect(readFirstRunProviderChoices(read, principal, signal)).resolves.toEqual({
    matrixAi: "ready", freeStarter: { modelId: "opencode:big-pickle", modelLabel: "Big Pickle" },
  });
  expect(read.mock.calls.map(([requestedOwner, selection, options]) => [requestedOwner, selection.instanceId, options])).toEqual([
    [principal, "matrix_pi_default", { firstRunReadOnly: true, signal }],
    [principal, "opencode_default", { firstRunReadOnly: true, signal }],
  ]);
});

it.each([
  { localObservation: undefined },
  { availability: "unavailable" as const },
  { defaultSelection: { instanceId: "opencode_default", model: "anthropic:claude-fable-5" } },
  { workspaceRequirement: "project_required" as const },
])("withholds Free without canonical keyless readiness: %j", async fields => {
  const read = vi.fn(async (_principal, selection) => selection.instanceId === "matrix_pi_default"
    ? matrix("credit_required") : catalog(fields));
  await expect(readFirstRunProviderChoices(read, principal, new AbortController().signal)).resolves.toEqual({ matrixAi: "credit_required" });
});

it("promotes a connected row only with an available model from its exact canonical Chat instance", async () => {
  const read = vi.fn(async (_principal, selection) => selection.instanceId === "codex_default" ? catalog({
    id: "codex_default", driverKind: "codex", availability: "available", localObservation: undefined,
    models: [{ id: "gpt-fixture", displayName: "GPT fixture", availability: "available", capabilities: [],
      supportsToolUse: false, supportsVision: false }], defaultSelection: { instanceId: "codex_default", model: "gpt-fixture" },
  }) : catalog({ id: "claude_code_default", driverKind: "claude_code", availability: "unavailable", defaultSelection: undefined }));
  const signal = new AbortController().signal;
  await expect(readFirstRunNativeModels(read, principal, [
    { harness: "claude", state: "signed_in" }, { harness: "codex", state: "signed_in", modelLabel: "Selected in Codex" },
  ], signal)).resolves.toEqual([
    { harness: "claude", state: "signed_in" }, { harness: "codex", state: "ready", modelLabel: "GPT fixture" },
  ]);
});
