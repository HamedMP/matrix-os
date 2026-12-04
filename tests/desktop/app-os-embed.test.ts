import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmbedManagerOptions } from "@desktop/main/embeds/embed-manager";
import { EmbedService } from "@desktop/main/embeds/embed-service";
import { NativeAppBridge } from "@desktop/main/embeds/native-app-bridge";
import { createNativeAppOs } from "@desktop/main/embeds/native-app-os";
import * as viewAdapter from "@desktop/main/embeds/web-contents-view";
import { MobileAppSessionTokenStore } from "../../packages/gateway/src/app-runtime/mobile-session-token-store";
import { createFakeAppOsGateway } from "../helpers/fake-app-os-gateway";

vi.mock("electron", () => ({ net: { request: vi.fn() }, session: { fromPartition: vi.fn() } }));

const ORIGIN = "https://gateway.test";
const BOUNDS = { x: 0, y: 0, width: 800, height: 600 };
type ViewOptions = Parameters<EmbedManagerOptions["createView"]>[0];

/**
 * The real service, manager, bridge and App OS host, and the gateway's own
 * single-use launch tokens. Only the Electron view and the rest of the gateway are stand-ins.
 */
function desktop() {
  const gateway = createFakeAppOsGateway();
  const tokens = new MobileAppSessionTokenStore({ ttlMs: 60_000, maxEntries: 256 });
  const launch = { offline: false, hold: null as Promise<void> | null };
  const log: string[] = [];
  const states: string[] = [];
  const views: { id: number; installation: string | undefined; onState: ViewOptions["onState"]; replace(binding: ReturnType<typeof bindingOf>): void; beginRead(): (next: ReturnType<typeof bindingOf>) => boolean }[] = [];
  const bindingOf = (installation: string) => ({ version: 1, operations: [], installation });
  const auth = { getGatewayOrigin: () => ORIGIN, getToken: () => "synthetic" };
  const bridge = new NativeAppBridge({
    authGeneration: () => 0, gatewayOrigin: () => ORIGIN, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(),
    appOs: createNativeAppOs({ ...auth, fetchFn: ((url: string, init: RequestInit) => { log.push("describe"); return gateway.fetch(url, init); }) as typeof fetch, ask: async () => false }),
  });
  const register = vi.spyOn(bridge, "register");
  vi.spyOn(viewAdapter, "createWebContentsView").mockImplementation((options) => {
    const id = views.length + 1;
    options.appBridge!.register(id, options.appBridge!.appIdentity, options.appBridge!.routeSlug);
    const load = register.mock.lastCall![3]!;
    views.push({ id, installation: load.binding?.installation, onState: options.onState, replace: load.onReplaced, beginRead: () => load.beginRead!() });
    const step = (name: string) => () => { log.push(`${name} ${id}`); };
    return {
      setBounds: (bounds) => { log.push(`bounds ${id} ${bounds.width}`); }, setScale: (factor) => { log.push(`scale ${id} ${factor}`); },
      loadUrl: async (url) => { log.push(`${tokens.consume("term", new URL(url).searchParams.get("session") ?? "") ? "load" : "expired"} ${id}`); }, attach: step("attach"), detach: step("detach"), destroy: step("destroy"),
    };
  });
  const service = new EmbedService({ ...auth, getWindow: () => ({}) as never, emitState: (_id, state) => { states.push(state); }, appBridge: bridge, appPreloadPath: "/preload.cjs" });
  vi.spyOn(service as unknown as { gatewayRequest(): Promise<unknown> }, "gatewayRequest").mockImplementation(async () => {
    log.push("launch token");
    await launch.hold;
    if (launch.offline) throw new Error("offline");
    const { token, expiresAt } = tokens.mint("term");
    return { status: 200, setCookieHeaders: [], body: JSON.stringify({ launchUrl: `/apps/term/?session=${token}`, expiresAt }) };
  });
  return { gateway, launch, log, states, views, bindingOf, service, open: () => service.open({ kind: "app", slug: "term", bounds: BOUNDS }) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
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

  it("opens the app without one after 15 s", async () => {
    vi.useFakeTimers();
    app.gateway.onDescribe = () => new Promise(() => undefined);
    const opening = app.open();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(app.views).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await opening;
    expect(app.views.map(({ installation }) => installation)).toEqual([undefined]);
    expect(app.log).toContain("load 1");
  });

  it("reads it again before a reload, and keeps the old view until the one of another installation is ready", async () => {
    const { embedId } = await app.open();
    app.log.length = 0;
    expect(await app.service.reload(embedId)).toBe(true);
    expect(app.log).toEqual(["describe", "launch token", "load 1"]);
    app.gateway.replace();
    app.log.length = 0;
    expect(await app.service.reload(embedId)).toBe(true);
    expect(app.log).toEqual(["describe", "launch token", "bounds 2 800", "load 2"]);
    expect(app.views[1]!.installation).toBe("b".repeat(64));
    app.service.setBounds(embedId, { ...BOUNDS, width: 500 });
    app.service.setScale(embedId, 1.5);
    app.states.length = 0;
    app.log.length = 0;
    app.views[1]!.onState("loading");
    expect(app.log).toEqual([]);
    app.views[1]!.onState("ready");
    expect(app.log).toEqual(["bounds 2 500", "scale 2 1.5", "attach 2", "detach 1", "destroy 1"]);
    expect(app.states).toEqual(["ready"]);
    // Another reload finds the same installation.
    expect(await app.service.reload(embedId)).toBe(true);
    expect(app.log.slice(5)).toEqual(["describe", "launch token", "load 2"]);
  });

  it.each<[string, (embedId: string) => unknown]>([
    ["hid it", (embedId) => app.service.setActive(embedId, false)],
    ["switched away", (embedId) => app.service.deactivate(embedId)],
    ["suspended every view", () => app.service.suspendAll()],
    ["opened enough others", async () => { for (let count = 0; count < 3; count++) await app.open(); }],
  ])("loads without showing the view when the owner %s before the reload was ready", async (_name, leave) => {
    for (const replaced of [false, true]) {
      const { embedId } = await app.open();
      const views = app.views.length;
      if (replaced) app.gateway.replace("c".repeat(64));
      app.log.length = 0;
      let answer!: () => void;
      app.gateway.onDescribe = () => new Promise((resolve) => { app.gateway.onDescribe = null; answer = () => resolve(app.gateway.describe()); });
      const reloading = app.service.reload(embedId);
      await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
      await leave(embedId);
      const hidden = app.log.length;
      answer();
      expect(await reloading).toBe(true);
      if (replaced) app.views.at(-1)!.onState("ready");
      const after = app.log.slice(hidden);
      expect(after.some((step) => step.startsWith("load "))).toBe(true);
      expect(after.filter((step) => step.startsWith("attach"))).toEqual([]);
      app.log.length = 0;
      app.service.setActive(embedId, true);
      expect(app.log).toContain(`attach ${replaced ? app.views.length : views}`);
    }
  });

  it("uses only the answer of the latest read, so a view has the installation of the app it loads", async () => {
    const { embedId } = await app.open();
    const answers: (() => void)[] = [];
    app.gateway.onDescribe = () => {
      const { installation } = app.gateway;
      return new Promise((resolve) => { answers.push(() => resolve(Response.json({ ok: true, result: app.bindingOf(installation!) }))); });
    };
    app.gateway.replace("b".repeat(64));
    const first = app.service.reload(embedId);
    app.gateway.replace("c".repeat(64));
    const second = app.service.reload(embedId);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!();
    expect(await second).toBe(true);
    answers[0]!();
    expect(await first).toBe(true);
    expect(app.views.map(({ installation }) => installation?.[0])).toEqual(["a", "c"]);
    app.views[1]!.onState("ready");
    // The same for a page that reloaded itself: its check began before the owner's reload.
    const settle = app.views[1]!.beginRead();
    app.gateway.replace("d".repeat(64));
    const third = app.service.reload(embedId);
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2]!();
    await third;
    expect(settle(app.bindingOf("b".repeat(64)))).toBe(false);
    expect(app.views.map(({ installation }) => installation?.[0])).toEqual(["a", "c", "d"]);
  });

  it("drops a replacement whose installation is gone before its launch URL came", async () => {
    const { embedId } = await app.open();
    let mint!: () => void;
    app.launch.hold = new Promise((resolve) => { mint = resolve; });
    app.gateway.replace("b".repeat(64));
    const first = app.service.reload(embedId);
    await vi.waitFor(() => expect(app.log.filter((step) => step === "launch token")).toHaveLength(2));
    app.gateway.replace("a".repeat(64));
    const second = app.service.reload(embedId);
    await settle();
    mint();
    await Promise.all([first, second]);
    expect(app.views).toHaveLength(1);
    expect(app.log.at(-1)).toBe("load 1");
  });

  it("does not load another installation into the old view when its launch URL came late", async () => {
    const { embedId } = await app.open();
    let mint!: () => void;
    app.launch.hold = new Promise((resolve) => { mint = resolve; });
    const first = app.service.reload(embedId);
    await vi.waitFor(() => expect(app.log.filter((step) => step === "launch token")).toHaveLength(2));
    app.gateway.replace("b".repeat(64));
    const second = app.service.reload(embedId);
    await settle();
    mint();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(app.log.filter((step) => step.startsWith("load "))).toEqual(["load 1", "load 2"]);
  });

  it("reads the installation that the route slug names, whatever directory the app was listed in", async () => {
    const { embedId } = await app.service.open({ kind: "app", slug: "term", appIdentity: "owner/term", bounds: BOUNDS });
    await app.service.reload(embedId);
    expect(app.gateway.requests.map(({ body }) => (body as { app: string }).app)).toEqual(["term", "term"]);
  });

  it("opens an app again at once with a launch URL of its own", async () => {
    app.service.close((await app.open()).embedId);
    await app.open();
    expect(app.log.filter((step) => /^(load|expired)/.test(step))).toEqual(["load 1", "load 2"]);
  });

  it("gives two windows opened together a launch URL each", async () => {
    const fetchFn = app.gateway.fetch.bind(app.gateway);
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(app.gateway, "fetch").mockImplementation(async (...args: Parameters<typeof fetchFn>) => { await held; return fetchFn(...args); });
    const first = app.open();
    await settle();
    const second = app.open();
    await settle();
    release();
    await Promise.all([first, second]);
    expect(app.log.filter((step) => /^(load|expired)/.test(step))).toEqual(["load 1", "load 2"]);
  });

  it("replaces the view of a page that reloaded itself once, keeps a hidden one hidden and ignores the old view", async () => {
    const { embedId } = await app.open();
    app.service.setActive(embedId, false);
    app.log.length = 0;
    // A page may reload itself again before its replacement is there.
    for (let reload = 0; reload < 3; reload++) app.views[0]!.replace(app.bindingOf("b".repeat(64)));
    await settle();
    app.views[0]!.replace(app.bindingOf("b".repeat(64)));
    await settle();
    expect(app.log).toEqual(["launch token", "bounds 2 800", "load 2"]);
    app.views[1]!.onState("ready");
    expect(app.log.slice(3)).toEqual(["bounds 2 800", "destroy 1"]);
    app.states.length = 0;
    app.views[0]!.onState("failed");
    app.views[1]!.onState("ready");
    expect(app.states).toEqual(["ready"]);
    app.service.close(embedId);
    app.views[1]!.replace(app.bindingOf("c".repeat(64)));
    await settle();
    expect(app.views).toHaveLength(2);
  });

  it("shows the new view when it failed, and after 30 s without an answer", async () => {
    vi.useFakeTimers();
    const { embedId } = await app.open();
    app.views[0]!.replace(app.bindingOf("b".repeat(64)));
    await vi.advanceTimersByTimeAsync(0);
    app.states.length = 0;
    app.views[1]!.onState("failed");
    expect(app.log.slice(-4)).toEqual(["attach 2", "detach 1", "destroy 1", "detach 2"]);
    expect(app.states).toEqual(["failed"]);
    // Nothing is worth keeping of a view that failed itself.
    app.views[1]!.replace(app.bindingOf("c".repeat(64)));
    await vi.advanceTimersByTimeAsync(0);
    expect(app.log.slice(-3)).toEqual(["bounds 3 800", "destroy 2", "load 3"]);
    app.service.setActive(embedId, true);
    app.views[2]!.onState("ready");
    app.views[2]!.replace(app.bindingOf("d".repeat(64)));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(app.log).not.toContain("destroy 3");
    await vi.advanceTimersByTimeAsync(1);
    expect(app.log.slice(-3)).toEqual(["attach 4", "detach 3", "destroy 3"]);
  });

  it.each<[string, () => unknown]>([
    ["is ready", () => app.views[1]!.onState("ready")],
    ["failed", () => app.views[1]!.onState("failed")],
    ["took 30 s", () => vi.advanceTimersByTimeAsync(30_000)],
  ])("drops a new view that %s when the app was replaced once more, and goes on with the newer one", async (_name, end) => {
    vi.useFakeTimers();
    const { embedId } = await app.open();
    app.gateway.replace("b".repeat(64));
    await app.service.reload(embedId);
    let mint!: () => void;
    app.launch.hold = new Promise((resolve) => { mint = resolve; });
    app.gateway.replace("c".repeat(64));
    const newer = app.service.reload(embedId);
    await vi.waitFor(() => expect(app.log.filter((step) => step === "launch token")).toHaveLength(3));
    app.log.length = 0;
    app.states.length = 0;
    await end();
    expect(app.log).toEqual(["destroy 2"]);
    expect(app.states).toEqual([]);
    mint();
    expect(await newer).toBe(true);
    app.views[2]!.onState("ready");
    expect(app.views[2]!.installation).toBe("c".repeat(64));
    expect(app.log).toEqual(["destroy 2", "bounds 3 800", "load 3", "bounds 3 800", "attach 3", "detach 1", "destroy 1"]);
    expect(app.states).toEqual(["ready"]);
  });

  it("keeps the old view without a fresh launch URL, and leaves no view when the app closes first", async () => {
    const { embedId } = await app.open();
    app.gateway.replace();
    app.launch.offline = true;
    expect(await app.service.reload(embedId)).toBe(false);
    expect(app.views).toHaveLength(1);
    expect(app.log).not.toContain("destroy 1");
    app.launch.offline = false;
    expect(await app.service.reload(embedId)).toBe(true);
    app.service.close(embedId);
    expect(app.log.slice(-3).sort()).toEqual(["destroy 1", "destroy 2", "detach 1"]);
    const second = await app.open();
    app.views[2]!.replace(app.bindingOf("c".repeat(64)));
    app.service.close(second.embedId);
    await settle();
    expect(app.views).toHaveLength(3);
  });
});
