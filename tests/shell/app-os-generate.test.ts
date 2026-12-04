// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { MessageChannel } from "node:worker_threads";
import { createElement, Fragment } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_ERROR_MESSAGES, appOsFailure, type MatrixAppOs } from "@matrix-os/contracts/app-os";
import { collaborativeAppBridgeBootstrap } from "../../packages/platform/src/collaboration/app-bridge-bootstrap";
import { describeInstalledApp } from "../../packages/gateway/src/app-os/trust";
import { resolveAppBySlug } from "../../packages/gateway/src/app-runtime/app-index";
import { createHome, installApp, removeHome } from "../gateway/app-os/helpers";
import { createFakeAppOsGateway } from "../helpers/fake-app-os-gateway";

const kernel = vi.hoisted(() => ({ send: vi.fn(), subscribe: () => () => undefined }));
const files = vi.hoisted(() => ({ changed: (_path: string, _event: string): void => undefined }));
vi.mock("@/hooks/useFileWatcher", () => ({ useFileWatcher: (listener: typeof files.changed) => { files.changed = listener; } }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => kernel }));
vi.mock("@/lib/app-session", () => ({ openAppSession: vi.fn(async () => undefined) }));
vi.mock("@/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@/lib/collaboration-organization-state", () => ({
  useCollaborationOrganization: () => ({ status: "unknown", organizationId: null, organizationName: null }),
}));

import { AppViewer } from "@/components/AppViewer";
import { AppPermissionPromptHost } from "@/components/AppPermissionPromptHost";
import { openAppSession } from "@/lib/app-session";
import { resetWebSocketAuthTokenCacheForTests } from "@/lib/websocket-auth";

type AppWindow = MatrixAppOs & { files: { mkdir(path: string): Promise<unknown> }; generate(context: string): unknown; navigate(route: string, context?: string): unknown };

