import { act, render, renderHook, screen } from "@testing-library/react-native";
import { Alert } from "react-native";
import { TextDecoder } from "node:util";
import { fetch as expoFetch } from "expo/fetch";
import { APP_GRANTS_PATH, APP_OS_CALL_PATH, APP_OS_SOCKET_PATH, appOsFailure } from "@matrix-os/contracts/app-os";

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
import { useComputerAppSession } from "../lib/queries/use-computer-apps";

const url = "https://app.matrix-os.com/vm/fixture/apps/notes/?session=fixture";
const challenge = appOsFailure("approval_required", "terminal.control", "d".repeat(64));
const settle = () => act(async () => { for (let index = 0; index < 12; index++) await new Promise((resolve) => setImmediate(resolve)); });
const platform = jest.mocked(expoFetch);

function session(gatewayPath = "/vm/fixture") {
  mockUseQuery.mockReset();
  mockUseQuery.mockReturnValueOnce({ data: { handle: "fixture", runtimeSlot: "live", gatewayPath } })
    .mockReturnValueOnce({ data: { launchUrl: "/apps/notes/?session=fixture", appIdentity: "notes", runtimeSlug: "notes", appName: "Verified Notes" } });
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

  it("opens one socket for the app with a short-lived token and a native credential", async () => {
    jest.spyOn(global, "fetch").mockImplementation(async (input) => String(input).includes("/api/auth/ws-token")
      ? new Response(JSON.stringify({ token: "socket-token" })) : new Response("{}"));
    const socket = await session("/vm/fixture?runtime=live").appOs!.openSocket("tools/timer", new AbortController().signal) as WebSocket & { options: unknown };
    const target = new URL(socket.url);
    expect(`${target.origin}${target.pathname}`).toBe(`wss://app.matrix-os.com${APP_OS_SOCKET_PATH}`);
    expect(Object.fromEntries(target.searchParams)).toEqual({ runtime: "live", app: "tools/timer", token: "socket-token" });
    expect(socket.options).toEqual({ headers: { Authorization: "Bearer owner-token" } });
  });

  it("opens no socket without a token", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    await expect(session().appOs!.openSocket("notes", new AbortController().signal)).rejects.toThrow("App connection unavailable");
  });
});

describe("an App OS request in the runtime frame", () => {
  async function ask() {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const request = jest.fn(async (_path: string, _init: RequestInit) => new Response(JSON.stringify(challenge)));
    const view = render(<AppRuntimeFrame url={url} title="Title from a link" app="notes" runtimeSlug="notes" requestAppBridge={jest.fn()}
      appOs={{ computer: "computer", name: "Verified Notes", request, openSocket: jest.fn() }} />);
    const webview = () => screen.getByTestId("webview").props;
    const launchId = /launch="([a-z0-9]+)"/.exec(webview().injectedJavaScriptBeforeContentLoaded)![1];
    const post = (message: object) => act(async () => { webview().onMessage({ nativeEvent: { url, data: JSON.stringify({ launchId, documentId: "doc", ...message }) } }); });
    await post({ type: "matrix:app-ready" });
    await post({ type: "matrix:app-request", id: 1, kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } });
    await settle();
    return { alert, request, view, webview, allow: async () => { alert.mock.calls[0][2]![1].onPress!(); await settle(); } };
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
    if (change === "unmount") view.unmount(); else act(() => webview()[change]());
    await allow();
    expect(request).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
