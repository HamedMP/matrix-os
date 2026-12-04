import { act, render, renderHook, screen } from "@testing-library/react-native";
import { Alert, Platform } from "react-native";
import { TextDecoder } from "node:util";
import { fetch as expoFetch } from "expo/fetch";
import { APP_GRANTS_PATH, APP_OS_CALL_PATH, APP_OS_SOCKET_PATH, AppOsCallRequestSchema, appOsFailure } from "@matrix-os/contracts/app-os";

const mockGetToken = jest.fn(async () => "owner-token");
const mockUseQuery = jest.fn();
const mockInject = jest.fn();
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ getToken: mockGetToken, isLoaded: true, isSignedIn: true, userId: "owner" }) }));
jest.mock("@tanstack/react-query", () => ({ useQuery: (options: unknown) => mockUseQuery(options) }));
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
jest.mock("react-native-webview", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Jest's hoisted mock factory.
  const { View } = require("react-native"), { useImperativeHandle } = require("react");
  return { __esModule: true, default: function MockWebView({ ref, ...props }: { ref: React.Ref<object> }) {
    useImperativeHandle(ref, () => ({ injectJavaScript: mockInject }));
    return <View testID="webview" {...props} />;
  } };
});

import AppRuntimeFrame from "../components/AppRuntimeFrame";
import { openAppOsSocket } from "../lib/app-os-socket";
import { useComputerAppSession } from "../lib/queries/use-computer-apps";

const url = "https://app.matrix-os.com/vm/fixture/apps/notes/?session=fixture";
const installation = "d".repeat(64);
const replacement = "e".repeat(64);
const challenge = appOsFailure("approval_required", "terminal.control", installation);
const settle = () => act(async () => { for (let index = 0; index < 12; index++) await new Promise((resolve) => setImmediate(resolve)); });
const platform = jest.mocked(expoFetch);
const appOsKey = () => mockInject.mock.calls.map(([script]) => /__matrixAppOsKey.*"key":"([a-f0-9]{32})"/.exec(script)?.[1]).filter(Boolean).at(-1);

