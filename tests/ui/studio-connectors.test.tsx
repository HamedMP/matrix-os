// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { createMatrixClient } from "@matrix-os/client";
import { describe, expect, it, vi } from "vitest";
import {
  createStudioConnectorsSource, fetchMcpControlsTransport, useStudioConnectors,
  type StudioConnectorsResult, type StudioConnectorsSource,
} from "../../packages/ui/src/mcp-settings/index";

const origin = "https://matrix.test";
const mcpRow = { id: "github-id", name: "GitHub", host: "api.github.test", status: "ready", enabled: true, toolCount: 3, reason: null };
const integration = { id: "linear-id", service: "linear", status: "active", account_label: "ENG", account_email: "qa@example.test" };

function fixture(servers: unknown[], accounts: unknown[]) {
  const platformFetch = vi.fn<typeof fetch>(async () => Response.json({ ok: true, result: { items: servers } }));
  const gatewayFetch = vi.fn<typeof fetch>(async () => Response.json(accounts));
  const api = createMatrixClient({ platformUrl: origin, auth: { kind: "session" }, fetch: platformFetch });
  const source = createStudioConnectorsSource(api, fetchMcpControlsTransport(origin, gatewayFetch));
  return { api, source, platformFetch, gatewayFetch };
}

describe("Studio connectors", () => {
  it("uses the owner Settings read and projects only live connections with display names and scope", async () => {
    const { api, source, platformFetch, gatewayFetch } = fixture(
      [mcpRow, { ...mcpRow, id: "pending", status: "auth_required" }, { ...mcpRow, id: "off", enabled: false }],
      [integration, { ...integration, id: "inactive", status: "expired" }, { id: "unknown", service: "linear" }],
    );
    try {
      const result = await source.list(new AbortController().signal);
      expect(result).toEqual({ status: "ready", error: null, connectors: [
        { id: "mcp:github-id", name: "GitHub", scope: "global", kind: "mcp" },
        { id: "integration:linear-id", name: "Linear · ENG", scope: "global", kind: "integration" },
      ] });
      expect(String(platformFetch.mock.calls[0]?.[0])).toBe(origin + "/api/v1/mcp.servers.list");
      expect(JSON.parse(String(platformFetch.mock.calls[0]?.[1]?.body))).toEqual({ includeDiagnostics: true });
      expect(gatewayFetch).toHaveBeenCalledWith(origin + "/api/integrations", expect.objectContaining({ credentials: "include", cache: "no-store" }));
    } finally { api.dispose(); }
  });

  it("keeps other verified rows when a source fails and exposes safe error copy", async () => {
    const api = createMatrixClient({
      platformUrl: origin, auth: { kind: "session" },
      fetch: async () => Response.json({ error: "private MCP details" }, { status: 503 }),
    });
    const source = createStudioConnectorsSource(api, { get: async () => [{ ...integration, account_label: "qa@example.test" }] });
    try {
      expect(await source.list(new AbortController().signal)).toEqual({
        status: "error", error: "Could not load all connections.",
        connectors: [{ id: "integration:linear-id", name: "Linear", scope: "global", kind: "integration" }],
      });
    } finally { api.dispose(); }
  });

  it("bounds the legacy response body and the returned inventory", async () => {
    const accounts = Array.from({ length: 250 }, (_, index) => ({ ...integration, id: `linear-${index}` }));
    const { api, source } = fixture([], accounts);
    try {
      expect((await source.list(new AbortController().signal)).connectors).toHaveLength(100);
      const oversized = createStudioConnectorsSource(api,
        fetchMcpControlsTransport(origin, async () => new Response(" ".repeat(512 * 1024) + "[]")));
      expect(await oversized.list(new AbortController().signal)).toMatchObject({ status: "error", connectors: [] });
    } finally { api.dispose(); }
  });

  it("starts only for an owner, aborts the old read and hides its results when the owner changes", async () => {
    const requests: { signal: AbortSignal; resolve: (value: StudioConnectorsResult) => void }[] = [];
    const source: StudioConnectorsSource = {
      list: vi.fn((signal) => new Promise(resolve => requests.push({ signal, resolve }))),
    };
    const ready = (name: string): StudioConnectorsResult => ({
      status: "ready", error: null, connectors: [{ id: "a", name, scope: "global", kind: "mcp" }],
    });
    const { result, rerender } = renderHook(({ owner }: { owner: string | null }) => useStudioConnectors(source, owner),
      { initialProps: { owner: null as string | null } });
    expect(result.current.status).toBe("idle");
    expect(source.list).not.toHaveBeenCalled();
    rerender({ owner: "owner-a" });
    expect(result.current.status).toBe("loading");
    await act(async () => requests[0]!.resolve(ready("First owner")));
    expect(result.current.connectors[0]?.name).toBe("First owner");
    act(() => result.current.refresh());
    rerender({ owner: "owner-b" });
    expect(requests[1]!.signal.aborted).toBe(true);
    expect(result.current).toMatchObject({ status: "loading", connectors: [] });
    await act(async () => requests[1]!.resolve(ready("Late first owner")));
    expect(result.current.connectors).toEqual([]);
    await act(async () => requests[2]!.resolve(ready("Second owner")));
    await waitFor(() => expect(result.current.connectors[0]?.name).toBe("Second owner"));
    rerender({ owner: null });
    expect(result.current).toMatchObject({ status: "idle", connectors: [] });
  });
});
