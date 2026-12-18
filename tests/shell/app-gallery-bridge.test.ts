import { runInNewContext } from "node:vm";
import { describe, it, expect, vi } from "vitest";
import { isAllowedBridgeFetchUrl } from "../../shell/src/components/app-viewer-bridge-policy";
import { buildBridgeScript } from "../../shell/src/lib/os-bridge";
import { parseGalleryInventory } from "../../home/app-templates/connected-starter/src/generated-inventory";
import { uniqueConnection } from "../../home/app-templates/connected-starter/src/import";

describe("gallery bridge permission", () => {
  it("grants only exact catalog GET and safe install POST to gallery", () => {
    expect(
      isAllowedBridgeFetchUrl("app-gallery", "/api/app-gallery", "GET"),
    ).toBe(true);
    expect(
      isAllowedBridgeFetchUrl(
        "apps/app-gallery",
        "/api/app-gallery/folio/install",
        "POST",
      ),
    ).toBe(true);
    expect(
      isAllowedBridgeFetchUrl("app-gallery", "/api/app-gallery", "POST"),
    ).toBe(false);
    expect(
      isAllowedBridgeFetchUrl(
        "app-gallery",
        "/api/app-gallery/folio/install",
        "GET",
      ),
    ).toBe(false);
    expect(isAllowedBridgeFetchUrl("folio", "/api/app-gallery", "GET")).toBe(
      false,
    );
  });
  it("rejects aliases, queries, traversal, external URLs and unrelated routes", () => {
    for (const url of [
      "/api/app-gallery?x=1",
      "/api/app-gallery#x",
      "/api/app-gallery/",
      "/api/../api/app-gallery",
      "https://bridge.invalid/api/app-gallery",
      "//bridge.invalid/api/app-gallery",
      "/api/app-gallery/%66olio/install",
      "/api/app-gallery/Folio/install",
      "/api/app-gallery/folio/install?x=1",
      "/api/app-gallery/folio/install/",
      "/api/apps/folio",
      "/api/system/activity",
    ])
      expect(isAllowedBridgeFetchUrl("app-gallery", url, "POST")).toBe(false);
  });
  it("retains inventory GET but blocks service execution for gallery", () => {
    expect(
      isAllowedBridgeFetchUrl("app-gallery", "/api/integrations", "GET"),
    ).toBe(true);
    expect(
      isAllowedBridgeFetchUrl("app-gallery", "/api/integrations", "POST"),
    ).toBe(false);
    expect(
      isAllowedBridgeFetchUrl("app-gallery", "/api/integrations?x=1", "GET"),
    ).toBe(false);
  });
  function inventoryFor(app: string, inventory: unknown[]) {
    class Channel {
      port1 = { close: vi.fn(), onmessage: undefined as undefined | ((event: unknown) => void) };
      port2 = { reply: (data: unknown) => this.port1.onmessage?.({ data }) };
    }
    const window = { MatrixOS: undefined as undefined | { integrations(): Promise<unknown> }, addEventListener: vi.fn(), parent: {
      postMessage(message: { payload: { url: string } }, _origin: string, ports: Channel["port2"][]) {
        expect(message.payload.url).toBe("/api/integrations");
        ports[0]!.reply({ ok: true, body: inventory });
      },
    } };
    runInNewContext(buildBridgeScript(app), {
      window, document: { documentElement: { dataset: {} }, createElement: () => ({}), head: { appendChild: vi.fn() } },
      MessageChannel: Channel, setTimeout, clearTimeout, console,
    });
    return window.MatrixOS!.integrations();
  }

  const hosted = { id: "hosted", service: "posthog_oauth", account_label: "Hosted", status: "active" };
  const us = { ...hosted, id: "us", account_label: "PostHog US API" };
  const eu = { ...hosted, id: "eu", account_label: "PostHog EU API", account_email: "eu@example.test" };
  const archived = { id: "legacy", service: "posthog", account_label: "Legacy", status: "reconnect_required" };

  it("offers each active PostHog account with its original identity to installed Analytics only", async () => {
    const inventory = [hosted, archived, us, { ...eu, id: "expired", status: "auth_required" }, eu];
    const rows = parseGalleryInventory(await inventoryFor("analytics", inventory));
    expect(rows.slice(0, inventory.length)).toEqual(inventory);
    expect(rows.filter(row => row.service === "posthog" && row.status === "active")).toEqual([
      { ...hosted, service: "posthog" },
      { ...us, service: "posthog" },
      { ...eu, service: "posthog" },
    ]);
    expect(uniqueConnection(rows, "posthog", eu.account_label)).toBe(true);
    await expect(inventoryFor("folio", inventory)).resolves.toEqual(inventory);
  });

  it("keeps shared labels ambiguous instead of selecting the first PostHog account", async () => {
    const rows = parseGalleryInventory(await inventoryFor("analytics", [us, { ...eu, account_label: us.account_label }]));
    expect(rows.filter(row => row.service === "posthog").map(row => row.id)).toEqual(["us", "eu"]);
    expect(uniqueConnection(rows, "posthog", us.account_label)).toBe(false);
  });

  it("never exposes only part of the legacy account list at the inventory limit", async () => {
    const filler = Array.from({ length: 1996 }, (_, index) => ({ ...archived, id: "old-" + index }));
    const full = [us, ...filler, eu];
    expect(parseGalleryInventory(await inventoryFor("analytics", full))).toHaveLength(2000);
    const nearLimit = [...full, archived];
    await expect(inventoryFor("analytics", nearLimit)).resolves.toEqual(nearLimit);
    await expect(inventoryFor("folio", nearLimit)).resolves.toEqual(nearLimit);
  });
});

it.each([2049,4096])("opens a catalog-verified long owner root at %i characters through its manifest identity",async length=>{
 const {resolveAppBridgeLaunch}=await import("../../shell/src/lib/app-bridge-launch");
 const {catalogAppLaunchPath}=await import("../../shell/src/lib/app-catalog-launch");
 const count=Math.ceil((length-4)/256);
 const path="apps/"+Array.from({length:count},(_,i)=>"a".repeat(i===count-1?length-5-(count-1)*256:255)).join("/");
 const row={slug:"folio",name:"Owner Folio",path:`/files/${path}/index.html`};
 vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify([row]))));
 try{expect(catalogAppLaunchPath(row)).toBe("apps/folio/index.html");
 await expect(resolveAppBridgeLaunch("Folio","matrix-app:folio",new AbortController().signal)).resolves.toEqual({name:"Owner Folio",path:"apps/folio/index.html"});
 }finally{vi.unstubAllGlobals();}
});
