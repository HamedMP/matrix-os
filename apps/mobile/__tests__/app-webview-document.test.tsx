import { act, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockInject = jest.fn();
jest.mock("react-native-webview", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Jest's hoisted mock factory.
  const { View } = require("react-native"), { useImperativeHandle } = require("react");
  return { __esModule: true, default: function MockWebView({ ref, ...props }: { ref: React.Ref<object> }) {
    useImperativeHandle(ref, () => ({ injectJavaScript: mockInject }));
    return <View testID="webview" {...props} />;
  } };
});
import AppRuntimeFrame from "../components/AppRuntimeFrame";

const origin = "https://app.matrix-os.com";
const launchUrl = `${origin}/vm/fixture/apps/notes/?session=fixture`;
const page = `${origin}/vm/fixture/apps/notes/`;
const otherPage = `${origin}/vm/fixture/apps/tasks/`;

// The events react-native-webview 14.0.1 builds. Android: `createWebViewEvent`
// in RNCWebViewClient.java. iOS: `baseEvent` in RNCWebViewImpl.m. Neither has a
// frame flag on a message. Android reports a start for every history change.
const android = (url: string, loading = true) => ({ target: 12, url, loading, title: "Notes", canGoBack: false, canGoForward: false });
const ios = (url: string) => ({ url, title: "Notes", loading: true, canGoBack: false, canGoForward: false });

function open(os: "android" | "ios") {
  jest.replaceProperty(Platform, "OS", os);
  const bridge = jest.fn((_path: string, _init: RequestInit) => new Promise<Response>(() => {}));
  const appOs = jest.fn((_path: string, _init: RequestInit) => new Promise<Response>(() => {}));
  const reloaded = jest.fn(async () => undefined);
  const view = render(<AppRuntimeFrame url={launchUrl} title="Notes" app="notes" runtimeSlug="notes" requestAppBridge={bridge}
    appOs={{ computer: "computer", name: "Notes", installation: "d".repeat(64), reloaded, request: appOs, openSocket: jest.fn() }} />);
  const props = () => screen.getByTestId("webview").props;
  const launchId = /launch="([a-z0-9]+)"/.exec(props().injectedJavaScriptBeforeContentLoaded)![1];
  const event = os === "android" ? android : ios;
  let id = 0;
  /** The key the WebView was given for a document. */
  const keyOf = (documentId: string) => mockInject.mock.calls.map(([script]) => script as string)
    .filter((script) => script.includes("__matrixAppOsKey") && script.includes(`"documentId":"${documentId}"`)).map((script) => /"key":"([a-f0-9]{32})"/.exec(script)![1]).at(-1);
  const post = (url: string, documentId: string, message: object) => act(async () => {
    props().onMessage({ nativeEvent: { ...event(url), data: JSON.stringify({ launchId, documentId, ...message }) } });
  });
  return {
    view, reloaded,
    start: (url: string, loading = true) => act(() => {
      props().onLoadStart({ nativeEvent: os === "android" ? android(url, loading) : { ...ios(url), navigationType: "other" } });
    }),
    ready: (url: string, documentId: string) => post(url, documentId, { type: "matrix:app-ready" }),
    /** One request to each of the capability, AI, database and App OS bridges. */
    async use(url: string, documentId: string) {
      for (const request of [
        { kind: "capability", input: { kind: "integrations.list" } }, { kind: "ai.routes", input: {} },
        { kind: "db", input: { action: "schema" } }, { kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } },
      ]) await post(url, documentId, { type: "matrix:app-request", id: ++id, ...request, ...(request.kind === "os.call" ? { key: keyOf(documentId) } : {}) });
    },
    /** Paths of requests that left the phone and were not given up since. */
    live: () => [...bridge.mock.calls, ...appOs.mock.calls].filter(([, init]) => !init.signal!.aborted).map(([path]) => path.split("?")[0]),
    sent: () => bridge.mock.calls.length + appOs.mock.calls.length,
  };
}
const all = ["/api/bridge/capabilities", "/api/bridge/ai/routes", "/api/bridge/query", "/api/app-os/call"];

