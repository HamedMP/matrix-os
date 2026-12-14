import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_DATA_CHANGE_CHANNEL,
  APP_DATA_CHANNEL,
  APP_DATA_TIMEOUT_MS,
  MAX_APP_DATA_CHANGE_LISTENERS,
  encodeAppDataValue,
  type AppDataChange,
} from "../../packages/contracts/src/app-data";
import { MAX_APP_KV_REQUEST_BYTES } from "../../packages/contracts/src/app-capabilities";
import { NativeAppBridge } from "../../desktop/src/main/embeds/native-app-bridge";
import { createNativeAppDataRequester } from "../../desktop/src/main/embeds/native-app-data";
import { createNativeAppData } from "../../desktop/src/shared/native-app-data";

const electron = vi.hoisted(() => {
  let mainWorld: Record<string, unknown> = {};
  const listeners = new Map<string, Set<(event: unknown, payload: unknown) => void>>();
  const executeInMainWorld = vi.fn(({ func, args }: { func: (...args: unknown[]) => unknown; args: unknown[] }) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { value: mainWorld, configurable: true });
    try { return func(...args); }
    finally {
      if (previous) Object.defineProperty(globalThis, "window", previous);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
  return {
    contextBridge: { exposeInMainWorld: vi.fn((name: string, value: unknown) => { mainWorld[name] = value; }), executeInMainWorld },
    ipcRenderer: {
      invoke: vi.fn(),
      on: vi.fn((channel: string, listener: (event: unknown, payload: unknown) => void) => {
        if (!listeners.has(channel)) listeners.set(channel, new Set());
        listeners.get(channel)!.add(listener);
      }),
      removeListener: vi.fn((channel: string, listener: (event: unknown, payload: unknown) => void) => { listeners.get(channel)?.delete(listener); }),
    },
    emit: (channel: string, payload: unknown) => { for (const listener of listeners.get(channel) ?? []) listener({}, payload); },
    listenerCount: (channel: string) => listeners.get(channel)?.size ?? 0,
    mainWorld: () => mainWorld,
    reset: () => { mainWorld = {}; listeners.clear(); },
  };
});
vi.mock("electron", () => electron);

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
  electron.reset();
});

const FAILED = "MatrixOS bridge data request failed";

function clientFixture(reply: unknown = { ok: true }) {
  const invoke = vi.fn(async (_request: unknown) => reply);
  let emit: ((change: AppDataChange) => void) | null = null;
  const stop = vi.fn(() => { emit = null; });
  const data = createNativeAppData({ invoke, watchChanges: (listener) => { emit = listener; return stop; } });
  return { data, invoke, stop, emit: (change: AppDataChange) => emit?.(change), watching: () => emit !== null };
}

