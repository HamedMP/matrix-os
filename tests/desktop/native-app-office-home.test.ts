import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { APP_OFFICE_HOME_CHANNEL, OFFICE_HOME_BRIDGE_PATH, officeHomeErrorBody } from "../../packages/contracts/src/office-home";
import { NativeAppBridge } from "../../desktop/src/main/embeds/native-app-bridge";
import { createNativeAppOfficeHomeRequester } from "../../desktop/src/main/embeds/native-app-office-home";
import { createNativeAppOfficeHomeBridge } from "../../desktop/src/shared/native-app-office-home";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeService } from "../../packages/gateway/src/office/home/service.js";
import { createOfficeHomeBridgeRoutes } from "../../packages/gateway/src/office/home/routes.js";

vi.mock("electron", () => ({ contextBridge: {}, ipcRenderer: { invoke: vi.fn() } }));

type Handler = (event: unknown, input: unknown) => Promise<unknown>;
let home: string;
let db: Kysely<OfficeHomeDatabase>;
let gateway: Hono;
const seenBodies: Array<{ app: string }> = [];

beforeEach(async () => {
  seenBodies.length = 0;
  home = await mkdtemp(join(tmpdir(), "office-native-"));
  await mkdir(join(home, "docs"));
  await writeFile(join(home, "docs", "plan.docx"), "x");
  db = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapOfficeHomeDatabase(db);
  gateway = new Hono();
  gateway.route(OFFICE_HOME_BRIDGE_PATH, createOfficeHomeBridgeRoutes({
    service: new OfficeHomeService({ homePath: home, repository: new OfficeHomeRepository(db) }),
    homePath: home, ownerIds: ["owner"],
    resolveOwner: (c) => (c.req.header("authorization") === "Bearer owner-token" ? "owner" : null),
    enabled: () => true, appAllowed: async (_home, app) => app === "docs" || app === "sheets",
  }));
});
afterEach(async () => { await db.destroy(); await rm(home, { recursive: true, force: true }); });

/** The real main-process handler and requester, posting into the real gateway route. */
function fixture(appIdentity = "docs") {
  const fetchFn = (async (url: string, init: RequestInit) => {
    seenBodies.push(JSON.parse(init.body as string));
    const path = new URL(url).pathname;
    return gateway.request(path, { method: "POST", headers: init.headers as Record<string, string>, body: init.body as string });
  }) as unknown as typeof fetch;
  const officeHomeRequest = createNativeAppOfficeHomeRequester({ getGatewayOrigin: () => "https://gateway.test", getToken: () => "owner-token", fetchFn });
  const bridge = new NativeAppBridge({
    authGeneration: () => 0, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(),
    gatewayOrigin: () => "https://gateway.test", officeHomeRequest,
  });
  bridge.register(7, appIdentity);
  const frame = {};
  const event = { senderFrame: frame, sender: { id: 7, mainFrame: frame, getURL: () => `https://gateway.test/apps/${appIdentity}/`, isDestroyed: () => false } };
  const handlers = new Map<string, Handler>();
  bridge.registerIpc({ handle: (channel, handler) => handlers.set(channel, handler as never) });
  const handler = handlers.get(APP_OFFICE_HOME_CHANNEL)!;
  return { event, handler, officeHome: createNativeAppOfficeHomeBridge((input) => handler(event, input)) };
}

describe("MatrixOS.officeHome on Electron Desktop", () => {
  // Fault: the channel is not registered, or the request never reaches the route.
  it("touches and lists through the real gateway route with the registered app identity", async () => {
    const { officeHome } = fixture();
    const touched = await officeHome.touch({ path: "docs/plan.docx", edited: false });
    expect(touched.ok).toBe(true);
    const listed = await officeHome.list({ view: "recent" });
    expect(listed.ok && listed.value.items.map((i) => i.path)).toEqual(["docs/plan.docx"]);
    expect(seenBodies.every((body) => body.app === "docs")).toBe(true);
  });

  // Fault: the view names another app and the main process forwards it.
  it("drops an app the view names and refuses non-office apps", async () => {
    const f = fixture();
    await expect(f.handler(f.event, { kind: "home.list", view: "recent", app: "sheets" })).resolves.toEqual(officeHomeErrorBody("invalid_request"));
    const notes = fixture("notes");
    await expect(notes.handler(notes.event, { kind: "home.list", view: "recent" })).resolves.toEqual(officeHomeErrorBody("forbidden"));
    expect(seenBodies).toHaveLength(0);
  });

  // Fault: a foreign frame uses the channel.
  it("refuses subframes", async () => {
    const f = fixture();
    await expect(f.handler({ ...f.event, senderFrame: {} }, { kind: "home.list", view: "recent" })).resolves.toEqual(officeHomeErrorBody("forbidden"));
  });

  // Fault: a route error arrives as a generic failure instead of its code.
  it("passes the route's error code through as a result", async () => {
    const { officeHome } = fixture();
    const missing = await officeHome.touch({ path: "docs/nope.docx", edited: false });
    expect(missing).toEqual({ ok: false, code: "not_found", message: expect.any(String) });
  });
});

describe("Electron office home request slots", () => {
  // Fault: one app's requests use up every slot, so Calendar's enabled() is refused.
  it("counts in-flight requests per app", async () => {
    const { registerNativeAppOfficeHomeIpc, MAX_PENDING_OFFICE_HOME_REQUESTS } = await import("../../desktop/src/main/embeds/native-app-office-home");
    let handler!: Handler;
    const releases: Array<() => void> = [];
    const requester = {
      officeHome: (_app: string, input: { kind: string }) => input.kind === "home.enabled"
        ? Promise.resolve({ ok: true, value: { enabled: true } })
        : new Promise((resolve) => { releases.push(() => resolve({ ok: true, value: { items: [] } })); }),
    };
    const identities = new Map<number, { appIdentity: string; controller: AbortController }>([
      [1, { appIdentity: "docs", controller: new AbortController() }],
      [2, { appIdentity: "calendar", controller: new AbortController() }],
    ]);
    registerNativeAppOfficeHomeIpc({ handle: (_channel, h) => { handler = h as never; } }, requester as never, (sender) => identities.get(sender.id)!);
    const eventFor = (id: number) => { const frame = {}; return { senderFrame: frame, sender: { id, mainFrame: frame, getURL: () => "https://gateway.test/", isDestroyed: () => false } }; };
    const docs = Array.from({ length: MAX_PENDING_OFFICE_HOME_REQUESTS }, () => handler(eventFor(1), { kind: "home.list", view: "recent" }));
    await expect(handler(eventFor(1), { kind: "home.list", view: "recent" })).resolves.toEqual(officeHomeErrorBody("unavailable"));
    await expect(handler(eventFor(2), { kind: "home.enabled" })).resolves.toEqual({ ok: true, value: { enabled: true } });
    for (const release of releases) release();
    await Promise.all(docs);
  });
});