beforeEach(() => { mockInject.mockClear(); jest.spyOn(console, "warn").mockImplementation(() => undefined); });
afterEach(() => { jest.restoreAllMocks(); });

describe.each([
  ["Android with WEB_MESSAGE_LISTENER", "android", origin],
  ["Android without it", "android", page],
  ["iOS", "ios", page],
] as const)("%s", (_name, os, source) => {
  it("serves every bridge to the app's own document", async () => {
    const app = open(os);
    app.start(page);
    await app.ready(source, "one");
    await app.use(source, "one");
    expect(app.live()).toEqual(all);
    app.view.unmount();
  });

  it("ends a document's requests when the WebView goes to another page, which gets none", async () => {
    const app = open(os);
    app.start(page);
    await app.ready(source, "one");
    await app.use(source, "one");
    app.start(otherPage);
    expect(app.live()).toEqual([]);
    const other = source === origin ? origin : otherPage;
    await app.ready(other, "two");
    await app.use(other, "two");
    expect(app.sent()).toBe(all.length);
    app.view.unmount();
  });

  it("refuses a message of another origin, and one without a source", async () => {
    const app = open(os);
    app.start(page);
    for (const other of ["https://outside.example", "https://outside.example/", "null", "", `${origin}:8443`, `${origin}.outside.example`]) await app.ready(other, "one");
    await app.use(source, "one");
    expect(app.sent()).toBe(0);
    app.view.unmount();
  });

  it("checks the installation again for a second document only", async () => {
    const app = open(os);
    app.start(page);
    await app.ready(source, "one");
    expect(app.reloaded).not.toHaveBeenCalled();
    app.start(page);
    await app.ready(source, "two");
    expect(app.reloaded).toHaveBeenCalledTimes(1);
    app.view.unmount();
  });
});

describe("a message that names only the app's origin", () => {
  it("is not enough on iOS, which reports the whole document URL", async () => {
    const app = open("ios");
    app.start(page);
    await app.ready(origin, "one");
    await app.use(origin, "one");
    app.start(page);
    await app.ready(page, "two");
    await app.use(origin, "two");
    expect(app.sent()).toBe(0);
    app.view.unmount();
  });

  it("waits for the WebView to report the page, and is served in order once it is the app's", async () => {
    const app = open("android");
    await app.ready(origin, "one");
    await app.use(origin, "one");
    expect(app.sent()).toBe(0);
    expect(mockInject).not.toHaveBeenCalled();
    app.start(page);
    await act(async () => undefined);
    // The bridge holds App OS messages back until its document has a key.
    expect(app.live()).toEqual(all.slice(0, 3));
    await app.use(origin, "one");
    expect(app.live().slice(3)).toEqual(all);
    app.view.unmount();
  });

  it("is dropped when the page turns out to be another one", async () => {
    const app = open("android");
    await app.ready(origin, "one");
    await app.use(origin, "one");
    app.start(otherPage);
    app.start(page);
    await act(async () => undefined);
    expect(app.sent()).toBe(0);
    app.view.unmount();
  });

  it("keeps a bounded number of waiting messages", async () => {
    const app = open("android");
    await app.ready(origin, "one");
    for (let round = 0; round < 20; round++) await app.use(origin, "one");
    app.start(page);
    await act(async () => undefined);
    expect(app.sent()).toBe(0);
    await app.ready(origin, "two");
    await app.use(origin, "two");
    expect(app.live()).toEqual(all);
    app.view.unmount();
  });

  it("keeps serving a document that changes its own history, without another installation check", async () => {
    const app = open("android");
    app.start(page);
    await app.ready(origin, "one");
    await app.use(origin, "one");
    app.start(`${page}saved`, false);
    expect(app.live()).toEqual(all);
    await app.use(origin, "one");
    expect(app.sent()).toBe(2 * all.length);
    expect(app.reloaded).not.toHaveBeenCalled();
    app.view.unmount();
  });
});
