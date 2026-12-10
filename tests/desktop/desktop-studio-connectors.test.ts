// Outcome (Figma 5.1, Electron Studio): the master chat's connector chips read the same owner inventories as MCP
// Settings through the signed-in ApiClient: MCP servers over the session SDK, integrations as a bounded, uncached
// owner read that keeps the session on a read denial.
// Faults detected: a read outside the signed-in ApiClient, a dropped abort signal or byte cap, a cached read, a read
// denial that signs the owner out.
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@desktop/renderer/src/lib/api";
import { desktopStudioConnectorsSource } from "@desktop/renderer/src/features/studio/desktop-studio-connectors";

describe("desktopStudioConnectorsSource", () => {
  it("reads MCP servers and integrations through the signed-in ApiClient", async () => {
    const api = {
      get: vi.fn(async () => [{ id: "linear-id", service: "linear", status: "active", account_label: "ENG" }]),
      post: vi.fn(async () => ({ ok: true, result: { items: [{ id: "github-id", name: "GitHub", host: "api.github.test", status: "ready", enabled: true, toolCount: 3, reason: null }] } })),
    };
    const signal = new AbortController().signal;
    const result = await desktopStudioConnectorsSource(api as unknown as ApiClient).list(signal);
    expect(result).toEqual({ status: "ready", error: null, connectors: [
      { id: "mcp:github-id", name: "GitHub", scope: "global", kind: "mcp" },
      { id: "integration:linear-id", name: "Linear · ENG", scope: "global", kind: "integration" },
    ] });
    expect(api.get).toHaveBeenCalledWith("/api/integrations", expect.objectContaining({
      signal, maxBytes: expect.any(Number), cache: "no-store", retainSessionOnReadDenial: true,
    }));
    expect(api.post).toHaveBeenCalledWith("/api/v1/mcp.servers.list", { includeDiagnostics: true }, expect.anything());
  });
});