let gateway: ReturnType<typeof createFakeAppOsGateway>;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
beforeEach(() => {
  gateway = createFakeAppOsGateway();
  kernel.send.mockClear();
  resetWebSocketAuthTokenCacheForTests();
  vi.stubGlobal("fetch", vi.fn(gateway.fetch));
  vi.stubGlobal("WebSocket", gateway.WebSocket);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  expect(gateway.violations).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const frameOf = (path: string, index = 0) => screen.getAllByTitle(path)[index] as HTMLIFrameElement;

/** Runs the script the viewer injected, as the frame would, and connects it to the parent window. */
async function load(path = "matrix-app:term", index = 0) {
  await waitFor(() => expect(frameOf(path, index).srcdoc).toContain("window.MatrixOS"));
  const frame = frameOf(path, index);
  const script = /<script>([^]*?)<\/script>/.exec(frame.srcdoc)![1]!;
  const listeners = new Map<string, () => void>();
  let source: MessageEventSource | null = frame.contentWindow;
  const post = (data: unknown, ports: unknown[] = [], from: { origin?: string; source?: MessageEventSource } = {}) => {
    const event = new MessageEvent("message", { data, origin: "null", source, ...from });
    Object.defineProperty(event, "ports", { value: ports });
    window.dispatchEvent(event);
  };
  const child = {
    MatrixOS: undefined as unknown as AppWindow,
    addEventListener: (type: string, listener: () => void) => { if (type === "pagehide") listeners.set(type, listener); },
    parent: { postMessage: (data: unknown, _origin: string, ports?: unknown[]) => post(data, ports) },
  };
  runInNewContext(script, {
    window: child, MessageChannel, setTimeout, clearTimeout, console: { warn: () => undefined }, useDb: false, loadData: undefined,
    document: { documentElement: { dataset: {} }, createElement: () => ({}), head: { appendChild: () => undefined } },
  });
  return { app: child.MatrixOS, frame, post, unload: () => listeners.get("pagehide")!(), detach: () => { source = window; } };
}
const open = (path = "matrix-app:term") => render(createElement(Fragment, null,
  createElement(AppViewer, { path, sessionId: "session-1" }), createElement(AppPermissionPromptHost)));
const allow = async () => { fireEvent.click(await screen.findByRole("button", { name: "Allow" })); await settle(); };
const sent = () => kernel.send.mock.calls.map(([message]) => message as unknown);
const message = (text: string) => ({ type: "message", text, sessionId: "session-1" });

describe("generate() and navigate()", () => {
  it("send nothing until kernel.submit is accepted, then the exact text as before", async () => {
    open();
    const { app } = await load();
    expect(app.generate("Read my notes")).toBeUndefined();
    const dialog = await screen.findByRole("dialog", { name: "Allow My Terminal?" });
    expect(dialog.textContent).toContain("Start agent tasks");
    expect(sent()).toEqual([]);
    await allow();
    expect(sent()).toEqual([message("[App: term] Read my notes")]);
    expect(app.navigate("/inbox", "unread")).toBeUndefined();
    expect(app.navigate("/home")).toBeUndefined();
    await settle();
    expect(sent().slice(1)).toEqual([message("[App: term] Navigate to /inbox: unread"), message("[App: term] Navigate to /home")]);
    const calls = gateway.calls().map(({ input }) => input.context);
    expect(calls).toEqual(["[App: term] Read my notes", "[App: term] Read my notes", "[App: term] Navigate to /inbox: unread", "[App: term] Navigate to /home"]);
  });

  it.each<[string, () => void]>([
    ["the owner refuses", () => undefined],
    ["the gateway refuses the app", () => { gateway.onCall = () => appOsFailure("denied"); }],
    ["the gateway is busy", () => { gateway.onCall = () => appOsFailure("busy"); }],
    ["the gateway has no such route", () => { gateway.onCall = () => new Response(null, { status: 404 }); }],
    ["the reply does not say accepted", () => { gateway.onCall = () => ({ ok: true, result: {} }); }],
  ])("send nothing when %s", async (name, arrange) => {
    arrange();
    open();
    const { app } = await load();
    app.generate("go");
    app.navigate("/x");
    if (name === "the owner refuses") fireEvent.click(await screen.findByRole("button", { name: "Don't allow" }));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(gateway.operations()).toEqual(["kernel.submit", "kernel.submit"]);
    expect(sent()).toEqual([]);
  });

  it("refuse text over the task limit without asking", async () => {
    gateway.held.add("agents.run");
    open();
    (await load()).app.generate("x".repeat(32_000));
    await settle();
    expect(gateway.operations()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it("send nothing when the document goes away while the prompt is open, and the next document asks for itself", async () => {
    open();
    const before = await load();
    before.app.generate("old document");
    const button = await screen.findByRole("button", { name: "Allow" });
    act(() => before.unload());
    expect(screen.queryByRole("dialog")).toBeNull();
    const after = await load();
    const waiting = after.app.os.call("permissions.request", { scope: "agents.run" }).catch((error: Error) => error.message);
    fireEvent.click(button);
    await settle();
    expect(gateway.held.size).toBe(0);
    expect(gateway.paths("/api/app-grants")).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "Don't allow" }));
    expect(await waiting).toBe(APP_OS_ERROR_MESSAGES.denied);
    expect(sent()).toEqual([]);
  });

  it("send nothing when the window closes or shows another app while the task is being checked", async () => {
    gateway.held.add("agents.run");
    let accept!: () => void;
    gateway.onCall = () => new Promise((resolve) => { accept = () => resolve({ ok: true, result: { accepted: true } }); });
    const view = open();
    (await load()).app.generate("late");
    await settle();
    view.rerender(createElement(Fragment, null, createElement(AppViewer, { path: "matrix-app:notes", sessionId: "session-1" })));
    accept();
    await settle();
    (await load("matrix-app:notes")).app.generate("late too");
    await settle();
    view.unmount();
    accept();
    await settle();
    expect(sent()).toEqual([]);
  });

  it("ignore a page that did not get the injected document key, another frame, and another app's name", async () => {
    gateway.held.add("agents.run");
    open();
    const { frame, post, app, detach } = await load();
    const payload = { context: "spoofed" };
    const key = /key: "([^"]+)"/.exec(frame.srcdoc)![1]!;
    post({ type: "os:generate", app: "term", payload });
    post({ type: "os:generate", app: "term", payload, documentKey: "", documentId: "d" });
    post({ type: "os:generate", app: "notes", payload, documentKey: key, documentId: "d" });
    const call = { type: "os:app-os", app: "term", documentKey: key, documentId: "d", payload: { kind: "call", operation: "terminal.tabs.list", input: {} } };
    const channels = Array.from({ length: 5 }, () => new MessageChannel());
    post({ ...call, documentKey: "guess" }, [channels[0]!.port2]);
    post({ ...call, app: "notes" }, [channels[1]!.port2]);
    post(call, [channels[2]!.port2], { source: window });
    post(call, [channels[3]!.port2], { origin: "https://elsewhere.test" });
    detach();
    app.generate("from elsewhere");
    await settle();
    expect(gateway.operations()).toEqual([]);
    // The same call from the app's own document is served, so the refusals above are not a broken fixture.
    post(call, [channels[4]!.port2], { source: frame.contentWindow! });
    await waitFor(() => expect(gateway.operations()).toEqual(["terminal.tabs.list"]));
    for (const channel of channels) channel.port1.close();
    expect(sent()).toEqual([]);
  });
});

