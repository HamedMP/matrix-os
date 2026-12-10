import { expect, it, vi } from "vitest";
import type { ComputerBinding } from "../../packages/ui/src/computers/computer-binding";
import { createBoundProviderSettingsTransport, createHarnessDiscoveryState, ProviderSettingsTransportError, withHarnessDiscovery } from "../../packages/ui/src/agents-providers/bound-settings-transport";
import { providerSettingsSnapshotPath } from "../../packages/ui/src/provider-projection-paths";

// WS-15 93.7 (2798 §3.5.1): the snapshot read opts into local harness discovery; Set path is a PUT on the bound
// computer (the binding adds the expected target), and a stale revision surfaces as revision_conflict.
// Faults: discovery never requested; the path sent as GET or to another computer; a 409 read as generic failure.
function binding(response: Response): ComputerBinding & { request: ReturnType<typeof vi.fn> } {
  return { computerId: "c", kind: "hosted", target: { ownerId: "o", machineId: "m", runtimeSlot: "primary" } as never, generation: 1,
    signal: new AbortController().signal, request: vi.fn(async () => response) };
}

// Lead #24e: harness discovery probes CLIs, so the snapshot read opts in only while All harnesses (93.7) is open.
it("asks for harness discovery, with its safety detail, only when asked", () => {
  const plain = new URL(providerSettingsSnapshotPath(), "https://x").searchParams;
  expect(plain.has("includeHarnessDiscovery")).toBe(false);
  const params = new URL(providerSettingsSnapshotPath(false, true), "https://x").searchParams;
  expect(params.get("includeHarnessDiscovery")).toBe("true");
  // WS-15 3529bd37cc: without this opt-in a blocked executable comes back as legacy not_found_on_path.
  expect(params.get("includeHarnessDiscoverySafety")).toBe("true");
});

it("adds discovery to snapshot reads only while the flag is on", async () => {
  const bound = binding(Response.json({}));
  const discovery = createHarnessDiscoveryState();
  const transport = withHarnessDiscovery(createBoundProviderSettingsTransport(bound), discovery.isOpen);
  await transport.getSnapshot().catch(() => undefined);
  expect(String(bound.request.mock.calls[0]![0])).not.toContain("includeHarnessDiscovery");
  bound.request.mockResolvedValueOnce(Response.json({}));
  discovery.setOpen(true);
  const rebound = withHarnessDiscovery(createBoundProviderSettingsTransport(bound), discovery.isOpen);
  await rebound.getSnapshot().catch(() => undefined);
  expect(String(bound.request.mock.calls[1]![0])).toContain("includeHarnessDiscovery=true");
});

it("puts a harness path on the bound computer", async () => {
  const bound = binding(Response.json({ revision: 5 }));
  const result = await createBoundProviderSettingsTransport(bound).setHarnessPath!("codex", { baseRevision: 4, path: "/opt/codex" });
  expect(result).toEqual({ revision: 5 });
  expect(bound.request).toHaveBeenCalledWith("/api/ai/provider-settings/harnesses/codex/path",
    expect.objectContaining({ method: "PUT", body: { baseRevision: 4, path: "/opt/codex" } }));
});

it("surfaces a stale revision as revision_conflict", async () => {
  const bound = binding(Response.json({ error: { code: "revision_conflict" } }, { status: 409 }));
  await expect(createBoundProviderSettingsTransport(bound).setHarnessPath!("acp:gemini", { baseRevision: 1, path: null }))
    .rejects.toMatchObject({ code: "revision_conflict" });
  expect(bound.request.mock.calls[0]![0]).toBe("/api/ai/provider-settings/harnesses/acp%3Agemini/path");
  expect(ProviderSettingsTransportError).toBeTruthy();
});
