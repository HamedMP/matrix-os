// @vitest-environment jsdom
// Outcome (Figma 5.1, Web Studio): the master chat's connector chips read the same owner inventories as MCP Settings,
// through this document's session client (MCP servers) and its gateway with session cookies (integrations).
// Faults detected: a source bound to another gateway, a cookie-less or cached integrations read, a new source per
// render (which would restart the read on every render).
import { afterEach, describe, expect, it, vi } from "vitest";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { webStudioConnectorsSource } from "../../shell/src/components/studio/web-studio-connectors";

afterEach(() => { vi.unstubAllGlobals(); });

describe("webStudioConnectorsSource", () => {
  it("is one stable source over the session MCP read and the gateway integrations read", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/integrations")) return Response.json([{ id: "linear-id", service: "linear", status: "active", account_label: "ENG" }]);
      return Response.json({ ok: true, result: { items: [{ id: "github-id", name: "GitHub", host: "api.github.test", status: "ready", enabled: true, toolCount: 3, reason: null }] } });
    });
    vi.stubGlobal("fetch", fetcher);
    const source = webStudioConnectorsSource();
    expect(webStudioConnectorsSource()).toBe(source);
    const result = await source.list(new AbortController().signal);
    expect(result).toEqual({ status: "ready", error: null, connectors: [
      { id: "mcp:github-id", name: "GitHub", scope: "global", kind: "mcp" },
      { id: "integration:linear-id", name: "Linear · ENG", scope: "global", kind: "integration" },
    ] });
    const integrations = fetcher.mock.calls.find(([input]) => String(input).endsWith("/api/integrations"));
    expect(String(integrations?.[0])).toBe(`${getGatewayUrl()}/api/integrations`);
    expect(integrations?.[1]).toMatchObject({ credentials: "include", cache: "no-store" });
    expect(fetcher.mock.calls.some(([input]) => String(input).endsWith("/api/v1/mcp.servers.list"))).toBe(true);
  });
});