describe("app view key-value client", () => {
  it("reads the value the app stored, decoded from the shared envelope", async () => {
    const f = clientFixture({ ok: true, value: encodeAppDataValue({ notes: ["buy milk"] }) });
    await expect(f.data.readData("notes")).resolves.toEqual({ notes: ["buy milk"] });
    expect(f.invoke).toHaveBeenCalledWith({ action: "read", key: "notes" });
    const missing = clientFixture({ ok: true, value: null });
    await expect(missing.data.readData("notes")).resolves.toBeNull();
  });

  it("stores values in the envelope the web shell reads", async () => {
    const f = clientFixture();
    await expect(f.data.writeData("notes", { notes: ["buy milk"] })).resolves.toBeUndefined();
    expect(f.invoke).toHaveBeenCalledWith({ action: "write", key: "notes", value: encodeAppDataValue({ notes: ["buy milk"] }) });
  });

  it("rejects with the web bridge's generic message on failure, refusal, bad keys and oversized values", async () => {
    const refused = clientFixture({ ok: false });
    await expect(refused.data.readData("notes")).rejects.toThrow(FAILED);
    await expect(refused.data.writeData("notes", "x")).rejects.toThrow(FAILED);
    const broken = clientFixture();
    broken.invoke.mockRejectedValue(new Error("ipc down"));
    await expect(broken.data.readData("notes")).rejects.toThrow(FAILED);
    const f = clientFixture();
    await expect(f.data.readData("...")).rejects.toThrow(FAILED);
    await expect(f.data.readData(42 as unknown as string)).rejects.toThrow(FAILED);
    await expect(f.data.writeData("notes", "x".repeat(MAX_APP_KV_REQUEST_BYTES))).rejects.toThrow(FAILED);
    await expect(f.data.writeData("notes", 10n)).rejects.toThrow(FAILED);
    expect(f.invoke).not.toHaveBeenCalled();
  });

  it("calls change listeners with the key and app until they unsubscribe", () => {
    const f = clientFixture();
    const first = vi.fn();
    const failing = vi.fn(() => { throw new Error("app bug"); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(f.watching()).toBe(false);
    const stopFirst = f.data.onDataChange(first);
    const stopFailing = f.data.onDataChange(failing);
    f.emit({ app: "win-sticky-notes", key: "notes" });
    expect(failing).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith("notes", "win-sticky-notes");
    stopFirst();
    stopFailing();
    f.emit({ app: "win-sticky-notes", key: "notes" });
    expect(first).toHaveBeenCalledTimes(1);
    // The view stops listening to the main process once no listener is left.
    expect(f.stop).toHaveBeenCalledTimes(1);
  });

  it("caps change listeners per document", () => {
    const f = clientFixture();
    for (let i = 0; i < MAX_APP_DATA_CHANGE_LISTENERS; i++) f.data.onDataChange(() => undefined);
    expect(() => f.data.onDataChange(() => undefined)).toThrow();
    expect(() => clientFixture().data.onDataChange("nope" as never)).toThrow();
  });
});

type Handler = (event: unknown, input: unknown) => Promise<unknown>;

function bridgeFixture(dataRequest = { data: vi.fn(async (_app: string, _request: unknown, _signal?: AbortSignal) => ({ ok: true, value: "v" }) as unknown) }) {
  let generation = 0;
  const bridge = new NativeAppBridge({
    authGeneration: () => generation, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(),
    gatewayOrigin: () => "https://gateway.test", dataRequest,
  } as ConstructorParameters<typeof NativeAppBridge>[0]);
  bridge.register(7, "win-sticky-notes");
  const frame = {};
  const event = { senderFrame: frame, sender: { id: 7, mainFrame: frame, getURL: () => "https://gateway.test/apps/win-sticky-notes/", isDestroyed: () => false } };
  const handlers = new Map<string, Handler>();
  bridge.registerIpc({ handle: (channel, handler) => handlers.set(channel, handler as never) });
  return { bridge, event, dataRequest, data: handlers.get(APP_DATA_CHANNEL)!, bumpGeneration: () => generation++ };
}

describe("main process key-value channel", () => {
  it("uses the registered app identity, never one the view names", async () => {
    const f = bridgeFixture();
    await expect(f.data(f.event, { action: "read", key: "notes" })).resolves.toEqual({ ok: true, value: "v" });
    expect(f.dataRequest.data).toHaveBeenCalledWith("win-sticky-notes", { action: "read", key: "notes" }, expect.any(AbortSignal));
    await expect(f.data(f.event, { action: "read", key: "notes", app: "mail" })).resolves.toEqual({ ok: false });
    expect(f.dataRequest.data).toHaveBeenCalledTimes(1);
  });

  it("refuses subframes, foreign documents and stale sign-ins", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const f = bridgeFixture();
    const request = { action: "read", key: "notes" };
    await expect(f.data({ ...f.event, senderFrame: {} }, request)).resolves.toEqual({ ok: false });
    await expect(f.data({ ...f.event, sender: { ...f.event.sender, getURL: () => "https://gateway.test/apps/mail/" } }, request)).resolves.toEqual({ ok: false });
    f.bumpGeneration();
    await expect(f.data(f.event, request)).resolves.toEqual({ ok: false });
    expect(f.dataRequest.data).not.toHaveBeenCalled();
  });

  it("bounds concurrent requests from app views", async () => {
    const pending: Array<() => void> = [];
    const f = bridgeFixture({ data: vi.fn(() => new Promise<unknown>((resolve) => pending.push(() => resolve({ ok: true })))) });
    const calls = Array.from({ length: 17 }, () => f.data(f.event, { action: "read", key: "notes" }));
    await expect(calls[16]).resolves.toEqual({ ok: false });
    expect(f.dataRequest.data).toHaveBeenCalledTimes(16);
    for (const release of pending) release();
    await Promise.all(calls);
  });

  it("delivers a change only to current views of the changed app", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sent: Array<[number, string, unknown]> = [];
    const view = (id: number, destroyed = false) => ({
      isDestroyed: () => destroyed, on: vi.fn(), removeListener: vi.fn(),
      send: vi.fn((channel: string, payload: unknown) => {
        if (id === 9) throw new Error("view gone");
        sent.push([id, channel, payload]);
      }),
    });
    const views = new Map([[7, view(7)], [8, view(8)], [9, view(9)], [10, view(10)]]);
    let generation = 0;
    let origin = "https://gateway.test";
    const bridge = new NativeAppBridge({
      authGeneration: () => generation, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(),
      gatewayOrigin: () => origin, getSenderLifecycle: (id) => views.get(id),
    });
    bridge.register(7, "win-sticky-notes");
    bridge.register(8, "games/snake", "snake");
    bridge.register(9, "games/snake", "snake");
    bridge.register(10, "mail");
    bridge.publishDataChange({ app: "gamessnake", key: "highscore" });
    expect(sent).toEqual([[8, APP_DATA_CHANGE_CHANNEL, { app: "games/snake", key: "highscore" }]]);
    sent.length = 0;
    bridge.publishDataChange({ app: "win-sticky-notes", key: "notes" });
    expect(sent).toEqual([[7, APP_DATA_CHANGE_CHANNEL, { app: "win-sticky-notes", key: "notes" }]]);
    sent.length = 0;
    views.set(7, view(7, true));
    bridge.publishDataChange({ app: "win-sticky-notes", key: "notes" });
    bridge.publishDataChange({ app: "x".repeat(300), key: "notes" });
    bridge.publishDataChange("garbage");
    origin = "https://other.test";
    bridge.publishDataChange({ app: "mail", key: "inbox" });
    origin = "https://gateway.test";
    generation++;
    bridge.publishDataChange({ app: "mail", key: "inbox" });
    expect(sent).toEqual([]);
  });
});