// The window notes which installation it loads, so a replaced app cannot use its successor's approvals.
describe("an app window and its installation", () => {
  const steps = () => gateway.requests.flatMap(({ path, body }) => /^\/apps\/\w+\/$/.test(path) ? ["document"]
    : (body as { operation?: string } | undefined)?.operation === "os.describe" ? ["describe"] : []);
  const code = (work: Promise<unknown>) => work.then(() => "ok", (error: { code?: string }) => error.code);

  it("reads it before every load of the document, on each way to reload", async () => {
    let answer!: () => void;
    gateway.onDescribe = () => new Promise((resolve) => { answer = () => { gateway.onDescribe = null; resolve(gateway.describe()); }; });
    const view = open();
    await settle();
    expect(steps()).toEqual(["describe"]);
    answer();
    const first = await load();
    expect(steps()).toEqual(["describe", "document"]);
    first.post({ type: "matrix-os:session-expired", slug: "term" });
    await waitFor(() => expect(steps()).toEqual(["describe", "document", "describe", "document"]));
    act(() => files.changed("matrix-app:term", "change"));
    await waitFor(() => expect(steps().slice(4)).toEqual(["describe", "document"]));
    let signIn!: () => void;
    vi.mocked(openAppSession).mockReturnValueOnce(new Promise((resolve) => { signIn = () => resolve({ expiresAt: 0 }); }));
    view.rerender(createElement(AppViewer, { path: "matrix-app:notes" }));
    await settle();
    expect(steps().slice(6)).toEqual(["describe"]);
    signIn();
    await load("matrix-app:notes");
    expect(steps().slice(6)).toEqual(["describe", "document"]);
  });

  it("loads the app after 15 s without an answer, refuses its calls, and loads it again once the installation can be read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      gateway.onDescribe = () => new Promise(() => undefined);
      open();
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(steps()).toEqual(["describe"]);
      await act(() => vi.advanceTimersByTimeAsync(1_100));
    } finally { vi.useRealTimers(); }
    const first = await load();
    gateway.onDescribe = null;
    expect(await code(first.app.terminal.tabs.list())).toBe("unavailable");
    first.app.generate("go");
    await first.app.files.mkdir("notes");
    expect(gateway.operations()).toEqual([]);
    expect(gateway.paths("/api/bridge/files")[0]!.body).toEqual({ app: "term", input: { kind: "files.mkdir", path: "notes" } });
    expect(sent()).toEqual([]);
    // The call read the installation again, and the viewer loads a document that has it.
    await waitFor(() => expect(frameOf("matrix-app:term").srcdoc).not.toBe(first.frame.srcdoc));
    const { app } = await load();
    expect(await app.terminal.tabs.list()).toEqual({ workspaces: [] });
    expect(gateway.operations()).toEqual(["terminal.tabs.list"]);
  });

  it("refuses calls, streams, tasks and app writes of a replaced app, and serves the reloaded one", async () => {
    const powers = ["apps.write", "agents.run", "terminal.control"] as const;
    for (const scope of powers) gateway.held.add(scope);
    open();
    const old = await load();
    const reasons: string[] = [];
    await old.app.files.mkdir("apps/other");
    await old.app.os.subscribe("terminal.events", {}, { onClose: (reason) => reasons.push(reason) });
    gateway.replace();
    // Whatever the owner allows the new app is not for this window.
    for (const scope of powers) gateway.held.add(scope);
    await settle();
    expect(reasons).toEqual(["conflict"]);
    expect(await code(old.app.terminal.tabs.list())).toBe("conflict");
    expect(await code(old.app.os.subscribe("terminal.events", {}, {}))).toBe("conflict");
    expect(await code(old.app.files.mkdir("apps/other"))).toBe("forbidden");
    old.app.generate("old");
    await settle();
    expect(sent()).toEqual([]);
    old.post({ type: "matrix-os:session-expired", slug: "term" });
    await waitFor(() => expect(frameOf("matrix-app:term").srcdoc).not.toBe(old.frame.srcdoc));
    const { app } = await load();
    expect(await app.terminal.tabs.list()).toEqual({ workspaces: [] });
    await app.files.mkdir("apps/other");
    app.generate("new");
    await waitFor(() => expect(sent()).toEqual([message("[App: term] new")]));
  });

  // The gateway's own resolvers: one picks the HTML by slug, the other the app that approvals belong to.
  it("uses the approvals of the app whose HTML it shows, also for a saved window with a nested path", async () => {
    const home = await createHome();
    try {
      await installApp(home, "old-chess", { dir: "games/chess" });
      await installApp(home, "chess", { dir: "tools/board" });
      const path = "apps/games/chess/index.html";
      gateway.name = "Board";
      render(createElement(Fragment, null, createElement(AppViewer, { path, sessionId: "session-1" }), createElement(AppPermissionPromptHost)));
      const { app } = await load(path);
      const call = app.os.call("permissions.request", { scope: "apps.write" });
      expect(await screen.findByRole("dialog", { name: "Allow Board?" })).toBeTruthy();
      await allow();
      await call;
      await app.os.subscribe("terminal.events", {}, {});
      await app.files.mkdir("apps/other");
      const named = [...gateway.requests.flatMap(({ body, path: to }) => /app-os|app-grants|bridge\/files/.test(to) ? [(body as { app: string }).app] : []),
        gateway.sockets[0]!.url.searchParams.get("app")!];
      const shown = await resolveAppBySlug(join(home, "apps"), gateway.requests.find(({ path: to }) => to.startsWith("/apps/"))!.path.split("/")[2]!);
      expect(shown).toMatchObject({ ok: true, entry: { relativePath: "tools/board" } });
      expect(named.length).toBeGreaterThanOrEqual(6);
      for (const name of new Set(named)) expect((await describeInstalledApp(home, name))?.app.identity, name).toBe("tools/board");
    } finally { await removeHome(home); }
  });

  it("gives a file request only the installation of the document that sent it", async () => {
    open();
    const { post, frame } = await load();
    const payload = { url: "/api/bridge/files", init: { method: "POST", body: '{"kind":"files.mkdir","path":"notes"}' } };
    const ports = Array.from({ length: 3 }, () => new MessageChannel());
    const key = /key: "([^"]+)"/.exec(frame.srcdoc)![1]!;
    post({ type: "os:bridge-fetch", app: "term", payload }, [ports[0]!.port2]);
    post({ type: "os:bridge-fetch", app: "term", payload, documentKey: "guess" }, [ports[1]!.port2]);
    post({ type: "os:bridge-fetch", app: "term", payload, documentKey: key }, [ports[2]!.port2]);
    await waitFor(() => expect(gateway.paths("/api/bridge/files")).toHaveLength(3));
    expect(gateway.paths("/api/bridge/files").map(({ body }) => (body as { installation?: string }).installation)).toEqual([undefined, undefined, gateway.installation]);
    for (const { port1 } of ports) port1.close();
  });

  it("gives a page that reloads itself a fresh frame when the app was replaced, and only then", async () => {
    open();
    const first = await load();
    await first.app.terminal.tabs.list();
    first.unload();
    const same = await load();
    await same.app.terminal.tabs.list();
    await settle();
    expect(frameOf("matrix-app:term")).toBe(first.frame);
    gateway.replace();
    same.unload();
    expect(await code((await load()).app.terminal.tabs.list())).toBe("conflict");
    await waitFor(() => expect(frameOf("matrix-app:term").srcdoc).not.toBe(first.frame.srcdoc));
    expect(frameOf("matrix-app:term")).not.toBe(first.frame);
    expect(await (await load()).app.terminal.tabs.list()).toEqual({ workspaces: [] });
  });

  it("serves the shown document while later loads fail to arrive, and answers one whose key is gone", async () => {
    const view = open();
    const shown = await load();
    await shown.app.terminal.tabs.list();
    const reply = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).includes("/apps/term/") ? new Promise(() => undefined) : reply(input, init));
    for (let reload = 0; reload < 6; reload++) { act(() => files.changed("matrix-app:term", "change")); await settle(); }
    const waiting = await load();
    expect(await waiting.app.terminal.tabs.list()).toEqual({ workspaces: [] });
    // The same app under another path keeps its document.
    view.rerender(createElement(AppViewer, { path: "apps/term", sessionId: "session-1" }));
    expect(await (await load("apps/term")).app.terminal.tabs.list()).toEqual({ workspaces: [] });
    view.rerender(createElement(AppViewer, { path: "matrix-app:notes", sessionId: "session-1" }));
    await settle();
    const late = (payload: unknown) => new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.on("message", (data) => { channel.port1.close(); resolve(data); });
      waiting.post({ type: "os:app-os", app: "term", documentKey: /key: "([^"]+)"/.exec(shown.frame.srcdoc)?.[1] ?? "gone", documentId: "d", payload },
        [channel.port2], { source: frameOf("matrix-app:notes").contentWindow! });
    });
    expect(await late({ kind: "call", operation: "terminal.tabs.list", input: {} })).toEqual(appOsFailure("unavailable"));
    expect(await late({ kind: "open", operation: "terminal.events", input: {} })).toEqual({ type: "error", error: appOsFailure("unavailable").error });
  });

  it("does not reload the next app when the check of the previous one ends late", async () => {
    const view = open();
    const first = await load();
    await first.app.terminal.tabs.list();
    first.unload();
    let late!: () => void;
    gateway.onDescribe = () => new Promise((resolve) => { gateway.onDescribe = null; late = () => resolve(gateway.describe()); });
    await (await load()).app.terminal.tabs.list();
    gateway.replace();
    view.rerender(createElement(AppViewer, { path: "matrix-app:notes", sessionId: "session-1" }));
    const { frame } = await load("matrix-app:notes");
    late();
    await settle();
    expect(frameOf("matrix-app:notes")).toBe(frame);
  });

  it("keeps the fresh frame when the check of an earlier document ends late", async () => {
    open();
    const first = await load();
    await first.app.terminal.tabs.list();
    first.unload();
    let late!: () => void;
    gateway.onDescribe = () => new Promise((resolve) => { gateway.onDescribe = null; late = () => resolve(gateway.describe()); });
    const second = await load();
    await second.app.terminal.tabs.list();
    gateway.replace();
    second.post({ type: "matrix-os:session-expired", slug: "term" });
    await waitFor(() => expect(frameOf("matrix-app:term").srcdoc).not.toBe(first.frame.srcdoc));
    const fresh = await load();
    await fresh.app.terminal.tabs.list();
    late();
    await settle();
    expect(frameOf("matrix-app:term")).toBe(fresh.frame);
  });
});

