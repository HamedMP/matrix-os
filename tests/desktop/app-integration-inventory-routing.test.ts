import { describe, expect, it, vi } from "vitest";
import { createNativeAppIntegrations, isAllowedNativeAppGatewayRequest, NativeAppGatewayRequestSchema } from "@desktop/shared/native-app-gateway";
import { isAllowedBridgeFetchUrl } from "../../shell/src/components/app-viewer-bridge-policy";
import { authorizeBridgeFetchRequest, resolveBridgeFetchUrl } from "../../shell/src/components/app-viewer-bridge-request";
import { NativeAppBridge, createNativeAppGatewayRequester } from "@desktop/main/embeds/native-app-bridge";

const inventory = [{ id: "connection-personal", service: "gmail", account_label: "Personal", account_email: "owner@example.com", status: "active", scopes: ["private-provider-detail"] }];

describe("first-party app connection inventory", () => {
  it("reads central owner connections, strips extra fields and retains exact account bindings", async () => {
    const invoke = vi.fn().mockResolvedValue(inventory);
    await expect(createNativeAppIntegrations(invoke)()).resolves.toEqual([{ id: "connection-personal", service: "gmail", account_label: "Personal", account_email: "owner@example.com", status: "active" }]);
    expect(invoke).toHaveBeenCalledWith({ url: "/api/integrations" });
  });
  it("keeps failed inventory unknown rather than reporting no connected accounts", async () => {
    for (const value of [{ error: "unavailable" }, { services: inventory }, null, [{ ...inventory[0], id: "../unsafe" }]]) {
      await expect(createNativeAppIntegrations(vi.fn().mockResolvedValue(value))()).rejects.toThrow();
    }
    await expect(createNativeAppIntegrations(vi.fn().mockResolvedValue([]))()).resolves.toEqual([]);
  });
  it("authorizes only the exact inventory GET for verified starter identities in both clients", () => {
    const verified = { verifiedStarter: true };
    expect(NativeAppGatewayRequestSchema.safeParse({ url: "/api/integrations" }).success).toBe(true);
    expect(isAllowedNativeAppGatewayRequest("subscriptions", "subscriptions", { url: "/api/integrations" }, verified)).toBe(true);
    for (const app of ["subscriptions", "app-gallery"]) {
      expect(isAllowedBridgeFetchUrl(app, "/api/integrations", "GET", verified)).toBe(true);
      for (const url of ["/api/integrations/sync", "/api/integrations?owner=other", "/api/integrations/", "/api/../api/integrations"]) {
        expect(isAllowedBridgeFetchUrl(app, url, "GET", verified)).toBe(false);
        expect(isAllowedNativeAppGatewayRequest(app, app, { url }, verified)).toBe(false);
      }
      expect(isAllowedBridgeFetchUrl(app, "/api/integrations", "POST", verified)).toBe(false);
    }
    expect(isAllowedNativeAppGatewayRequest("custom/subscriptions", "subscriptions", { url: "/api/integrations" }, verified)).toBe(false);
    expect(isAllowedBridgeFetchUrl("owner-copy", "/api/integrations", "GET", verified)).toBe(false);
  });
  it("a starter's slug alone gets no owner inventory in either client (ENG-764 P0-1)", () => {
    for (const provenance of [undefined, {}, { verifiedStarter: false }]) {
      expect(isAllowedBridgeFetchUrl("subscriptions", "/api/integrations", "GET", provenance)).toBe(false);
      expect(isAllowedBridgeFetchUrl("apps/subscriptions", "/api/integrations", "GET", provenance)).toBe(false);
      expect(isAllowedNativeAppGatewayRequest("subscriptions", "subscriptions", { url: "/api/integrations" }, provenance)).toBe(false);
    }
    // The gallery is a bundled system app, never a Store install: its name is reserved instead.
    expect(isAllowedBridgeFetchUrl("app-gallery", "/api/integrations", "GET")).toBe(true);
    expect(isAllowedNativeAppGatewayRequest("app-gallery", "app-gallery", { url: "/api/integrations" })).toBe(true);
  });
  describe("the Electron requester asks the gateway whether the folder is the bundled starter (ENG-764 P0-1)", () => {
    const requester = (answer: () => Response | Promise<Response>) => {
      const fetchFn = vi.fn(async (url: string | URL | Request) => String(url).endsWith("/provenance") ? answer() : Response.json(inventory));
      return { fetchFn, request: createNativeAppGatewayRequester({ getGatewayOrigin: () => "https://gateway.test", getToken: () => "synthetic", fetchFn }) };
    };
    it("reads the inventory only after the gateway vouches for the starter", async () => {
      const { fetchFn, request } = requester(() => Response.json({ starter: true }));
      await expect(request("subscriptions", { url: "/api/integrations" })).resolves.toEqual(inventory);
      expect(fetchFn.mock.calls.map(call => String(call[0]))).toEqual(["https://gateway.test/api/app-gallery/subscriptions/provenance", "https://gateway.test/api/integrations"]);
      expect(fetchFn.mock.calls[0]![1]).toMatchObject({ method: "GET", redirect: "error", headers: { authorization: "Bearer synthetic" } });
    });
    it.each([
      ["a community app on the starter's slug", () => Response.json({ starter: false })],
      ["an unexpected answer", () => Response.json({ starter: true, also: "this" })],
      ["a gateway failure", () => Response.json({ error: "unavailable" }, { status: 503 })],
      ["an answer that is not JSON", () => new Response("yes")],
    ])("never requests the inventory for %s", async (_name, answer) => {
      const { fetchFn, request } = requester(answer);
      await expect(request("subscriptions", { url: "/api/integrations" })).rejects.toThrow();
      expect(fetchFn.mock.calls.map(call => String(call[0]))).toEqual(["https://gateway.test/api/app-gallery/subscriptions/provenance"]);
    });
    it("lets the registered sender through to that check, and nothing else", async () => {
      const { fetchFn, request } = requester(() => Response.json({ starter: false }));
      const bridge = new NativeAppBridge({ authGeneration: () => 1, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: request, gatewayOrigin: () => "https://gateway.test" });
      bridge.register(7, "subscriptions", "subscriptions");
      const sender = { id: 7, url: "https://gateway.test/apps/subscriptions/" };
      await expect(bridge.gatewayFetch(sender, { url: "/api/integrations" })).rejects.toThrow();
      await expect(bridge.gatewayFetch(sender, { url: "/api/app-gallery" })).rejects.toThrow();
      expect(fetchFn.mock.calls.map(call => String(call[0]))).toEqual(["https://gateway.test/api/app-gallery/subscriptions/provenance"]);
      bridge.unregister(7);
    });
  });
  describe("the web bridge asks the gateway whether the folder is the bundled starter (ENG-764 P0-1)", () => {
    const payload = { url: "/api/integrations" };
    const gateway = "https://app.matrix-os.com/vm/maya";
    const signal = new AbortController().signal;
    it("allows the inventory read only after the gateway vouches for the starter", async () => {
      const fetchFn = vi.fn(async () => Response.json({ starter: true }));
      await expect(authorizeBridgeFetchRequest("apps/subscriptions", payload, { gatewayUrl: gateway, signal, fetchFn })).resolves.toMatchObject({ url: "/api/integrations", init: { method: "GET" } });
      expect(fetchFn).toHaveBeenCalledOnce();
      expect(String(fetchFn.mock.calls[0]![0])).toBe(`${gateway}/api/app-gallery/subscriptions/provenance`);
      expect(fetchFn.mock.calls[0]![1]).toMatchObject({ method: "GET", redirect: "error" });
    });
    it.each([
      ["a community app on the starter's slug", async () => Response.json({ starter: false })],
      ["an unexpected answer", async () => Response.json({ starter: true, also: "this" })],
      ["a gateway failure", async () => Response.json({ error: "unavailable" }, { status: 503 })],
      ["an unreachable gateway", async () => { throw new TypeError("fetch failed"); }],
    ])("blocks the inventory read for %s", async (_name, fetchFn) => {
      await expect(authorizeBridgeFetchRequest("subscriptions", payload, { gatewayUrl: gateway, signal, fetchFn })).rejects.toThrow("Blocked bridge fetch URL");
    });
    it("asks nothing for requests that need no provenance", async () => {
      const fetchFn = vi.fn(async () => Response.json({ starter: true }));
      await expect(authorizeBridgeFetchRequest("app-gallery", payload, { gatewayUrl: gateway, signal, fetchFn })).resolves.toMatchObject({ url: "/api/integrations" });
      await expect(authorizeBridgeFetchRequest("garden", payload, { gatewayUrl: gateway, signal, fetchFn })).rejects.toThrow("Blocked bridge fetch URL");
      await expect(authorizeBridgeFetchRequest("subscriptions", { url: "/api/integrations", init: { method: "POST" } }, { gatewayUrl: gateway, signal, fetchFn })).rejects.toThrow("Blocked bridge fetch URL");
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });
  it("routes account inventory to the platform while keeping app data on the selected preview computer", () => {
    const gateway = "https://app.matrix-os.com/vm/pr-2304/~runtime/pr-2304";
    expect(resolveBridgeFetchUrl(gateway, "/api/integrations")).toBe("https://app.matrix-os.com/api/integrations");
    expect(resolveBridgeFetchUrl(gateway, "/api/bridge/query")).toBe(`${gateway}/api/bridge/query`);
    expect(resolveBridgeFetchUrl("http://localhost:4000", "/api/integrations")).toBe("http://localhost:4000/api/integrations");
  });
});
