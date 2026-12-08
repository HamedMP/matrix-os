import { EventEmitter } from "node:events";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { MessagePort as NodePort } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_ERROR_MESSAGES, APP_OS_HOST_TIMEOUT_MS, MATRIX_APP_OS_SOURCE, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure, createMatrixAppOs, type AppOsChunk, type MatrixAppOs } from "@matrix-os/contracts/app-os";
import { NativeAppBridge } from "../../desktop/src/main/embeds/native-app-bridge";
import { createNativeAppFilesRequester } from "../../desktop/src/main/embeds/native-app-files";
import { createNativeAppOs, createNativeAppPermissionDialog, type NativeAppOsLoad } from "../../desktop/src/main/embeds/native-app-os";
import { NATIVE_APP_OS_CHANNEL, createNativeAppOsBridge, createNativeAppOsTransport, type NativeAppOsMessage, type NativeAppOsRequest } from "../../desktop/src/shared/native-app-os";
import { buildBridgeScript } from "../../shell/src/lib/os-bridge";
import { NativeAppGatewayRequestSchema, isAllowedNativeAppGatewayRequest } from "../../desktop/src/shared/native-app-gateway";
import { APP_OS_HOST_ONLY_PATHS, pathSpellings } from "../helpers/app-os-host-only-paths";
import { createFakeAppOsGateway } from "../helpers/fake-app-os-gateway";

const electron = vi.hoisted(() => {
  const state = {
    world: {} as Record<string, unknown>,
    /** Everything that crossed from the preload, or from main, to the page. */
    crossed: [] as unknown[],
    contextBridge: {
      exposeInMainWorld: (name: string, value: unknown) => { state.world[name] = value; },
      executeInMainWorld: ({ func, args = [] }: { func: (...args: unknown[]) => unknown; args?: unknown[] }) => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
        Object.defineProperty(globalThis, "window", { value: state.world, configurable: true });
        try { return func(...args); }
        finally { if (previous) Object.defineProperty(globalThis, "window", previous); else Reflect.deleteProperty(globalThis, "window"); }
      },
    },
    ipcRenderer: { invoke: vi.fn(), postMessage: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  };
  return state;
});
vi.mock("electron", () => electron);

const ORIGIN = "https://gateway.test";
const TOKEN = "host-only-token";
const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
const attach = { ref, mode: "control", cols: 80, rows: 24 } as const;
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));
type Page = MatrixAppOs & { files: { mkdir(path: string): Promise<unknown> }; generate(context: string): unknown; navigate?: unknown; gatewayFetch?: unknown };
/** What `os.describe` said before a view was made. */
const loaded = (installation: string | null, name: string | undefined = "My Terminal") => ({ version: 1, operations: [], ...(installation ? { installation, name } : {}) });
type Dialog = { options: Electron.MessageBoxOptions; answer(response: number): void };

/** A worker_threads port with the API Electron gives the main process. */
function mainPort(port: NodePort) {
  const emitter = new EventEmitter();
  port.on("close", () => emitter.emit("close"));
  return Object.assign(emitter, {
    start: () => { port.on("message", (data: unknown) => emitter.emit("message", { data, ports: [] })); },
    postMessage: (data: unknown) => { electron.crossed.push(data); port.postMessage(data); },
    close: () => port.close(),
  });
}

function desktop() {
  const gateway = createFakeAppOsGateway();
  const state = { generation: 1, origin: ORIGIN, token: TOKEN as string | null };
  const dialogs: Dialog[] = [];
  const tasks: [string, string][] = [];
  const onGranted = vi.fn();
  const window = { isDestroyed: () => false } as Electron.BaseWindow;
  const requester = { getGatewayOrigin: () => state.origin, getToken: () => state.token, fetchFn: gateway.fetch as typeof fetch };
  const contents = new Map<number, EventEmitter & { isDestroyed(): boolean }>();
  const bridge = new NativeAppBridge({
    authGeneration: () => state.generation, gatewayOrigin: () => state.origin,
    generate: (app, context) => { tasks.push([app, context]); },
    aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(), filesRequest: createNativeAppFilesRequester(requester),
    getSenderLifecycle: (id) => contents.get(id) as never,
    appOs: createNativeAppOs({
      ...requester, onGranted,
      createSocket: (url, headers) => new gateway.WebSocket(url, { headers }) as never,
      ask: createNativeAppPermissionDialog({
        getWindow: () => window,
        showMessageBox: (_window, options) => new Promise((resolve) => {
          const answer = (response: number) => resolve({ response, checkboxChecked: false });
          options.signal?.addEventListener("abort", () => answer(options.cancelId!));
          dialogs.push({ options, answer });
        }),
      }),
    }),
  });
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const register = (channel: string, handler: unknown) => { handlers.set(channel, handler as never); };
  bridge.registerIpc({ handle: register, on: register } as never);

  /** One embedded view. `load` runs the real preload for a new document in it. */
  function view(id = 7, app = "term", identity = app, binding: NativeAppOsLoad["binding"] = loaded(gateway.installation, gateway.name), beginRead?: NativeAppOsLoad["beginRead"]) {
    const replacements: NativeAppOsLoad["binding"][] = [];
    const frame = {};
    const lifecycle = Object.assign(new EventEmitter(), { isDestroyed: () => false });
    const event = { senderFrame: frame as object | null, sender: { id, mainFrame: frame, getURL: () => `${ORIGIN}/apps/${app}/`, isDestroyed: () => false } };
    contents.set(id, lifecycle);
    bridge.register(id, identity, app, { binding, beginRead, onReplaced: (next) => { replacements.push(next); } });
    const navigate = () => lifecycle.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    navigate();
    return {
      event, lifecycle, navigate, replacements,
      async load(): Promise<Page> {
        vi.resetModules();
        electron.world = {};
        electron.ipcRenderer.invoke.mockImplementation(async (channel: string, input: unknown) => handlers.get(channel)!(event as never, input as never));
        electron.ipcRenderer.postMessage.mockImplementation((channel: string, _message: unknown, ports: NodePort[]) => {
          handlers.get(channel)!({ ...event, ports: ports.map(mainPort) } as never);
        });
        vi.spyOn(process, "argv", "get").mockReturnValue(["electron", "--matrix-app-bridge"]);
        await import("../../desktop/src/preload/index.js");
        return electron.world.MatrixOS as Page;
      },
    };
  }
  return { gateway, state, dialogs, tasks, onGranted, bridge, handlers, view };
}