describe("MatrixOS.os in an app window", () => {
  it("starts nothing for a document that said goodbye, and serves the page it reloads into", async () => {
    gateway.held.add("agents.run");
    open();
    const first = await load();
    await first.app.terminal.tabs.list();
    first.unload();
    const before = gateway.operations().length;
    first.app.generate("late");
    expect(await first.app.terminal.tabs.list().catch((error: { code: string }) => error.code)).toBe("unavailable");
    const second = await load();
    expect(await second.app.terminal.tabs.list()).toEqual({ workspaces: [] });
    // The page that reloaded without a goodbye is gone too, and its late message ends nothing of the next one.
    const third = await load();
    await third.app.terminal.tabs.list();
    second.app.generate("late too");
    await third.app.os.subscribe("terminal.events", {}, {});
    second.app.generate("late again");
    // A page that never used the API before its goodbye.
    const silent = await load();
    silent.unload();
    silent.app.generate("late at last");
    await settle();
    expect(gateway.operations().slice(before)).toEqual(["terminal.tabs.list", "terminal.tabs.list"]);
    expect(gateway.sockets.map(({ readyState }) => readyState)).toEqual([1]);
    expect(sent()).toEqual([]);
  });

  it("confirms what it reads, so a long stream stays open", async () => {
    gateway.held.add("terminal.control");
    open();
    const { app } = await load();
    const got = { events: 0, closed: [] as string[] };
    const ref = { workspaceId: `tws_${"a".repeat(32)}` as const, tabId: `tt_${"b".repeat(32)}` as const };
    await app.os.subscribe("terminal.tab.attach", { ref, mode: "observe", cols: 80, rows: 24 },
      { onEvent: () => { got.events++; }, onClose: (reason) => { got.closed.push(reason); } });
    const [socket] = gateway.sockets;
    for (let seq = 1; seq <= 40; seq++) {
      socket!.push({ type: "event", id: socket!.open[0]!, event: { type: "output", seq, data: "x".repeat(60_000) } });
      await waitFor(() => expect(got.events).toBe(seq), { interval: 1 });
    }
    expect(got.closed).toEqual([]);
  });

  it("works on a plain HTTP origin, where the browser has no randomUUID", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => webcrypto.getRandomValues(bytes) });
    open();
    expect(await (await load()).app.terminal.tabs.list()).toEqual({ workspaces: [] });
  });

  it("never shows the app an installation, in a reply or a stream error", async () => {
    const installation = gateway.installation;
    open();
    const { frame, post } = await load();
    const key = /key: "([^"]+)"/.exec(frame.srcdoc)![1]!;
    const ask = (payload: unknown) => new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.on("message", (data) => { port1.close(); resolve(data); });
      post({ type: "os:app-os", app: "term", documentKey: key, documentId: "d", payload }, [port2], { source: frame.contentWindow! });
    });
    const attach = { ref: { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` }, mode: "control", cols: 80, rows: 24 };
    // The gateway still refuses after the approval, so the challenge itself travels on.
    gateway.keepGrants = false;
    const error = (scope: string) => ({ code: "approval_required", message: APP_OS_ERROR_MESSAGES.approval_required, scope });
    expect(JSON.stringify(await ask({ kind: "describe" }))).toMatch(/^(?!.*installation).*available/);
    const call = ask({ kind: "call", operation: "permissions.request", input: { scope: "apps.write" } });
    await allow();
    expect(await call).toEqual({ ok: false, error: error("apps.write") });
    const stream = ask({ kind: "open", operation: "terminal.tab.attach", input: attach });
    await allow();
    expect(await stream).toEqual({ type: "error", error: error("terminal.control") });
    expect(gateway.paths("/api/app-grants").map(({ body }) => (body as { installation: string }).installation)).toEqual([installation, installation]);
  });

  it("refuses the host's own operations from a page that skips the client", async () => {
    gateway.held.add("agents.run");
    open();
    const { frame, post } = await load();
    const key = /key: "([^"]+)"/.exec(frame.srcdoc)![1]!;
    for (const operation of ["kernel.submit", "os.describe", "os.anything", "not a name"]) for (const kind of ["call", "open"]) {
      const { port1, port2 } = new MessageChannel();
      const answer = new Promise((resolve) => { port1.on("message", (data) => { port1.close(); resolve(data); }); });
      post({ type: "os:app-os", app: "term", documentKey: key, documentId: "d", payload: { kind, operation, input: { context: "x" } } }, [port2], { source: frame.contentWindow! });
      // A stream waits for a stream frame, and would never settle on the reply of a call.
      const { error } = appOsFailure("invalid_request");
      expect(await answer, `${kind} ${operation}`).toEqual(kind === "open" ? { type: "error", error } : { ok: false, error });
    }
    expect(gateway.operations()).toEqual([]);
  });

  it("does not ask again after the app reloads itself, only after it is reopened", async () => {
    const view = open();
    const submitted = async (count: number) => { await waitFor(() => expect(gateway.operations()).toHaveLength(count)); await settle(); };
    const first = await load();
    first.app.generate("one");
    fireEvent.click(await screen.findByRole("button", { name: "Don't allow" }));
    await settle();
    first.unload();
    const second = await load();
    second.app.generate("two");
    await submitted(2);
    // An app can also ask the viewer for a fresh frame.
    second.post({ type: "matrix-os:session-expired", slug: "term" });
    await waitFor(() => expect(frameOf("matrix-app:term")).not.toBe(second.frame));
    // The new frame shows the previous HTML until its own is there.
    await waitFor(() => expect(frameOf("matrix-app:term").srcdoc).not.toBe(second.frame.srcdoc));
    (await load()).app.generate("three");
    await submitted(3);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(gateway.operations()).toEqual(["kernel.submit", "kernel.submit", "kernel.submit"]);
    const refuse = async () => { fireEvent.click(await screen.findByRole("button", { name: "Don't allow" })); await settle(); };
    const show = (path: string) => view.rerender(createElement(Fragment, null,
      createElement(AppViewer, { path, sessionId: "session-1" }), createElement(AppPermissionPromptHost)));
    show("matrix-app:notes");
    await load("matrix-app:notes");
    show("matrix-app:term");
    (await load()).app.generate("four");
    await refuse();
    view.unmount();
    open();
    (await load()).app.generate("five");
    await refuse();
    expect(sent()).toEqual([]);
  });

  it("lists and attaches through MessagePorts, and ends streams when the document reloads", async () => {
    open();
    const { app, unload } = await load();
    expect(await app.terminal.tabs.list()).toEqual({ workspaces: [] });
    const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
    const events: unknown[] = [];
    const attaching = app.terminal.tab.attach({ ref, mode: "control", cols: 80, rows: 24 }, { onEvent: (event) => events.push(event) });
    await allow();
    const tab = await attaching;
    const [socket] = gateway.sockets;
    expect(socket!.url.searchParams.get("app")).toBe("term");
    socket!.push({ type: "event", id: socket!.open[0]!, event: { type: "output", seq: 1, data: "ok" } });
    tab.send({ type: "input", data: "ls\r" });
    await settle();
    expect(JSON.parse(JSON.stringify(events))).toEqual([{ type: "output", seq: 1, data: "ok" }]);
    expect(socket!.frames.at(-1)).toMatchObject({ type: "data", frame: { type: "input", data: "ls\r" } });
    unload();
    expect(socket!.readyState).toBe(3);
  });

  it("closes the socket when the window closes", async () => {
    const view = open();
    const { app } = await load();
    const reasons: string[] = [];
    await app.os.subscribe("terminal.events", {}, { onClose: (reason) => reasons.push(reason) });
    view.unmount();
    expect(gateway.sockets[0]!.readyState).toBe(3);
    await settle();
    expect(reasons).toEqual(["closed"]);
  });

  it("survives a malformed gateway frame and reports each refusal by code", async () => {
    open();
    const { app } = await load();
    const reasons: string[] = [];
    await app.os.subscribe("terminal.events", {}, { onClose: (reason) => reasons.push(reason) });
    gateway.sockets[0]!.raw("{{");
    await settle();
    expect(reasons).toEqual(["unavailable"]);
    await app.os.subscribe("terminal.events", {}, {});
    expect(gateway.sockets).toHaveLength(2);
    await expect(app.os.subscribe("terminal.nope" as "terminal.events", {}, {})).rejects.toMatchObject({ code: "not_found" });
    gateway.onCall = () => appOsFailure("undeclared");
    await expect(app.terminal.tabs.list()).rejects.toMatchObject({ code: "undeclared" });
  });

  it("shows one prompt for two windows of one app, and both continue", async () => {
    render(createElement(Fragment, null, createElement(AppViewer, { path: "matrix-app:term", sessionId: "session-1" }),
      createElement(AppViewer, { path: "matrix-app:term", sessionId: "session-1" }), createElement(AppPermissionPromptHost)));
    const [one, two] = [await load("matrix-app:term", 0), await load("matrix-app:term", 1)];
    one.app.generate("first");
    two.app.generate("second");
    await allow();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent()).toEqual([message("[App: term] first"), message("[App: term] second")]);
    expect(gateway.paths("/api/app-grants")).toHaveLength(1);
  });

  it("shows the name the gateway describes, and no prompt without one", async () => {
    gateway.name = "Notes";
    open();
    (await load()).app.generate("go");
    expect(await screen.findByRole("dialog", { name: "Allow Notes?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
    await settle();
    cleanup();
    gateway.name = undefined;
    open();
    (await load()).app.generate("go");
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent()).toEqual([]);
  });

  it("is never given to a shared app viewer", () => {
    for (const readOnly of [true, false]) {
      const script = /<script>([^]*)<\/script>/.exec(collaborativeAppBridgeBootstrap({ readOnly }))![1]!;
      expect(script).toContain("window.MatrixOS");
      const child = { MatrixOS: undefined as Record<string, unknown> | undefined };
      runInNewContext(script, {
        window: child, parent: { postMessage: () => undefined }, addEventListener: () => undefined, crypto, location: { origin: "x" },
        document: { getElementById: () => ({ textContent: "{}" }) }, setTimeout, clearTimeout, Map, Set, Promise,
      });
      expect(child.MatrixOS).toHaveProperty("collaboration");
      expect(child.MatrixOS).not.toHaveProperty("os");
      expect(child.MatrixOS).not.toHaveProperty("terminal");
    }
  });
});
