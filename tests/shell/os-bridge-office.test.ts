import { runInNewContext } from "node:vm";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { OFFICE_HOME_BRIDGE_PATH, OFFICE_HOME_TIMEOUT_MS } from "../../packages/contracts/src/office-home";
import { buildBridgeScript } from "../../shell/src/lib/os-bridge";
import { isAllowedBridgeFetchUrl } from "../../shell/src/components/app-viewer-bridge-policy";
import { appBridgeTimeoutMs, prepareAppBridgeFetch, readAppBridgeResponse } from "../../shell/src/components/app-capability-request";
import { prepareBridgeFetchRequest } from "../../shell/src/components/app-viewer-bridge-request";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeService } from "../../packages/gateway/src/office/home/service.js";
import { createOfficeHomeBridgeRoutes } from "../../packages/gateway/src/office/home/routes.js";

interface OfficeHome {
  list(options: { view: string }): Promise<{ items: Array<{ path: string; id: string; revision: number }> }>;
  touch(options: { path: string; edited: boolean }): Promise<{ item: { id: string; revision: number } }>;
  pin(options: { id: string; pinned: boolean; baseRevision: number }): Promise<unknown>;
}

let home: string;
let db: Kysely<OfficeHomeDatabase>;
let gateway: Hono;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "office-bridge-"));
  await mkdir(join(home, "docs"));
  await writeFile(join(home, "docs", "plan.docx"), "x");
  db = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapOfficeHomeDatabase(db);
  gateway = new Hono();
  gateway.route(OFFICE_HOME_BRIDGE_PATH, createOfficeHomeBridgeRoutes({
    service: new OfficeHomeService({ homePath: home, repository: new OfficeHomeRepository(db) }),
    homePath: home, ownerIds: ["owner"], resolveOwner: () => "owner", enabled: () => true,
    appAllowed: async (_home, app) => app === "docs" || app === "sheets",
  }));
});
afterEach(async () => { await db.destroy(); await rm(home, { recursive: true, force: true }); });

/**
 * Runs the real injected script in a VM and plays the trusted parent with the
 * same prepare/read helpers AppViewer uses; the parent's fetch goes into the
 * real gateway bridge route.
 */
function mountBridge(appName: string) {
  const sent: Array<{ url: string; body: unknown }> = [];
  const hostErrors: unknown[] = [];
  class Channel {
    port1 = { close: vi.fn(), onmessage: undefined as undefined | ((event: { data: unknown }) => void) };
    port2 = { reply: (data: unknown) => this.port1.onmessage?.({ data }) };
  }
  const window = {
    MatrixOS: undefined as undefined | { officeHome: OfficeHome },
    addEventListener: () => undefined,
    parent: {
      postMessage(message: { type: string; app: string; payload: unknown }, _origin: string, ports?: Channel["port2"][]) {
        const port = ports?.[0];
        if (!port || message.type !== "os:bridge-fetch") return;
        void (async () => {
          try {
            const bound = prepareBridgeFetchRequest(message.app, message.payload);
            sent.push({ url: bound.url, body: JSON.parse(bound.init.body as string) });
            const response = await gateway.request(bound.url, { method: "POST", headers: bound.init.headers, body: bound.init.body as string });
            const body = await readAppBridgeResponse(response, bound);
            port.reply({ ok: response.ok, status: response.status, body: response.ok ? body : null });
          } catch (error: unknown) {
            hostErrors.push(error);
            port.reply({ ok: false, error: "App request unavailable" });
          }
        })();
      },
    },
  };
  runInNewContext(buildBridgeScript(appName), {
    window, document: { documentElement: { dataset: {} }, createElement: () => ({}), head: { appendChild: vi.fn() } },
    MessageChannel: Channel, setTimeout, clearTimeout, console, Uint8Array, atob, btoa, Date, Error, Object, JSON, Promise,
  });
  return { officeHome: window.MatrixOS!.officeHome, sent, hostErrors };
}

describe("MatrixOS.officeHome on Web", () => {
  // Fault: the bridge never reaches the route, or loses the app identity.
  it("touches and lists through the real route with the app bound by the host", async () => {
    const { officeHome, sent } = mountBridge("docs");
    const { item } = await officeHome.touch({ path: "docs/plan.docx", edited: false });
    expect(item.revision).toBe(1);
    const listed = await officeHome.list({ view: "recent" });
    expect(listed.items.map((i) => i.path)).toEqual(["docs/plan.docx"]);
    expect(sent.every((request) => (request.body as { app: string }).app === "docs")).toBe(true);
  });

  // Fault: an app names another app and reads its rows.
  it("drops an app name the frame supplies and refuses apps other than Docs and Sheets", async () => {
    expect(JSON.parse(prepareAppBridgeFetch("sheets", OFFICE_HOME_BRIDGE_PATH, { method: "POST", body: JSON.stringify({ app: "docs", kind: "home.list", view: "recent" }) }).init.body as string).app).toBe("sheets");
    const { officeHome, hostErrors } = mountBridge("notes");
    await expect(officeHome.list({ view: "recent" })).rejects.toMatchObject({ name: "OfficeHomeBridgeError", code: "unavailable" });
    expect(hostErrors).toHaveLength(1);
  });

  // Fault: Calendar's flag probe is refused by the host, or Calendar can send a home kind.
  it("lets Calendar ask only whether the home is on", async () => {
    expect(JSON.parse(prepareAppBridgeFetch("calendar", OFFICE_HOME_BRIDGE_PATH, { method: "POST", body: JSON.stringify({ kind: "home.enabled" }) }).init.body as string)).toEqual({ app: "calendar", input: { kind: "home.enabled" } });
    expect(() => prepareAppBridgeFetch("calendar", OFFICE_HOME_BRIDGE_PATH, { method: "POST", body: JSON.stringify({ kind: "home.list", view: "recent" }) })).toThrow();
  });

  // Fault: a server conflict reaches the app as a generic failure instead of `conflict`.
  it("surfaces the route's error code", async () => {
    const { officeHome } = mountBridge("docs");
    const { item } = await officeHome.touch({ path: "docs/plan.docx", edited: false });
    await officeHome.pin({ id: item.id, pinned: true, baseRevision: item.revision });
    await expect(officeHome.pin({ id: item.id, pinned: false, baseRevision: item.revision })).rejects.toMatchObject({ code: "conflict" });
  });

  // Fault: the office path is reachable with a subpath or a GET, or uses the default timeout.
  it("allows exactly POST /api/bridge/office with the office timeout", () => {
    expect(isAllowedBridgeFetchUrl("docs", OFFICE_HOME_BRIDGE_PATH, "POST")).toBe(true);
    for (const url of ["/api/bridge/office/list", "/api/bridge/office?x=1", "/api/bridge/office%2Fx"]) expect(isAllowedBridgeFetchUrl("docs", url, "POST")).toBe(false);
    expect(() => prepareBridgeFetchRequest("docs", { url: OFFICE_HOME_BRIDGE_PATH, init: { method: "GET" } })).toThrow();
    expect(appBridgeTimeoutMs(OFFICE_HOME_BRIDGE_PATH)).toBe(OFFICE_HOME_TIMEOUT_MS);
  });
});