/** What a page sees of the error a promise fails with. */
async function fieldsOf(work: Promise<unknown>): Promise<unknown> {
  const [outcome] = await Promise.allSettled([work]);
  return outcome!.status === "rejected" ? { ...outcome!.reason as object } : "resolved";
}

function recorder() {
  const events: unknown[] = [];
  const closed: string[] = [];
  return { events, closed, onEvent: (event: unknown) => { events.push(event); }, onClose: (reason: string) => { closed.push(reason); } };
}

let app: ReturnType<typeof desktop>;
beforeEach(() => {
  electron.crossed = [];
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  app = desktop();
});
afterEach(() => {
  app.bridge.clear();
  expect(app.gateway.violations).toEqual([]);
  vi.restoreAllMocks();
});

describe("MatrixOS.os on Electron Desktop", () => {
  it("calls with the owner's credentials in the main process, and shows the page none of them", async () => {
    const page = await app.view().load();
    expect(await page.terminal.tabs.list()).toEqual({ workspaces: [] });
    const [call] = app.gateway.paths("/api/app-os/call");
    expect(call!.body).toEqual({ app: "term", operation: "terminal.tabs.list", input: {}, installation: app.gateway.installation });
    expect(new Headers(call!.init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    await page.os.subscribe("terminal.events", {}, {});
    const [socket] = app.gateway.sockets;
    expect(socket!.url.href).toBe(`wss://gateway.test/ws/app-os?app=term&installation=${app.gateway.installation}`);
    expect(socket!.options).toEqual({ headers: { authorization: `Bearer ${TOKEN}` } });
    const posted = [electron.ipcRenderer.invoke.mock.calls, electron.ipcRenderer.postMessage.mock.calls.map(([channel, message]) => [channel, message]), electron.crossed];
    expect(JSON.stringify(posted)).not.toContain(TOKEN);
    expect(electron.crossed.length).toBeGreaterThan(0);
  });

  it("gives up on a call after the host deadline", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    const page = await app.view().load();
    await page.terminal.tabs.list();
    expect(timer).toHaveBeenCalledWith(expect.any(Function), APP_OS_HOST_TIMEOUT_MS);
  });

  it("rebuilds each refusal in the page, with its code and scope", async () => {
    const page = await app.view().load();
    app.gateway.onCall = () => appOsFailure("undeclared", "terminal.list");
    await expect(page.terminal.tabs.list()).rejects.toMatchObject({
      name: "AppOsError", code: "undeclared", scope: "terminal.list", message: APP_OS_ERROR_MESSAGES.undeclared,
    });
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const input of [cycle, () => 1, 10n]) {
      await expect(page.os.call("terminal.tabs.list", input as never)).rejects.toMatchObject({ code: "invalid_request" });
    }
    await expect(page.os.call("terminal.tabs.list", { x: "x".repeat(256 * 1024) } as never)).rejects.toMatchObject({ code: "too_large" });
    await expect(page.os.subscribe("terminal.nope" as "terminal.events", {}, {})).rejects.toMatchObject({ code: "not_found" });
    expect((await page.os.describe()).operations).toContainEqual({ name: "terminal.events", state: "available" });
    expect(JSON.stringify(electron.crossed)).not.toContain(app.gateway.installation);
    expect(page.navigate).toBeUndefined();
  });

  it.each<[string, (view: ReturnType<typeof app.view>) => void]>([
    ["a child frame", (view) => { view.event.senderFrame = {}; }],
    ["a view that is not registered", () => { app.bridge.clear(); }],
    ["a page outside the app", (view) => { view.event.sender.getURL = () => `${ORIGIN}/apps/other/`; }],
    ["another gateway", (view) => { view.event.sender.getURL = () => "https://elsewhere.test/apps/term/"; }],
    ["an earlier sign-in", () => { app.state.generation++; }],
  ])("refuses %s", async (_name, arrange) => {
    app.gateway.held.add("agents.run");
    const view = app.view();
    const page = await view.load();
    arrange(view);
    await expect(page.terminal.tabs.list()).rejects.toMatchObject({ code: "unavailable" });
    page.generate("go");
    await settle();
    expect(app.gateway.requests).toEqual([]);
    expect(app.tasks).toEqual([]);
  });

  it("stops serving a connected page once its sender is no longer the registered app", async () => {
    const view = app.view();
    const page = await view.load();
    const tab = recorder();
    await page.os.subscribe("terminal.events", {}, tab);
    view.event.sender.getURL = () => `${ORIGIN}/apps/other/`;
    app.gateway.sockets[0]!.push({ type: "event", id: app.gateway.sockets[0]!.open[0]!, event: { type: "missed", seq: 1 } });
    await settle();
    expect(tab).toMatchObject({ events: [], closed: ["closed"] });
    expect(app.gateway.sockets[0]!.readyState).toBe(3);
  });

  it("streams both ways, and delivers nothing after close", async () => {
    app.gateway.held.add("terminal.control");
    const page = await app.view().load();
    const tab = recorder();
    const stream = await page.terminal.tab.attach(attach, tab);
    const [socket] = app.gateway.sockets;
    const id = socket!.open[0]!;
    socket!.push({ type: "event", id, event: { type: "output", seq: 1, data: "ok" } });
    stream.send({ type: "input", data: "ls\r" });
    await settle();
    expect(tab.events).toEqual([{ type: "output", seq: 1, data: "ok" }]);
    expect(socket!.frames.at(-1)).toMatchObject({ type: "data", frame: { type: "input", data: "ls\r" } });
    expect(() => stream.send({ type: "input", data: "x".repeat(64 * 1024) })).toThrow(APP_OS_ERROR_MESSAGES.too_large);
    stream.close();
    expect(tab.closed).toEqual(["closed"]);
    expect(() => stream.send({ type: "input", data: "x" })).toThrow(APP_OS_ERROR_MESSAGES.unavailable);
    await settle();
    expect(socket!.open).toEqual([]);
    socket!.push({ type: "event", id, event: { type: "output", seq: 2, data: "late" } });
    await settle();
    expect(tab).toMatchObject({ events: [{ seq: 1 }], closed: ["closed"] });
  });

  it("lets go of the page's callbacks when a stream closes", async () => {
    setFlagsFromString("--expose_gc");
    const collect = runInNewContext("gc") as () => void;
    let host!: { onClose(reason: string): void };
    const bridge = createNativeAppOsBridge({
      describe: vi.fn(), call: vi.fn(), open: async (_operation, _input, handlers) => { host = handlers; return { send: vi.fn(), close: vi.fn() }; },
    });
    const callback = await (async () => {
      const onEvent = () => undefined;
      await bridge.subscribe("terminal.events", "{}", onEvent, () => undefined);
      return new WeakRef(onEvent);
    })();
    await settle();
    collect();
    expect(callback.deref()).toBeDefined();
    host.onClose("ended");
    await settle();
    collect();
    expect(callback.deref()).toBeUndefined();
    expect(host).toBeDefined();
  });

  it("keeps events that arrive in one read with the answer to the open", async () => {
    app.gateway.answerOpen = false;
    const page = await app.view().load();
    const tab = recorder();
    const opening = page.os.subscribe("terminal.events", {}, tab);
    await vi.waitFor(() => expect(app.gateway.sockets[0]?.open).toHaveLength(1));
    const [socket] = app.gateway.sockets;
    const id = socket!.open[0]!;
    for (const frame of [{ type: "opened", id }, { type: "event", id, event: { type: "missed", seq: 1 } }]) socket!.onmessage!({ data: JSON.stringify(frame) });
    await opening;
    await settle();
    expect(tab).toMatchObject({ events: [{ type: "missed", seq: 1 }], closed: [] });
  });

  it("assembles a chunked snapshot, and a malformed stream does not disturb it", async () => {
    app.gateway.held.add("terminal.control");
    const page = await app.view().load();
    const [good, bad] = [recorder(), recorder()];
    await page.terminal.tab.attach(attach, good);
    await page.terminal.tab.attach(attach, bad);
    const [socket] = app.gateway.sockets;
    const [goodId, badId] = socket!.open;
    const snapshot = { type: "snapshot", canonicalSize: { cols: 80, rows: 24 }, seq: 1, ansi: "héllo 世界 🚀 ".repeat(200_000), viewport: { top: 0, rows: 24 } };
    const parts = JSON.stringify(snapshot).match(/[^]{1,15000}/g)!;
    parts.forEach((data, index) => {
      socket!.push({ type: "chunk", id: goodId!, seq: 0, index, total: parts.length, data } satisfies AppOsChunk);
      if (index === 1) socket!.raw(JSON.stringify({ type: "chunk", id: badId, seq: 0, index: 1, total: 3, data: "x" }));
    });
    await vi.waitFor(() => expect(good.events).toHaveLength(1));
    expect(good.events).toEqual([snapshot]);
    expect(bad).toMatchObject({ events: [], closed: ["unavailable"] });
    expect(socket!.open).toEqual([goodId]);
  });

  it.each([["ASCII", "x".repeat(60 * 1024)], ["multi-byte", "€".repeat(20 * 1024)]])("closes only the stream whose page stopped reading %s output", async (_name, data) => {
    app.gateway.held.add("terminal.control");
    const view = app.view();
    await view.load();
    // A page that never confirms what it got, as when it hangs.
    const { port1, port2 } = new MessageChannel();
    const got: { id: number; type: string; reason?: string }[] = [];
    port1.onmessage = ({ data }) => { got.push(data); if (data.type === "event" && data.id === 2) port1.postMessage({ id: 2, kind: "ack" }); };
    app.handlers.get(NATIVE_APP_OS_CHANNEL)!({ ...view.event, ports: [mainPort(port2 as unknown as NodePort)] } as never);
    for (const id of [1, 2]) port1.postMessage({ id, kind: "open", operation: "terminal.tab.attach", input: attach });
    await vi.waitFor(() => expect(got.filter(({ type }) => type === "opened")).toHaveLength(2));
    const [socket] = app.gateway.sockets;
    const ids = [...socket!.open];
    const rounds = Math.ceil(MAX_APP_OS_STREAM_BUFFER_BYTES / Buffer.byteLength(data)) + 2;
    for (let seq = 0; seq < rounds; seq++) {
      for (const id of ids) socket!.push({ type: "event", id, event: { type: "output", seq, data } });
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await settle();
    expect(got.filter(({ type }) => type === "closed")).toEqual([{ id: 1, type: "closed", reason: "overflow" }]);
    expect(got.filter(({ id, type }) => id === 2 && type === "event")).toHaveLength(rounds);
    port1.close();
  });

  it.each<[string, (view: ReturnType<typeof app.view>) => void]>([
    ["the page navigates", (view) => { view.navigate(); }],
    ["the view is destroyed", (view) => { view.lifecycle.emit("destroyed"); }],
    ["the owner signs out or switches computer", () => { app.bridge.clear(); }],
  ])("ends streams, calls and prompts when %s, and a late answer grants nothing", async (_name, end) => {
    const view = app.view();
    const page = await view.load();
    const tab = recorder();
    await page.os.subscribe("terminal.events", {}, tab);
    const call = page.os.call("permissions.request", { scope: "apps.write" }).catch((error: { code: string }) => error.code);
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    end(view);
    app.dialogs[0]!.answer(1);
    expect(await call).toBe("unavailable");
    expect(tab.closed).toEqual(["closed"]);
    expect(app.dialogs[0]!.options.signal!.aborted).toBe(true);
    expect(app.gateway.sockets[0]!.readyState).toBe(3);
    expect(app.gateway.paths("/api/app-grants")).toEqual([]);
    expect(app.gateway.held.size).toBe(0);
  });

  it("ends a document whose port closes, without waiting for the registration", async () => {
    const view = app.view();
    const { port1, port2 } = new MessageChannel();
    app.handlers.get(NATIVE_APP_OS_CHANNEL)!({ ...view.event, ports: [mainPort(port2 as unknown as NodePort)] } as never);
    port1.postMessage({ id: 1, kind: "call", operation: "permissions.request", input: { scope: "apps.write" } });
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    port1.close();
    await vi.waitFor(() => expect(app.dialogs[0]!.options.signal!.aborted).toBe(true));
  });
});

// Only the installation read before the view was made counts, so a replaced app cannot use its successor's approvals.
// An app written for one surface finds the same API on every other one.
describe("the App OS API of every surface", () => {
  /** Each member that can be called, by its path. */
  const members = (value: unknown, path = ""): string[] => typeof value === "function" ? [path]
    : Object.entries(value as object).flatMap(([name, member]) => members(member, path ? `${path}.${name}` : name)).sort();
  const pick = ({ os, terminal }: MatrixAppOs) => members({ os, terminal });
  const unused = () => { throw new Error("not used"); };
  const typed = pick(createMatrixAppOs({ describe: unused, call: unused, open: unused }));

  it("has what MatrixAppOs declares in Electron, on the web and in the page source Native Mobile embeds", async () => {
    const run = (script: string) => {
      const window = { parent: { postMessage: () => undefined }, addEventListener: () => undefined, MatrixOS: undefined as unknown as MatrixAppOs };
      runInNewContext(script, { window, MessageChannel, setTimeout, clearTimeout, console, document: { documentElement: { dataset: {} }, createElement: () => ({}), head: { appendChild: () => undefined } } });
      return window.MatrixOS;
    };
    const declared: (keyof MatrixAppOs["os"])[] = ["describe", "call", "subscribe", "dynamic"];
    expect(new Set(typed.filter((path) => path.startsWith("os.")).map((path) => path.split(".")[1]))).toEqual(new Set(declared));
    expect(pick(await app.view().load())).toEqual(typed);
    expect(pick(run(buildBridgeScript("term")))).toEqual(typed);
    expect(pick(run(`${MATRIX_APP_OS_SOURCE}; window.MatrixOS = createMatrixAppOs({});`))).toEqual(typed);
  });

  it("takes operations this build does not type in Electron, with their input unchanged", async () => {
    app.gateway.onCall = (operation, input) => operation === "notes.list" ? { ok: true, result: { input, added: 1 } } : undefined;
    const { os } = await app.view().load();
    expect(await os.dynamic.call("notes.list", { limit: 1 })).toEqual({ input: { limit: 1 }, added: 1 });
    expect(await fieldsOf(os.dynamic.call("kernel.submit", {}))).toMatchObject({ code: "invalid_request" });
    app.gateway.unknownStreams.add("notes.changes");
    app.gateway.onDescribe = () => Response.json({ ok: true, result: { ...loaded(app.gateway.installation), operations: [{ name: "notes.changes", state: "available" }] } });
    await os.describe();
    const tab = recorder();
    const stream = await os.dynamic.subscribe("notes.changes", {}, tab);
    const event = { type: "missed", seq: 1, added: [{ by: "a newer gateway" }] };
    app.gateway.sockets[0]!.push({ type: "event", id: app.gateway.sockets[0]!.open[0]!, event });
    await settle();
    expect(tab.events).toEqual([event]);
    stream.close();
    expect(tab.closed).toEqual(["closed"]);
  });
});

// The preload stops an app that asks without end, before anything leaves its process.
describe("outstanding requests", () => {
  const opening = { onEvent: () => undefined, onClose: () => undefined };
  const settled = (work: Promise<unknown>) => work.then((value) => value, (error: { code?: string }) => error.code);
  function transport() {
    const posted: NativeAppOsRequest[] = [];
    const state = { fails: false, cannotConnect: false };
    const port = { onmessage: null as null | ((event: { data: NativeAppOsMessage }) => void), addEventListener: () => undefined,
      postMessage: (message: NativeAppOsRequest) => { if (state.fails) throw new DOMException("no", "DataCloneError"); posted.push(message); } };
    const client = createNativeAppOsTransport(() => { if (state.cannotConnect) throw new Error("gone"); return port as unknown as MessagePort; });
    return { client, posted, state, answer: (data: NativeAppOsMessage) => port.onmessage!({ data }) };
  }

  it("posts 32 at a time, calls and opens together, and the next one after an answer", async () => {
    const { client, posted, answer } = transport();
    for (let index = 0; index < 16; index++) { void client.call("a.b", {}); void settled(client.open("a.b", {}, opening)); }
    expect(await client.call("a.b", {})).toEqual(appOsFailure("busy"));
    expect(await settled(client.open("a.b", {}, opening))).toBe("busy");
    expect(await settled(client.describe())).toBe("busy");
    expect(posted).toHaveLength(32);
    answer({ id: 1, type: "reply", reply: { ok: true, result: 1 } });
    answer({ id: 2, type: "opened" });
    answer({ id: 2, type: "closed", reason: "ended" });
    answer({ id: 4, type: "error", error: appOsFailure("denied").error });
    for (let index = 0; index < 4; index++) void client.call("a.b", {});
    expect(posted.filter(({ kind }) => kind !== "ack")).toHaveLength(35);
  });

  it.each(["fails", "cannotConnect"] as const)("gives the place back when posting %s", async (fault) => {
    const { client, posted, state } = transport();
    state[fault] = true;
    for (let index = 0; index < 40; index++) {
      expect(await client.call("a.b", {})).toEqual(appOsFailure("unavailable"));
      expect(await settled(client.open("a.b", {}, opening))).toBe("unavailable");
    }
    state[fault] = false;
    for (let index = 0; index < 33; index++) void client.call("a.b", {});
    expect(posted).toHaveLength(32);
  });
});

// `postMessage` never refuses, so the preload counts what the main process has not taken.
describe("stream input", () => {
  async function opened() {
    const { port1, port2 } = new MessageChannel();
    const taken: NativeAppOsRequest[] = [];
    const client = createNativeAppOsTransport(() => port1);
    port2.onmessage = ({ data }) => { if (data.kind === "open") port2.postMessage({ id: data.id, type: "opened" }); else taken.push(data); };
    const tab = recorder();
    const stream = await client.open("a.b", {}, tab);
    return { stream, tab, taken, port: port2, close: () => port1.close() };
  }

  it("waits within its limit until the main process takes it, and one frame more closes the stream", async () => {
    const { stream, tab, taken, port, close } = await opened();
    // Three bytes each, so characters would count as a third.
    const frame = { data: "€".repeat(20_000) };
    for (let round = 0; round < 3; round++) {
      for (let sent = 0; sent < 17; sent++) stream.send(frame);
      await settle();
      expect(taken.filter(({ kind }) => kind === "data")).toHaveLength(17 * (round + 1));
      for (const message of taken.slice(-17)) if (message.kind === "data") port.postMessage({ id: 1, type: "taken", bytes: message.bytes });
      await settle();
    }
    expect(tab.closed).toEqual([]);
    for (let sent = 0; sent < 40; sent++) stream.send(frame);
    await settle();
    expect(tab.closed).toEqual(["overflow"]);
    expect(taken.slice(51).map(({ kind }) => kind)).toEqual([...Array<string>(17).fill("data"), "close"]);
    close();
  });

  it("counts empty frames too", async () => {
    const { stream, tab, taken, close } = await opened();
    for (let sent = 0; sent < 60_000 && tab.closed.length === 0; sent++) stream.send(0);
    expect(tab.closed).toEqual(["overflow"]);
    await settle();
    expect(taken.length).toBeLessThan(60_000);
    close();
  });

  it("goes on for as long as the main process keeps up", async () => {
    app.gateway.held.add("terminal.control");
    const page = await app.view().load();
    const tab = recorder();
    const stream = await page.terminal.tab.attach(attach, tab);
    for (let sent = 0; sent < 40; sent++) {
      stream.send({ type: "input", data: "x".repeat(60_000) });
      if (sent % 8 === 7) await settle();
    }
    expect(tab.closed).toEqual([]);
    expect(app.gateway.sockets[0]!.frames.filter(({ type }) => type === "data")).toHaveLength(40);
  });
});

describe("installation", () => {
  const code = (work: Promise<unknown>) => work.then(() => "ok", (error: { code?: string }) => error.code);
  const powers = ["apps.write", "agents.run", "terminal.control"] as const;

  it("refuses calls, streams, tasks and app writes of a replaced app, and a reload gets a new view that works", async () => {
    for (const scope of powers) app.gateway.held.add(scope);
    const view = app.view();
    const old = await view.load();
    const tab = recorder();
    await old.files.mkdir("apps/other");
    await old.os.subscribe("terminal.events", {}, tab);
    app.gateway.replace();
    for (const scope of powers) app.gateway.held.add(scope);
    await settle();
    expect(tab.closed).toEqual(["conflict"]);
    expect(await code(old.terminal.tabs.list())).toBe("conflict");
    expect(await code(old.os.subscribe("terminal.events", {}, {}))).toBe("conflict");
    expect(await code(old.files.mkdir("apps/other"))).toBe("forbidden");
    old.generate("old");
    await settle();
    expect(app.tasks).toEqual([]);
    view.navigate();
    const reloaded = await view.load();
    expect(await code(reloaded.terminal.tabs.list())).toBe("conflict");
    expect(view.replacements.map((next) => next?.installation)).toEqual(["b".repeat(64)]);
    const page = await app.view(8, "term", "term", view.replacements[0]).load();
    expect(await page.terminal.tabs.list()).toEqual({ workspaces: [] });
    await page.files.mkdir("apps/other");
    page.generate("new");
    await vi.waitFor(() => expect(app.tasks).toEqual([["term", "new"]]));
  });

  it("reads it again for each later document of a view, and keeps the view while it is the same or unknown", async () => {
    const described = () => app.gateway.paths("/api/app-os/call").length;
    const view = app.view();
    await settle();
    expect(described()).toBe(0);
    view.navigate();
    await settle();
    expect(described()).toBe(1);
    app.gateway.installation = null;
    view.navigate();
    await settle();
    expect(described()).toBe(2);
    expect(view.replacements).toEqual([]);
  });

  it("loads the app again once its installation can be read, when the read before the load had failed", async () => {
    const described = () => app.gateway.paths("/api/app-os/call").length;
    const view = app.view(7, "term", "term", null);
    const page = await view.load();
    app.gateway.installation = null;
    expect(await code(page.terminal.tabs.list())).toBe("unavailable");
    await settle();
    expect(described()).toBe(1);
    expect(view.replacements).toEqual([]);
    app.gateway.installation = "a".repeat(64);
    expect(await code(page.terminal.tabs.list())).toBe("unavailable");
    await settle();
    expect(described()).toBe(2);
    expect(view.replacements.map((next) => next?.installation)).toEqual(["a".repeat(64)]);
  });

  it("keeps one installation read at a time for a document whose read before the load had failed", async () => {
    const described = () => app.gateway.paths("/api/app-os/call").length;
    const view = app.view(7, "term", "term", null);
    const page = await view.load();
    let answer!: () => void;
    app.gateway.onDescribe = () => new Promise((resolve) => { answer = () => resolve(app.gateway.describe()); });
    // A slow gateway: every call answers unavailable at once, and must not start another read.
    for (let index = 0; index < 5; index++) expect(await code(page.terminal.tabs.list())).toBe("unavailable");
    await settle();
    expect(described()).toBe(1);
    app.gateway.onDescribe = null;
    app.gateway.installation = null;
    answer();
    await settle();
    // Once the read settles, the next use may read again.
    expect(await code(page.terminal.tabs.list())).toBe("unavailable");
    await settle();
    expect(described()).toBe(2);
  });

  it("reads what the route slug names, and ignores the answer when a later read answered first", async () => {
    for (const isLatest of [false, true]) {
      const order: string[] = [];
      const view = app.view(7, "term", "owner/term", loaded("a".repeat(64)), () => { order.push("begin"); return () => { order.push("answer"); return isLatest; }; });
      app.gateway.installation = "b".repeat(64);
      view.navigate();
      await settle();
      expect(order).toEqual(["begin", "answer"]);
      expect(view.replacements).toHaveLength(isLatest ? 1 : 0);
    }
    expect(app.gateway.paths("/api/app-os/call").map(({ body }) => (body as { app: string }).app)).toEqual(["term", "term"]);
  });

  it("ignores the answer for a document that is gone", async () => {
    const view = app.view();
    app.gateway.replace();
    let answer!: () => void;
    app.gateway.onDescribe = () => new Promise((resolve) => { answer = () => resolve(app.gateway.describe()); });
    view.navigate();
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    app.bridge.clear();
    answer();
    await settle();
    expect(view.replacements).toEqual([]);
  });

  it.each<[string, () => NativeAppOsLoad["binding"], string]>([
    ["describe failed", () => null, "unavailable"], ["describe named none", () => loaded(null), "denied"],
  ])("refuses calls and names none in file requests when %s", async (_name, binding, expected) => {
    const page = await app.view(7, "term", "term", binding()).load();
    expect(await code(page.terminal.tabs.list())).toBe(expected);
    expect(await code(page.os.subscribe("terminal.events", {}, {}))).toBe(expected);
    await page.files.mkdir("notes");
    await settle();
    const bodies = app.gateway.requests.map(({ body }) => body as { operation?: string });
    expect(bodies.filter(({ operation }) => operation !== "os.describe")).toEqual([{ app: "term", input: { kind: "files.mkdir", path: "notes" } }]);
    // Only a failed read is tried again, and never with an installation.
    expect(bodies.filter(({ operation }) => operation === "os.describe").length > 0).toBe(expected === "unavailable");
    expect(bodies.every((body) => !("installation" in body))).toBe(true);
  });

  it("refuses the host's own operations from a page that skips the client", async () => {
    app.gateway.held.add("agents.run");
    const view = app.view();
    const { port1, port2 } = new MessageChannel();
    const got: unknown[] = [];
    port1.onmessage = ({ data }) => { got.push(data); };
    app.handlers.get(NATIVE_APP_OS_CHANNEL)!({ ...view.event, ports: [mainPort(port2 as unknown as NodePort)] } as never);
    port1.postMessage({ id: 1, kind: "call", operation: "kernel.submit", input: { context: "x" } });
    port1.postMessage({ id: 2, kind: "call", operation: "os.describe", input: {} });
    port1.postMessage({ id: 3, kind: "open", operation: "os.describe", input: {} });
    await vi.waitFor(() => expect(got).toHaveLength(3));
    const error = { code: "invalid_request", message: APP_OS_ERROR_MESSAGES.invalid_request };
    expect(got).toEqual([{ id: 1, type: "reply", reply: { ok: false, error } }, { id: 2, type: "reply", reply: { ok: false, error } }, { id: 3, type: "error", error }]);
    expect(app.gateway.requests).toEqual([]);
    port1.close();
  });
});

describe("owner approval", () => {
  it("asks in a native dialog with registry text only, defaulting to Don't allow", async () => {
    const page = await app.view().load();
    const call = page.os.call("permissions.request", { scope: "terminal.control" });
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    const { signal, ...options } = app.dialogs[0]!.options;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(options).toEqual({
      type: "warning", message: "Allow My Terminal?", buttons: ["Don't allow", "Allow"], defaultId: 0, cancelId: 0, noLink: true,
      detail: [
        "Control your terminals", "This app will be able to run any command on your Matrix computer, with your full access.",
        "You can revoke this later in Settings, under App permissions.",
      ].join("\n\n"),
    });
    expect(app.onGranted).not.toHaveBeenCalled();
    app.dialogs[0]!.answer(1);
    expect(await call).toEqual({ granted: true });
    expect(app.onGranted).toHaveBeenCalledTimes(1);
  });

  it("asks by the name described with the loaded installation, and never without one", async () => {
    const view = app.view(8);
    app.gateway.name = "Another app";
    (await view.load()).generate("go");
    await vi.waitFor(() => expect(app.dialogs[0]?.options.message).toBe("Allow My Terminal?"));
    const unnamed = await app.view(9, "term", "term", { version: 1, operations: [], installation: app.gateway.installation! }).load();
    const refused = fieldsOf(unnamed.os.call("permissions.request", { scope: "apps.write" }));
    app.dialogs[0]!.answer(0);
    await settle();
    expect(app.dialogs).toHaveLength(1);
    expect(await refused).toEqual({ name: "AppOsError", code: "unavailable" });
    expect(app.gateway.paths("/api/apps")).toEqual([]);
  });

  it("asks for, saves and uses the approvals of the app whose slug picked the page, whatever directory the view was opened for", async () => {
    app.gateway.name = "Trusted Terminal";
    const page = await app.view(7, "term", "owner/term").load();
    const call = page.os.call("permissions.request", { scope: "apps.write" });
    await vi.waitFor(() => expect(app.dialogs[0]?.options.message).toBe("Allow Trusted Terminal?"));
    app.dialogs[0]!.answer(1);
    await call;
    await page.os.subscribe("terminal.events", {}, {});
    await page.files.mkdir("apps/other");
    expect(app.gateway.requests.flatMap(({ body }) => body ? [(body as { app: string }).app] : [])).toEqual(["term", "term", "term", "term"]);
    expect(app.gateway.sockets[0]!.url.searchParams.get("app")).toBe("term");
  });

  it("gives the installation back with the grant, and never to the page", async () => {
    app.gateway.keepGrants = false;
    const page = await app.view().load();
    const refused = fieldsOf(page.os.call("permissions.request", { scope: "apps.write" }));
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    app.dialogs[0]!.answer(1);
    expect(await refused).toEqual({ name: "AppOsError", code: "approval_required", scope: "apps.write" });
    const stream = fieldsOf(page.terminal.tab.attach(attach, {}));
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(2));
    app.dialogs[1]!.answer(1);
    expect(await stream).toEqual({ name: "AppOsError", code: "approval_required", scope: "terminal.control" });
    expect(app.gateway.paths("/api/app-grants").map(({ body }) => body)).toEqual([
      { app: "term", scope: "apps.write", installation: app.gateway.installation },
      { app: "term", scope: "terminal.control", installation: app.gateway.installation },
    ]);
    expect(JSON.stringify(electron.crossed)).toContain("approval_required");
    expect(JSON.stringify(electron.crossed)).not.toContain(app.gateway.installation);
  });

  it("answers denied when the app was replaced while the dialog was open", async () => {
    const page = await app.view().load();
    const call = page.os.call("permissions.request", { scope: "apps.write" });
    const refused = expect(call).rejects.toMatchObject({ code: "denied" });
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    app.gateway.replace();
    app.dialogs[0]!.answer(1);
    await refused;
    expect(app.gateway.held.size).toBe(0);
  });

  it("does not ask again after a refusal when the app reloads itself, only in a new view", async () => {
    const view = app.view();
    let page = await view.load();
    const refused = page.os.call("permissions.request", { scope: "apps.write" }).catch((error: { code: string }) => error.code);
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    app.dialogs[0]!.answer(0);
    expect(await refused).toBe("denied");
    view.navigate();
    page = await view.load();
    await expect(page.os.call("permissions.request", { scope: "apps.write" })).rejects.toMatchObject({ code: "denied" });
    expect(app.dialogs).toHaveLength(1);
    page = await app.view(8).load();
    const asked = fieldsOf(page.os.call("permissions.request", { scope: "apps.write" }));
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(2));
    app.dialogs[1]!.answer(0);
    expect(await asked).toMatchObject({ code: "denied" });
  });

  it("ignores an Allow that comes after the request was cancelled", async () => {
    const request = new AbortController();
    const ask = createNativeAppPermissionDialog({
      getWindow: () => ({ isDestroyed: () => false }) as Electron.BaseWindow,
      showMessageBox: async () => { request.abort(); return { response: 1 }; },
    });
    expect(await ask({ app: "term", name: "Term", scope: "agents.run", signal: request.signal })).toBe(false);
  });

  it("denies without a window to ask in", async () => {
    const showMessageBox = vi.fn();
    const ask = createNativeAppPermissionDialog({ getWindow: () => null, showMessageBox });
    expect(await ask({ app: "term", name: "Term", scope: "agents.run", signal: new AbortController().signal })).toBe(false);
    expect(showMessageBox).not.toHaveBeenCalled();
  });
});