const mockRefetch = jest.fn();
function session(gatewayPath = "/vm/fixture", named: string | null = installation) {
  mockUseQuery.mockReset();
  mockUseQuery.mockReturnValueOnce({ data: { handle: "fixture", runtimeSlot: "live", gatewayPath } })
    .mockReturnValueOnce({ refetch: mockRefetch, data: { launchUrl: "/apps/notes/?session=fixture", appIdentity: "notes", runtimeSlug: "notes", appName: "Verified Notes", installation: named ?? undefined } });
  return renderHook(() => useComputerAppSession("notes")).result.current;
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: TextDecoder });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe("the App OS connection of an open app", () => {
  it("sends only the call and grant posts, with the native bearer, to the app's computer", async () => {
    platform.mockResolvedValue(new Response("{}") as never);
    const { appOs, requestAppBridge } = session("/vm/fixture?runtime=live");
    const init = { method: "POST", body: "{}", signal: new AbortController().signal };
    await appOs!.request(APP_OS_CALL_PATH, init);
    expect(platform).toHaveBeenCalledWith("https://app.matrix-os.com/vm/fixture/api/app-os/call?runtime=live",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer owner-token" }), redirect: "error" }));
    await expect(appOs!.request("/api/system/info" as never, init)).rejects.toThrow();
    await expect(appOs!.request(APP_GRANTS_PATH, { ...init, method: "DELETE" })).rejects.toThrow();
    for (const path of [APP_GRANTS_PATH, APP_OS_CALL_PATH]) await expect(requestAppBridge(path, init)).rejects.toThrow();
    expect(platform).toHaveBeenCalledTimes(1);
  });

  const tokens = () => jest.spyOn(global, "fetch").mockImplementation(async (input) => String(input).includes("/api/auth/ws-token")
    ? new Response(JSON.stringify({ token: "socket-token" })) : new Response("{}"));
  const query = { app: "tools/timer", installation, token: "socket-token" };

  it.each([
    // The computer is in the path: its slot alone could name another one of the same owner.
    ["https://app.matrix-os.com/vm/fixture", "wss://app.matrix-os.com/vm/fixture/~runtime/primary/ws/app-os", "/vm/fixture/api/auth/ws-token", query],
    ["https://app.matrix-os.com/vm/fixture?runtime=live", "wss://app.matrix-os.com/vm/fixture/~runtime/live/ws/app-os", "/vm/fixture/api/auth/ws-token?runtime=live", query],
    ["https://matrix.example.com/base/", "wss://matrix.example.com/base/ws/app-os", "/base/api/auth/ws-token", query],
    ["http://localhost:4000?runtime=dev", "ws://localhost:4000/ws/app-os", "/api/auth/ws-token?runtime=dev", { ...query, runtime: "dev" }],
  ])("connects an app of %s to %s, with a token from there and a native credential", async (gateway, address, tokenPath, parameters) => {
    const requests = tokens();
    const socket = await openAppOsSocket(gateway, mockGetToken, "tools/timer", installation, new AbortController().signal) as WebSocket & { options: unknown };
    const target = new URL(socket.url);
    expect(`${target.protocol}//${target.host}${target.pathname}`).toBe(address);
    expect(Object.fromEntries(target.searchParams)).toEqual(parameters);
    expect(socket.options).toEqual({ headers: { Authorization: "Bearer owner-token" } });
    expect(String(requests.mock.calls.at(-1)![0])).toBe(new URL(tokenPath, gateway).toString());
  });

  it("opens the socket of the app's computer", async () => {
    tokens();
    const socket = await session("/vm/fixture?runtime=live").appOs!.openSocket("tools/timer", installation, new AbortController().signal);
    expect(new URL(socket.url).pathname).toBe(`/vm/fixture/~runtime/live${APP_OS_SOCKET_PATH}`);
  });

  it.each(["/health", "/api/auth/ws-token"])("ends the dial at once when it is dropped during %s", async (stage) => {
    const dial = new AbortController();
    const requests = jest.spyOn(global, "fetch").mockImplementation((input) => String(input).includes(stage) ? new Promise(() => {}) : Promise.resolve(new Response("{}")));
    let outcome: unknown = "still dialing";
    session().appOs!.openSocket("notes", installation, dial.signal).catch((error: Error) => { outcome = error.message; });
    await settle();
    const sent = requests.mock.calls.length;
    expect(String(requests.mock.calls.at(-1)![0])).toContain(stage);
    dial.abort();
    await settle();
    expect(outcome).toBe("App connection unavailable");
    expect(requests.mock.calls.at(-1)![1]!.signal!.aborted).toBe(true);
    expect(requests).toHaveBeenCalledTimes(sent);
  });

  it("opens no socket without a token", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    await expect(session().appOs!.openSocket("notes", installation, new AbortController().signal)).rejects.toThrow("App connection unavailable");
  });

  it("sends nothing before its last check passed, which comes after the credential", async () => {
    platform.mockResolvedValue(new Response("{}") as never);
    let pass!: () => void;
    const check = jest.fn(() => new Promise<void>((resolve) => { pass = resolve; }));
    const sent = session().appOs!.request(APP_GRANTS_PATH, { method: "POST", body: "{}", signal: new AbortController().signal }, check);
    await settle();
    expect([mockGetToken.mock.calls.length, check.mock.calls.length, platform.mock.calls.length]).toEqual([1, 1, 0]);
    pass();
    await sent;
    expect(platform).toHaveBeenCalledTimes(1);
  });
});

