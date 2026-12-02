import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmbedManagerOptions } from "@desktop/main/embeds/embed-manager";
import { EmbedService } from "@desktop/main/embeds/embed-service";
import { NativeAppBridge } from "@desktop/main/embeds/native-app-bridge";
import { createNativeAppOs } from "@desktop/main/embeds/native-app-os";
import * as viewAdapter from "@desktop/main/embeds/web-contents-view";
import { createFakeAppOsGateway } from "../helpers/fake-app-os-gateway";

vi.mock("electron", () => ({ net: { request: vi.fn() }, session: { fromPartition: vi.fn() } }));

const ORIGIN = "https://gateway.test";
const BOUNDS = { x: 0, y: 0, width: 800, height: 600 };
type ViewOptions = Parameters<EmbedManagerOptions["createView"]>[0];

/** The real service, manager, bridge and App OS host. Only the Electron view and the gateway are stand-ins. */
function desktop() {
  const gateway = createFakeAppOsGateway();
  const log: string[] = [];
  const states: string[] = [];
  const views: { id: number; installation: string | undefined; onState: ViewOptions["onState"]; replace(binding: ReturnType<typeof bindingOf>): void }[] = [];
  const bindingOf = (installation: string) => ({ version: 1, operations: [], installation });
  const auth = { getGatewayOrigin: () => ORIGIN, getToken: () => "synthetic" };
  const bridge = new NativeAppBridge({
    authGeneration: () => 0, gatewayOrigin: () => ORIGIN, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(),
    appOs: createNativeAppOs({ ...auth, fetchFn: ((url: string, init: RequestInit) => { log.push("describe"); return gateway.fetch(url, init); }) as typeof fetch,
      resolveApp: async () => { throw new Error("not used"); }, ask: async () => false }),
  });
  const register = vi.spyOn(bridge, "register");
  vi.spyOn(viewAdapter, "createWebContentsView").mockImplementation((options) => {
    const id = views.length + 1;
    options.appBridge!.register(id, options.appBridge!.appIdentity, options.appBridge!.routeSlug);
    const load = register.mock.lastCall![3]!;
    views.push({ id, installation: load.binding?.installation, onState: options.onState, replace: load.onReplaced });
    const step = (name: string) => () => { log.push(`${name} ${id}`); };
    return {
      setBounds: (bounds) => { log.push(`bounds ${id} ${bounds.width}`); }, setScale: (factor) => { log.push(`scale ${id} ${factor}`); },
      loadUrl: async () => { log.push(`load ${id}`); }, attach: step("attach"), detach: step("detach"), destroy: step("destroy"),
    };
  });
  const service = new EmbedService({ ...auth, getWindow: () => ({}) as never, emitState: (_id, state) => { states.push(state); }, appBridge: bridge, appPreloadPath: "/preload.cjs" });
  vi.spyOn(service as unknown as { gatewayRequest(): Promise<unknown> }, "gatewayRequest").mockImplementation(async () => {
    log.push("launch token");
    return { status: 200, setCookieHeaders: [], body: JSON.stringify({ launchUrl: "/apps/term/", expiresAt: Date.now() + 600_000 }) };
  });
  return { gateway, log, states, views, bindingOf, service, open: () => service.open({ kind: "app", slug: "term", bounds: BOUNDS }) };
}

let app: ReturnType<typeof desktop>;
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  app = desktop();
});
afterEach(() => {
  app.service.closeAll();
  expect(app.gateway.violations).toEqual([]);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Opening an app notes which installation it loads, so its view can use that one only.
describe("an embedded app and its installation", () => {
  it("reads it beside the launch token, before the view exists", async () => {
    await app.open();
    expect(app.log).toEqual(["describe", "launch token", "attach 1", "bounds 1 800", "load 1"]);
    expect(app.views[0]!.installation).toBe("a".repeat(64));
    app.gateway.replace();
    await app.open();
    expect(app.views[1]!.installation).toBe("b".repeat(64));
  });

  it("opens the app without one after 5 s", async () => {
    vi.useFakeTimers();
    app.gateway.onDescribe = () => new Promise(() => undefined);
    const opening = app.open();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(app.views).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await opening;
    expect(app.views.map(({ installation }) => installation)).toEqual([undefined]);
    expect(app.log).toContain("load 1");
  });

  it("reads it again before a reload, and makes a new view only for another installation", async () => {
    const { embedId } = await app.open();
    app.log.length = 0;
    expect(await app.service.reload(embedId)).toBe(true);
    expect(app.log).toEqual(["describe", "load 1"]);
    app.gateway.replace();
    app.service.setBounds(embedId, { ...BOUNDS, width: 500 });
    app.service.setScale(embedId, 1.5);
    app.log.length = 0;
    expect(await app.service.reload(embedId)).toBe(true);
    expect(app.log).toEqual(["describe", "detach 1", "attach 2", "destroy 1", "bounds 2 500", "scale 2 1.5", "load 2"]);
    expect(app.views[1]!.installation).toBe("b".repeat(64));
  });

  it("replaces the view of a page that reloaded itself, keeps a hidden one hidden and ignores the old view", async () => {
    const { embedId } = await app.open();
    app.service.setActive(embedId, false);
    app.log.length = 0;
    app.views[0]!.replace(app.bindingOf("b".repeat(64)));
    expect(app.log).toEqual(["destroy 1", "bounds 2 800", "load 2"]);
    app.states.length = 0;
    app.views[0]!.onState("failed");
    app.views[1]!.onState("ready");
    expect(app.states).toEqual(["ready"]);
    app.service.close(embedId);
    app.views[1]!.replace(app.bindingOf("c".repeat(64)));
    expect(app.views).toHaveLength(2);
  });
});