describe("gateway key-value requester", () => {
  const options = (fetchFn: typeof fetch) => ({ getGatewayOrigin: () => "https://gateway.test", getToken: () => "owner-token", fetchFn });

  it("posts the bound app's request to the gateway route with the owner token", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ value: "stored" }), { status: 200 }));
    const requester = createNativeAppDataRequester(options(fetchFn as unknown as typeof fetch));
    await expect(requester.data("win-sticky-notes", { action: "read", key: "notes" })).resolves.toEqual({ ok: true, value: "stored" });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gateway.test/api/bridge/data");
    expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { authorization: "Bearer owner-token" } });
    expect(JSON.parse(String(init.body))).toEqual({ action: "read", key: "notes", app: "win-sticky-notes" });
    await expect(requester.data("win-sticky-notes", { action: "write", key: "notes", value: "x" })).resolves.toEqual({ ok: true });
  });

  it("settles every failure as a generic refusal without leaking details", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const status = createNativeAppDataRequester(options((async () => new Response("{\"error\":\"pg: relation missing\"}", { status: 500 })) as unknown as typeof fetch));
    await expect(status.data("notes", { action: "read", key: "notes" })).resolves.toEqual({ ok: false });
    const fetchFn = vi.fn();
    const signedOut = createNativeAppDataRequester({ ...options(fetchFn as unknown as typeof fetch), getToken: () => null });
    await expect(signedOut.data("notes", { action: "read", key: "notes" })).resolves.toEqual({ ok: false });
    const tooLarge = createNativeAppDataRequester(options(fetchFn as unknown as typeof fetch));
    await expect(tooLarge.data("notes", { action: "write", key: "notes", value: "x".repeat(MAX_APP_KV_REQUEST_BYTES) })).resolves.toEqual({ ok: false });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("gives up after the request deadline", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchFn = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const requester = createNativeAppDataRequester(options(fetchFn as unknown as typeof fetch));
    const result = requester.data("notes", { action: "read", key: "notes" });
    await vi.advanceTimersByTimeAsync(APP_DATA_TIMEOUT_MS);
    await expect(result).resolves.toEqual({ ok: false });
  });
});

describe("preload exposure", () => {
  it("gives apps readData, writeData and onDataChange in the page world", async () => {
    vi.spyOn(process, "argv", "get").mockReturnValue(["electron", "--matrix-app-bridge"]);
    electron.ipcRenderer.invoke.mockImplementation(async (channel: string) => channel === APP_DATA_CHANNEL ? { ok: true, value: encodeAppDataValue([1, 2]) } : null);
    vi.resetModules();
    await import("../../desktop/src/preload/index.js");
    const api = electron.mainWorld().MatrixOS as {
      readData(key: string): Promise<unknown>;
      writeData(key: string, value: unknown): Promise<void>;
      onDataChange(callback: (key: string, app: string) => void): () => void;
    };
    await expect(api.readData("notes")).resolves.toEqual([1, 2]);
    await expect(api.writeData("notes", [3])).resolves.toBeUndefined();
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(APP_DATA_CHANNEL, { action: "write", key: "notes", value: encodeAppDataValue([3]) });
    const seen = vi.fn();
    const stop = api.onDataChange(seen);
    electron.emit(APP_DATA_CHANGE_CHANNEL, { app: "notes", key: "notes" });
    electron.emit(APP_DATA_CHANGE_CHANNEL, { app: "notes", key: "notes", extra: true });
    expect(seen.mock.calls).toEqual([["notes", "notes"]]);
    stop();
    expect(electron.listenerCount(APP_DATA_CHANGE_CHANNEL)).toBe(0);
  });
});