describe("the installation read when an app is opened", () => {
  const description = (named?: string, name?: string) => new Response(JSON.stringify({ ok: true, result: { version: 1, operations: [], installation: named, name } }));

  /** Runs the launch query against a gateway whose session reply waits for `release`. */
  async function open(describeApp: () => Promise<Response>) {
    const described: unknown[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith("/api/apps")) return new Response(JSON.stringify([{ name: "Stale Notes", slug: "notes", file: "notes/index.html", path: "/files/apps/notes/index.html" }]));
      if (pathname.endsWith(APP_OS_CALL_PATH)) { described.push(AppOsCallRequestSchema.parse(JSON.parse(init!.body as string))); return describeApp(); }
      await held;
      return new Response(JSON.stringify({ launchUrl: "/apps/notes/?session=fixture", expiresAt: 1_800_000_000_000 }));
    });
    session();
    const launched = mockUseQuery.mock.calls[1][0].queryFn() as Promise<{ installation?: string; launchUrl: string }>;
    await settle();
    return { described, release, launched };
  }

  it("is read together with the session, before there is anything to load", async () => {
    const { described, release, launched } = await open(async () => description(installation, "Notes"));
    expect(described).toEqual([{ app: "notes", operation: "os.describe", input: {} }]);
    release();
    await expect(launched).resolves.toMatchObject({ launchUrl: "/apps/notes/?session=fixture", installation, appName: "Notes" });
    expect(described).toHaveLength(1);
  });

  it.each(["New Notes", undefined])("comes with the described name %s, never with the one in the app list", async (appName) => {
    const { release, launched } = await open(async () => description(replacement, appName));
    release();
    expect(await launched).toMatchObject({ installation: replacement, appName });
  });

  it.each([
    ["fails", async () => new Response("{}", { status: 500 })],
    ["is refused", async () => new Response(JSON.stringify(appOsFailure("unavailable")))],
    ["names none", async () => description()],
  ])("leaves the app to open without one when the description %s", async (_name, describeApp) => {
    const { described, release, launched } = await open(describeApp);
    release();
    const opened = await launched;
    expect(opened.launchUrl).toBe("/apps/notes/?session=fixture");
    expect(opened.installation).toBeUndefined();
    expect(described).toHaveLength(1);
  });

  it("holds the app back for at most five seconds", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    // Jest does not fake the platform's own timeout signal.
    jest.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    try {
      const { release, launched } = await open(() => new Promise<Response>(() => {}));
      const opened = jest.fn();
      void launched.then(opened);
      release();
      await settle();
      expect(opened).not.toHaveBeenCalled();
      jest.advanceTimersByTime(5_000);
      await settle();
      expect(opened).toHaveBeenCalledWith(expect.objectContaining({ installation: undefined }));
    } finally { jest.useRealTimers(); }
  });
});

describe("an App OS request in the runtime frame", () => {
  async function ask() {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const request = jest.fn(async (_path: string, _init: RequestInit) => new Response(JSON.stringify(challenge)));
    const send = async (path: string, init: RequestInit, beforeSend?: () => Promise<void>) => { await beforeSend?.(); return request(path, init); };
    const view = render(<AppRuntimeFrame url={url} title="Title from a link" app="notes" runtimeSlug="notes" requestAppBridge={jest.fn()}
      appOs={{ computer: "computer", name: "Verified Notes", installation, reloaded: jest.fn(), request: send, openSocket: jest.fn() }} />);
    const webview = () => screen.getByTestId("webview").props;
    const launchId = /launch="([a-z0-9]+)"/.exec(webview().injectedJavaScriptBeforeContentLoaded)![1];
    const post = (message: object) => act(async () => { webview().onMessage({ nativeEvent: { url, data: JSON.stringify({ launchId, documentId: "doc", ...message }) } }); });
    await post({ type: "matrix:app-ready" });
    await post({ type: "matrix:app-request", id: 1, key: appOsKey(), kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } });
    await settle();
    return { alert, request, view, webview, post, allow: async () => { alert.mock.calls[0][2]![1].onPress!(); await settle(); } };
  }

  it("names the verified app, never the title of the link that opened it", async () => {
    const { alert, request, allow, view } = await ask();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toBe("Allow Verified Notes?");
    await allow();
    expect(request.mock.calls.map(([path]) => path)).toEqual([APP_OS_CALL_PATH, APP_GRANTS_PATH]);
    view.unmount();
  });

  it.each(["unmount", "onLoadStart", "onContentProcessDidTerminate", "onRenderProcessGone"])("drops an answer given after %s", async (change) => {
    const { request, allow, view, webview } = await ask();
    if (change === "unmount") view.unmount(); else act(() => webview()[change]({ nativeEvent: { url } }));
    await allow();
    expect(request).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("holds an answer in the Android frame until the asking document confirmed that it is still there", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const { request, allow, view, webview, post } = await ask();
    act(() => webview().onLoadStart({ nativeEvent: { url } }));
    await allow();
    expect(request).toHaveBeenCalledTimes(1);
    const seq = Number(/"seq":(\d+)/.exec(mockInject.mock.calls.at(-1)![0])![1]);
    await post({ type: "matrix:app-stream", key: appOsKey(), confirm: seq });
    await settle();
    expect(request.mock.calls.map(([path]) => path)).toEqual([APP_OS_CALL_PATH, APP_GRANTS_PATH]);
    view.unmount();
  });
});