describe("generate()", () => {
  it("starts no task until the gateway accepts it, then sends the same text as before", async () => {
    const page = await app.view().load();
    expect(page.generate("Read my notes")).toBeUndefined();
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    expect(app.tasks).toEqual([]);
    app.dialogs[0]!.answer(1);
    await vi.waitFor(() => expect(app.tasks).toEqual([["term", "Read my notes"]]));
    expect(app.gateway.calls()).toEqual(Array.from({ length: 2 }, () =>
      ({ app: "term", operation: "kernel.submit", input: { context: "[App: term] Read my notes" }, installation: app.gateway.installation })));
  });

  it.each<[string, () => void]>([
    ["the owner refuses", () => undefined],
    ["the gateway refuses the app", () => { app.gateway.onCall = () => appOsFailure("denied"); }],
    ["the gateway has no such route", () => { app.gateway.onCall = () => new Response(null, { status: 404 }); }],
    ["the reply does not say accepted", () => { app.gateway.onCall = () => ({ ok: true, result: {} }); }],
  ])("starts nothing when %s", async (name, arrange) => {
    arrange();
    const page = await app.view().load();
    page.generate("go");
    if (name === "the owner refuses") {
      await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
      app.dialogs[0]!.answer(0);
    }
    await settle();
    expect(app.gateway.operations()).toEqual(["kernel.submit"]);
    expect(app.tasks).toEqual([]);
  });

  it("takes its prompt away when the page navigates", async () => {
    const view = app.view();
    (await view.load()).generate("go");
    await vi.waitFor(() => expect(app.dialogs).toHaveLength(1));
    view.navigate();
    app.dialogs[0]!.answer(1);
    await settle();
    expect(app.dialogs[0]!.options.signal!.aborted).toBe(true);
    expect(app.gateway.paths("/api/app-grants")).toEqual([]);
    expect(app.tasks).toEqual([]);
  });

  it.each<[string, (view: ReturnType<typeof app.view>) => void]>([
    ["navigates", (view) => { view.navigate(); }],
    ["signs out", () => { app.state.generation++; }],
  ])("starts nothing when the view %s while the gateway decides", async (_name, end) => {
    let accept!: () => void;
    app.gateway.onCall = () => new Promise((resolve) => { accept = () => resolve({ ok: true, result: { accepted: true } }); });
    const view = app.view();
    (await view.load()).generate("late");
    await vi.waitFor(() => expect(app.gateway.operations()).toHaveLength(1));
    end(view);
    accept();
    await settle();
    expect(app.tasks).toEqual([]);
  });
});

// App code reaches these routes only through MatrixOS.os, where main names the app and asks the owner.
describe("gatewayFetch", () => {
  it.each(APP_OS_HOST_ONLY_PATHS)("refuses %s and its spellings", (target) => {
    for (const url of pathSpellings(target)) for (const method of ["GET", "POST", "DELETE"]) {
      const request = { url, init: { method, ...(method === "GET" ? {} : { body: "{}" }) } };
      expect(NativeAppGatewayRequestSchema.safeParse(request).success, `${method} ${url}`).toBe(false);
      for (const [identity, slug] of [["term", "term"], ["resource-manager", "resource-manager"], ["app-gallery", "app-gallery"], ["matrix-browser", "browser-lab"]]) {
        expect(isAllowedNativeAppGatewayRequest(identity!, slug!, request as never), `${identity} ${method} ${url}`).toBe(false);
      }
    }
  });
});