describe("a reload of an open app", () => {
  const reply = (name?: string) => new Response(JSON.stringify({ ok: true, result: { version: 1, operations: [], ...(name ? { installation: name } : {}) } }));

  it.each<[string, string | null, () => Response, number]>([
    ["launches again when the app was replaced", installation, () => reply(replacement), 1],
    ["launches again when the launch could not read one", null, () => reply(installation), 1],
    ["keeps the launch when nothing changed", installation, () => reply(installation), 0],
    ["keeps the launch when there is none now", installation, () => reply(), 0],
    ["keeps the launch when it cannot be read", installation, () => new Response("{}", { status: 500 }), 0],
  ])("%s", async (_name, launched, answer, launches) => {
    const read = jest.spyOn(global, "fetch").mockImplementation(async () => answer());
    await session("/vm/fixture", launched).appOs!.reloaded("notes", new AbortController().signal);
    expect(AppOsCallRequestSchema.parse(JSON.parse(read.mock.calls[0][1]!.body as string))).toEqual({ app: "notes", operation: "os.describe", input: {} });
    expect(mockRefetch).toHaveBeenCalledTimes(launches);
  });

  it("does nothing once another document started or the app closed", async () => {
    const closed = new AbortController();
    jest.spyOn(global, "fetch").mockImplementation(async () => { closed.abort(); return reply(replacement); });
    await session().appOs!.reloaded("notes", closed.signal);
    expect(mockRefetch).not.toHaveBeenCalled();
  });
});

describe("the installation of each document in the runtime frame", () => {
  function frame() {
    let installed = installation;
    const reloaded = jest.fn(async (_app: string, _signal: AbortSignal) => undefined);
    const request = jest.fn(async (_path: string, init: RequestInit) => new Response(JSON.stringify(
      AppOsCallRequestSchema.parse(JSON.parse(init.body as string)).installation === installed ? { ok: true, result: null } : appOsFailure("conflict"),
    )));
    const element = (named: string, launchUrl = url) => <AppRuntimeFrame url={launchUrl} title="Notes" app="notes" runtimeSlug="notes" requestAppBridge={jest.fn()}
      appOs={{ computer: "computer", name: "Notes", installation: named, reloaded, request, openSocket: jest.fn() }} />;
    const view = render(element(installation));
    const webview = () => screen.getByTestId("webview").props;
    const launch = () => /launch="([a-z0-9]+)"/.exec(webview().injectedJavaScriptBeforeContentLoaded)![1];
    const post = (message: object, launchId = launch()) => act(async () => { webview().onMessage({ nativeEvent: { url, data: JSON.stringify({ launchId, documentId: "doc", ...message }) } }); });
    return {
      view, reloaded, element, launch, webview, post,
      replaceApp: () => { installed = replacement; },
      start: () => act(() => { webview().onLoadStart({ nativeEvent: { url } }); }),
      /** The installations sent for one call of a document that just announced itself. */
      call: async (launchId?: string) => {
        request.mockClear();
        await post({ type: "matrix:app-ready" }, launchId);
        await post({ type: "matrix:app-request", id: 1, key: appOsKey(), kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } }, launchId);
        await settle();
        return request.mock.calls.map(([, init]) => JSON.parse(init.body as string).installation as string);
      },
    };
  }

  it("keeps every document of one launch on the installation that was read before it", async () => {
    const app = frame();
    app.start();
    expect(await app.call()).toEqual([installation]);
    expect(app.reloaded).not.toHaveBeenCalled();
    app.replaceApp();
    app.start();
    expect(await app.call()).toEqual([installation]);
    expect(mockInject.mock.calls.join("")).toContain("conflict");
    expect(app.reloaded).toHaveBeenCalledTimes(1);
    expect(app.reloaded).toHaveBeenCalledWith("notes", expect.any(AbortSignal));
    expect(mockInject.mock.calls.join("")).not.toContain(installation);
    app.view.unmount();
  });

  it("gives a new installation only to a new launch, which ignores the old one's documents", async () => {
    const app = frame();
    app.start();
    const before = app.launch();
    app.replaceApp();
    // Even a launch URL that did not change must not keep the old page.
    app.view.rerender(app.element(replacement));
    expect(app.launch()).not.toBe(before);
    expect(await app.call(before)).toEqual([]);
    app.start();
    expect(await app.call()).toEqual([replacement]);
    expect(app.reloaded).not.toHaveBeenCalled();
    app.view.unmount();
  });

  it("drops a reload check that a later document or closing the app overtook", async () => {
    const app = frame();
    for (let load = 0; load < 3; load++) { app.start(); await app.post({ type: "matrix:app-ready" }); }
    const [first, second] = app.reloaded.mock.calls.map(([, signal]) => signal);
    expect([first.aborted, second.aborted]).toEqual([true, false]);
    app.view.unmount();
    expect(second.aborted).toBe(true);
  });
});
