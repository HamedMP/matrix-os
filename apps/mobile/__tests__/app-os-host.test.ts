import { randomFillSync } from "node:crypto";
import { createContext, runInContext, type Context } from "node:vm";
import { TextDecoder } from "node:util";
import {
  APP_GRANTS_PATH, APP_OS_CALL_PATH, AppOsCallRequestSchema, AppOsClientFrameSchema, AppOsGrantRequestSchema, APP_OS_ERROR_MESSAGES,
  APP_OS_HOST_TIMEOUT_MS, APP_OS_SOCKET_IDLE_MS, MAX_APP_OS_CALL_INPUT_BYTES, MAX_APP_OS_SEND_BYTES, MAX_APP_OS_SNAPSHOT_CHUNK_BYTES,
  appOsFailure,
} from "@matrix-os/contracts/app-os";
import { buildMobileAppBridgeScript, createMobileAppCapabilityBroker } from "../lib/app-capability-bridge";
import { createAppOsApprovals } from "../lib/app-os-approvals";
import { createMobileAppOsHost } from "../lib/app-os-host";

const randomValues = jest.fn((bytes: Uint8Array) => randomFillSync(bytes));

const runtimeUrl = "https://app.matrix-os.com/vm/fixture/apps/notes/?session=fixture";
const installation = "c".repeat(64);
const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
const attach = { ref, mode: "control", cols: 80, rows: 24 };
const challenge = appOsFailure("approval_required", "terminal.control", installation);
const list = { workspaces: [] };
const settle = async () => { for (let index = 0; index < 12; index++) await new Promise((resolve) => setImmediate(resolve)); };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

class FakeSocket {
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  failure: Error | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send(text: string) { if (this.failure) throw this.failure; this.sent.push(AppOsClientFrameSchema.parse(JSON.parse(text))); }
  close() { this.closed = true; this.onclose?.(); }
  receive(frame: unknown) { this.onmessage?.({ data: typeof frame === "string" ? frame : JSON.stringify(frame) }); }
  opens() { return this.sent.filter((frame) => frame.type === "open"); }
}

const keyScripts = (scripts: string[]) => scripts.filter((script) => script.includes("__matrixAppOsKey"));
const keyFrom = (script: string | undefined) => /"key":"([a-f0-9]{32})"/.exec(script ?? "")?.[1];

let cleanup: Array<() => void> = [];
type Reply = (body: Record<string, unknown>, path: string) => Response | Promise<Response>;
function launch(reply: Reply = () => json({ ok: true, result: list }), loaded: string | null = installation, platform?: string, name: string | undefined = "Verified Notes") {
  const sockets: FakeSocket[] = [];
  const scripts: string[] = [];
  const answers: Array<(allowed: boolean) => void> = [];
  const ask = jest.fn((_request: { name: string; scope: string }) => new Promise<boolean>((resolve) => { answers.push(resolve); }));
  const approvals = createAppOsApprovals({ ask });
  const bridgeRequest = jest.fn(async () => json({}));
  const request = jest.fn(async (path: string, init: RequestInit) => reply(
    (path === APP_GRANTS_PATH ? AppOsGrantRequestSchema : AppOsCallRequestSchema).parse(JSON.parse(init.body as string)), path,
  ));
  const connection = {
    computer: "https://app.matrix-os.com/vm/fixture", name: name || undefined,
    // As the real one: the last thing before a request leaves the phone.
    request: async (path: string, init: RequestInit, beforeSend?: () => Promise<void>) => { await beforeSend?.(); return request(path, init); },
    openSocket: jest.fn(async (_app: string, _installation: string, _signal: AbortSignal) => {
      const socket = new FakeSocket();
      sockets.push(socket);
      setImmediate(() => socket.receive({ type: "ready" }));
      return socket as unknown as WebSocket;
    }),
  };
  let context: Context;
  let delivering = true;
  let undelivered: string[] = [];
  const broker = createMobileAppCapabilityBroker({
    app: "notes", runtimeUrl, launchId: "launch", platform, request: bridgeRequest,
    reply: (script) => { scripts.push(script); if (delivering) runInContext(script, context); else undelivered.push(script); },
    appOs: {
      randomValues,
      createHost: (present) => createMobileAppOsHost({ app: "notes", installation: loaded ?? undefined, launch: "launch", connection: () => connection, approvals, present }),
    },
  });
  const posted: string[] = [];
  const listeners: Record<string, () => void> = {};
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  function load() {
    context = createContext({
      // The page client hands a stream over one task later. `settle()` covers that task, also under fake timers.
      setTimeout: (run: () => void, ms: number) => {
        if (ms === 0) return setImmediate(run);
        const timer = setTimeout(run, ms); timers.push(timer); return timer;
      }, clearTimeout, console, events: [] as unknown[],
      window: {
        top: null, addEventListener: (name: string, listener: () => void) => { listeners[name] = listener; },
        ReactNativeWebView: { postMessage: (data: string) => { posted.push(data); setImmediate(() => void broker.receive(data, runtimeUrl)); } },
      },
    });
    runInContext(buildMobileAppBridgeScript("notes", "launch"), context);
  }
  load();
  cleanup.push(() => { broker.dispose(); timers.forEach(clearTimeout); answers.forEach((answer) => answer(false)); });
  const run = (code: string) => runInContext(`(function(){var MatrixOS=window.MatrixOS;return ${code};})()`, context);
  const subscribe = () => run(`MatrixOS.terminal.tab.attach(${JSON.stringify(attach)},{onEvent:function(e){events.push(e)},onClose:function(r){events.push("closed:"+r)}})`) as Promise<{ send(frame: unknown): void; close(): void }>;
  /** Opens one accepted stream. */
  async function open() {
    const pending = subscribe();
    await settle();
    const socket = sockets.at(-1)!;
    const id = socket.opens().at(-1)!.id as string;
    socket.receive({ type: "opened", id });
    return { stream: await pending, socket, id };
  }
  const calls = (path: string) => request.mock.calls.filter(([target]) => target === path).map(([, init]) => JSON.parse(init.body as string));
  return {
    answers, ask, bridgeRequest, broker, calls, connection, listeners, load, open, posted, request, run, scripts, sockets, subscribe,
    /** What the bridge puts on every App OS message of the current document. */
    identity: () => ({ documentId: JSON.parse(posted.filter((data) => data.includes("matrix:app-ready")).at(-1)!).documentId as string, key: keyFrom(keyScripts(scripts).at(-1)) }),
    events: () => JSON.parse(JSON.stringify((context as unknown as { events: unknown[] }).events)) as unknown[],
    stall: () => { delivering = false; },
    /** Another page is current, and its bridge never announced itself. */
    leave: () => { context = createContext({ window: {} }); },
    resume: () => { delivering = true; for (const script of undelivered.splice(0)) runInContext(script, context); },
  };
}

beforeEach(() => {
  Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: TextDecoder });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { for (const step of cleanup) step(); cleanup = []; jest.useRealTimers(); jest.restoreAllMocks(); });

describe("calls", () => {
  it("sends the call route exactly the app, operation, input and installation, and returns the result", async () => {
    const app = launch();
    await expect(app.run("MatrixOS.terminal.tabs.list()")).resolves.toEqual(list);
    expect(app.calls(APP_OS_CALL_PATH)).toEqual([{ app: "notes", operation: "terminal.tabs.list", input: {}, installation }]);
    expect(app.connection.openSocket).not.toHaveBeenCalled();
  });

  it("describes operations, and reports them unavailable from an older computer", async () => {
    const app = launch((body) => body.operation === "os.describe"
      ? json({ ok: true, result: { version: 1, operations: [{ name: "terminal.tabs.list", state: "available" }], installation } }) : json({}, 500));
    const described = await app.run("MatrixOS.os.describe()");
    expect(described.operations).toContainEqual({ name: "terminal.tabs.list", state: "available" });
    expect(app.calls(APP_OS_CALL_PATH)).toEqual([{ app: "notes", operation: "os.describe", input: {}, installation }]);
    expect(app.scripts.join("")).not.toContain("installation");
    const old = await launch(() => json({}, 404)).run("MatrixOS.os.describe()");
    expect(old.operations.every((entry: { state: string }) => entry.state === "unavailable")).toBe(true);
  });

  it.each([[401, "unavailable"], [403, "unavailable"], [413, "too_large"]])("maps transport refusal %s to %s", async (status, code) => {
    await expect(launch(() => json({ error: "private" }, status)).run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code });
  });

  it.each([{ result: "raw" }, { ok: true }])("refuses %j, which is not an App OS reply", async (reply) => {
    await expect(launch(() => json(reply)).run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("ends a call after the host deadline", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    // Jest does not fake the platform's own timeout signal.
    jest.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const pending = launch(() => new Promise<Response>(() => {})).run("MatrixOS.terminal.tabs.list()");
    const outcome = expect(pending).rejects.toMatchObject({ code: "unavailable" });
    await settle();
    jest.advanceTimersByTime(APP_OS_HOST_TIMEOUT_MS);
    await outcome;
  });

  it("splits a large reply into bounded scripts", async () => {
    const text = "é<\u2028\"".repeat(100_000);
    const app = launch(() => json({ ok: true, result: { text } }));
    await expect(app.run("MatrixOS.terminal.tabs.list()")).resolves.toEqual({ text });
    expect(app.scripts.length).toBeGreaterThan(5);
    expect(Math.max(...app.scripts.map((script) => script.length))).toBeLessThan(512 * 1024);
    expect(app.scripts.some((script) => /[<\u2028]/.test(script))).toBe(false);
  });

  it("admits sixteen calls at once and answers the next as busy", async () => {
    const app = launch(() => new Promise<Response>(() => {}));
    for (let index = 0; index < 16; index++) void app.run("MatrixOS.terminal.tabs.list()");
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "busy" });
    expect(app.request).toHaveBeenCalledTimes(16);
  });
});

describe("approval", () => {
  const untilGranted = () => {
    let granted = false;
    return (_body: Record<string, unknown>, path: string) => {
      if (path === APP_GRANTS_PATH) { granted = true; return json({ ok: true, result: null }); }
      return granted ? json({ ok: true, result: list }) : json(challenge);
    };
  };

  it("asks with the verified name, returns the installation unchanged, and retries once", async () => {
    const app = launch(untilGranted());
    const pending = app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    expect(app.ask).toHaveBeenCalledWith(expect.objectContaining({ name: "Verified Notes", scope: "terminal.control" }));
    app.answers[0](true);
    await expect(pending).resolves.toEqual(list);
    expect(app.calls(APP_GRANTS_PATH)).toEqual([{ app: "notes", scope: "terminal.control", installation }]);
    expect(app.calls(APP_OS_CALL_PATH)).toHaveLength(2);
    expect(app.scripts.join("")).not.toContain(installation);
  });

  it("asks nothing without a name", async () => {
    const app = launch(untilGranted(), installation, undefined, "");
    const pending = app.run("MatrixOS.terminal.tabs.list()").catch((error: unknown) => error);
    await settle();
    expect(app.ask).not.toHaveBeenCalled();
    await expect(pending).resolves.toMatchObject({ code: "unavailable" });
  });

  it("keeps the installation out of the page when the retry is challenged again", async () => {
    const app = launch((_body, path) => path === APP_GRANTS_PATH ? json({ ok: true, result: null }) : json(challenge));
    const pending = app.run("MatrixOS.terminal.tabs.list()").catch((error: unknown) => error);
    await settle();
    app.answers[0](true);
    expect(await pending).toMatchObject({ code: "approval_required", scope: "terminal.control" });
    expect(app.calls(APP_OS_CALL_PATH)).toHaveLength(2);
    expect(app.ask).toHaveBeenCalledTimes(1);
    expect(app.scripts.length).toBeGreaterThan(0);
    expect(app.scripts.join("")).not.toContain(installation);
    expect(app.scripts.join("")).not.toContain("installation");
  });

  it("returns denied without a grant or a retry", async () => {
    const app = launch(untilGranted());
    const pending = app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    app.answers[0](false);
    await expect(pending).rejects.toMatchObject({ code: "denied" });
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "denied" });
    expect(app.ask).toHaveBeenCalledTimes(1);
    expect(app.calls(APP_GRANTS_PATH)).toEqual([]);
  });

  it("asks for the power a permission request names and returns its result", async () => {
    let granted = false;
    const app = launch((_body, path) => {
      if (path === APP_GRANTS_PATH) { granted = true; return json({ ok: true, result: null }); }
      return granted ? json({ ok: true, result: { granted: true } }) : json(appOsFailure("approval_required", "apps.write", installation));
    });
    const pending = app.run('MatrixOS.os.call("permissions.request",{scope:"apps.write"})');
    await settle();
    expect(app.ask).toHaveBeenCalledWith(expect.objectContaining({ scope: "apps.write" }));
    app.answers[0](true);
    await expect(pending).resolves.toEqual({ granted: true });
    expect(app.calls(APP_GRANTS_PATH)).toEqual([{ app: "notes", scope: "apps.write", installation }]);
  });

  it("does not take a grant reply without a result as stored", async () => {
    const app = launch((_body, path) => json(path === APP_GRANTS_PATH ? { ok: true } : challenge));
    const pending = app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    app.answers[0](true);
    await expect(pending).rejects.toMatchObject({ code: "unavailable" });
    expect(app.calls(APP_OS_CALL_PATH)).toHaveLength(1);
  });

  it.each(["reload", "navigation", "unmount"])("sends no grant and no retry after %s", async (change) => {
    const app = launch(untilGranted());
    void app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    if (change === "reload") app.load();
    else if (change === "navigation") app.broker.resetDocument();
    else app.broker.dispose();
    await settle();
    app.answers[0](true);
    await settle();
    expect(app.request).toHaveBeenCalledTimes(1);
  });

  it("holds a grant while Android checks for the asking document, until that document answers", async () => {
    const app = launch(untilGranted(), installation, "android");
    const pending = app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    app.stall();
    for (let report = 0; report < 2; report++) app.broker.navigated(runtimeUrl);
    app.answers[0](true);
    await settle();
    expect(app.calls(APP_GRANTS_PATH)).toEqual([]);
    app.resume();
    await expect(pending).resolves.toEqual(list);
    expect(app.calls(APP_GRANTS_PATH)).toEqual([{ app: "notes", scope: "terminal.control", installation }]);
  });

  it("holds the retry when the check starts while the grant is stored", async () => {
    const reply = untilGranted();
    let stored!: () => void;
    const storing = new Promise<void>((resolve) => { stored = resolve; });
    const app = launch(async (body, path) => { if (path === APP_GRANTS_PATH) await storing; return reply(body, path); }, installation, "android");
    const pending = app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    app.answers[0](true);
    await settle();
    app.stall();
    app.broker.navigated(runtimeUrl);
    stored();
    await settle();
    expect(app.calls(APP_OS_CALL_PATH)).toHaveLength(1);
    app.resume();
    await expect(pending).resolves.toEqual(list);
  });

  it("drops a held grant, and the retry, when another document took the place of the asking one", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch(untilGranted(), installation, "android");
    void app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    app.leave();
    app.broker.navigated(runtimeUrl);
    app.answers[0](true);
    await settle();
    jest.advanceTimersByTime(3_000);
    await settle();
    expect(app.request).toHaveBeenCalledTimes(1);
  });

  it("asks for a refused stream and opens it again once", async () => {
    const app = launch(untilGranted());
    const pending = app.subscribe();
    await settle();
    const socket = app.sockets[0];
    socket.receive({ type: "error", id: socket.opens()[0].id, error: challenge.error });
    await settle();
    app.answers[0](true);
    await settle();
    expect(socket.opens()).toHaveLength(2);
    expect(socket.opens()[1]).toMatchObject({ operation: "terminal.tab.attach", input: attach });
    socket.receive({ type: "opened", id: socket.opens()[1].id });
    await expect(pending).resolves.toBeDefined();
    expect(app.calls(APP_GRANTS_PATH)).toEqual([{ app: "notes", scope: "terminal.control", installation }]);
  });
});

describe("the installation a document was loaded from", () => {
  const replacement = "e".repeat(64);
  const description = (name: string) => json({ ok: true, result: { version: 1, operations: [{ name: "terminal.tabs.list", state: "available" }], installation: name } });

  /** A gateway that serves one installation and refuses every other. */
  function gateway() {
    let installed = installation;
    const reply: Reply = (body) => {
      if (body.operation === "os.describe" && body.installation === undefined) return description(installed);
      if (body.installation !== installed) return json(appOsFailure("conflict"));
      return body.operation === "os.describe" ? description(installed) : json({ ok: true, result: list });
    };
    return { reply, replaceApp: () => { installed = replacement; } };
  }

  it("answers conflict for good once the app was replaced, without asking for the new installation", async () => {
    const { reply, replaceApp } = gateway();
    const app = launch(reply);
    await expect(app.run("MatrixOS.terminal.tabs.list()")).resolves.toEqual(list);
    replaceApp();
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "conflict" });
    }
    const described = await app.run("MatrixOS.os.describe()");
    expect(described.operations.every((entry: { state: string }) => entry.state === "unavailable")).toBe(true);
    await expect(app.subscribe()).rejects.toMatchObject({ code: "conflict" });
    expect(app.connection.openSocket).not.toHaveBeenCalled();
    // The second call, the description and the stream never left the phone.
    expect(app.calls(APP_OS_CALL_PATH).map((body) => body.installation)).toEqual([installation, installation]);
    expect(app.ask).not.toHaveBeenCalled();
    expect(app.scripts.join("")).not.toMatch(new RegExp(`installation|${installation}|${replacement}`));
  });

  it("reports nothing available when a description names another installation", async () => {
    const app = launch(() => description(replacement));
    const described = await app.run("MatrixOS.os.describe()");
    expect(described.operations.every((entry: { state: string }) => entry.state === "unavailable")).toBe(true);
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "conflict" });
    expect(app.request).toHaveBeenCalledTimes(1);
  });

  it("never prompts for a challenge that names another installation", async () => {
    const app = launch(() => json(appOsFailure("approval_required", "terminal.control", replacement)));
    const outcome = app.run("MatrixOS.terminal.tabs.list()").catch((error: unknown) => error);
    await settle();
    expect(app.ask).not.toHaveBeenCalled();
    expect(await outcome).toMatchObject({ code: "conflict" });
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "conflict" });
    expect(app.request).toHaveBeenCalledTimes(1);
  });

  it("uses nothing when the document was loaded without one", async () => {
    const app = launch(gateway().reply, null);
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "unavailable" });
    await expect(app.subscribe()).rejects.toMatchObject({ code: "unavailable" });
    expect(app.request).not.toHaveBeenCalled();
    expect(app.connection.openSocket).not.toHaveBeenCalled();
    const described = await app.run("MatrixOS.os.describe()");
    expect(described.operations.every((entry: { state: string }) => entry.state === "unavailable")).toBe(true);
    expect(app.scripts.join("")).not.toContain("installation");
  });

  it("still describes what an app without an installation is refused", async () => {
    const described = await launch(() => json({ ok: true, result: { version: 1, operations: [{ name: "terminal.tabs.list", state: "denied" }] } }), null).run("MatrixOS.os.describe()");
    expect(described.operations).toContainEqual({ name: "terminal.tabs.list", state: "denied" });
  });

  it("passes on a refused stream's conflict and never opens it again itself", async () => {
    const app = launch();
    const pending = app.subscribe().catch((error: unknown) => error);
    await settle();
    const socket = app.sockets[0];
    socket.receive({ type: "error", id: socket.opens()[0].id, error: { ...appOsFailure("conflict").error, installation: replacement } });
    expect(await pending).toMatchObject({ code: "conflict" });
    expect(socket.opens()).toHaveLength(1);
    expect(app.request).not.toHaveBeenCalled();
    expect(app.scripts.join("")).not.toMatch(new RegExp(`installation|${replacement}`));
  });

  it.each([
    ["closed", (id: string) => ({ type: "closed", id, reason: "conflict" })],
    ["error", (id: string) => ({ type: "error", id, error: { ...appOsFailure("conflict").error, installation: replacement } })],
  ])("ends every stream with conflict after one %s frame, and uses nothing again", async (_name, frame) => {
    const app = launch();
    const { socket, id } = await app.open();
    await app.open();
    const opening = app.subscribe().catch((error: unknown) => error);
    await settle();
    socket.receive(frame(id));
    expect(await opening).toMatchObject({ code: "conflict" });
    await settle();
    expect(app.events()).toEqual(["closed:conflict", "closed:conflict"]);
    expect(socket.closed).toBe(true);
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "conflict" });
    await expect(app.subscribe()).rejects.toMatchObject({ code: "conflict" });
    expect(app.sockets).toHaveLength(1);
    expect(app.request).not.toHaveBeenCalled();
    expect(app.scripts.join("")).not.toContain("installation");
  });

  it("ends running streams with conflict when a call or a description finds the app replaced", async () => {
    for (const code of ["MatrixOS.terminal.tabs.list()", "MatrixOS.os.describe()"]) {
      const { reply, replaceApp } = gateway();
      const app = launch(reply);
      const { socket } = await app.open();
      replaceApp();
      await app.run(code).catch((error: unknown) => error);
      await settle();
      expect(app.events()).toEqual(["closed:conflict"]);
      expect(socket.closed).toBe(true);
    }
  });

  it("withdraws an open prompt, and shows no other, once the app was replaced", async () => {
    const app = launch(() => json(challenge));
    const { socket, id } = await app.open();
    const asked = app.run("MatrixOS.terminal.tabs.list()").catch((error: unknown) => error);
    await settle();
    let late!: (response: Response) => void;
    app.request.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    const inFlight = app.run('MatrixOS.os.call("permissions.request",{scope:"apps.write"})').catch((error: unknown) => error);
    await settle();
    socket.receive({ type: "closed", id, reason: "conflict" });
    late(json(appOsFailure("approval_required", "apps.write", installation)));
    expect(await asked).toMatchObject({ code: "conflict" });
    expect(await inFlight).toMatchObject({ code: "conflict" });
    app.answers[0](true);
    await settle();
    expect(app.ask).toHaveBeenCalledTimes(1);
    expect(app.calls(APP_GRANTS_PATH)).toEqual([]);
  });

  it("takes a grant refused with conflict as a replaced app", async () => {
    const app = launch((_body, path) => json(path === APP_GRANTS_PATH ? appOsFailure("conflict") : challenge));
    const pending = app.run("MatrixOS.terminal.tabs.list()").catch((error: unknown) => error);
    await settle();
    app.answers[0](true);
    expect(await pending).toMatchObject({ code: "conflict" });
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "conflict" });
    expect(app.calls(APP_OS_CALL_PATH)).toHaveLength(1);
  });

  it("keeps working after a busy terminal, and after a reload once the app was replaced", async () => {
    const app = launch();
    const pending = app.subscribe().catch((error: unknown) => error);
    await settle();
    const socket = app.sockets[0];
    socket.receive({ type: "error", id: socket.opens()[0].id, error: appOsFailure("busy").error });
    expect(await pending).toMatchObject({ code: "busy" });
    const { id } = await app.open();
    socket.receive({ type: "closed", id, reason: "conflict" });
    await expect(app.run("MatrixOS.terminal.tabs.list()")).rejects.toMatchObject({ code: "conflict" });
    app.load();
    await settle();
    await expect(app.run("MatrixOS.terminal.tabs.list()")).resolves.toEqual(list);
  });
});

describe("page boundary", () => {
  it("refuses a stale launch, document and source", async () => {
    const app = launch();
    await settle();
    const frame = { type: "matrix:app-request", launchId: "launch", ...app.identity(), id: 7, kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } };
    await app.broker.receive(JSON.stringify({ ...frame, launchId: "old" }), runtimeUrl);
    await app.broker.receive(JSON.stringify({ ...frame, documentId: "old" }), runtimeUrl);
    await app.broker.receive(JSON.stringify(frame), "https://app.matrix-os.com/settings");
    expect(app.request).not.toHaveBeenCalled();
    void app.broker.receive(JSON.stringify(frame), runtimeUrl);
    await settle();
    expect(app.request).toHaveBeenCalledTimes(1);
  });

  it("ignores stream and ready messages from a stale launch or document", async () => {
    const app = launch();
    const { socket } = await app.open();
    const before = socket.sent.length;
    const input = { type: "matrix:app-stream", launchId: "launch", ...app.identity(), stream: 1, frame: { type: "input", data: "x" } };
    for (const message of [{ ...input, documentId: "old" }, { ...input, launchId: "old" }, { type: "matrix:app-ready", launchId: "old", documentId: "other" }]) {
      await app.broker.receive(JSON.stringify(message), runtimeUrl);
    }
    expect(socket.sent).toHaveLength(before);
    expect(socket.closed).toBe(false);
  });

  it.each([
    { stream: "1", frame: { type: "input", data: "x" } }, { stream: [1], close: true }, { stream: true, close: true }, { stream: "1", close: true },
    { stream: 1 }, { stream: 1, close: "yes" }, { stream: 1, close: true, frame: {} }, { stream: 1, frame: {}, confirm: 1 }, { stream: 1, frame: {}, more: 1 },
    { stream: 0, frame: {} }, { confirm: "1" }, { close: true },
  ])("forwards nothing of the malformed stream message %j", async (message) => {
    const app = launch();
    const { socket } = await app.open();
    await settle();
    const before = socket.sent.length;
    await app.broker.receive(JSON.stringify({ type: "matrix:app-stream", launchId: "launch", ...app.identity(), ...message }), runtimeUrl);
    expect(socket.sent).toHaveLength(before);
    // The stream goes on, and `null` is a payload.
    await app.broker.receive(JSON.stringify({ type: "matrix:app-stream", launchId: "launch", ...app.identity(), stream: 1, frame: null }), runtimeUrl);
    expect(socket.sent.slice(before)).toEqual([{ type: "data", id: "s1", frame: null }]);
  });

  it("gives page code no way to the grant route", async () => {
    const app = launch();
    await settle();
    const identity = app.identity();
    const attempts = [
      { kind: "os.grant", input: { app: "notes", scope: "terminal.control", installation } },
      { kind: APP_GRANTS_PATH, input: {} },
      { kind: "os.call", input: { operation: APP_GRANTS_PATH, input: {} } },
      { kind: "os.call", input: { operation: "terminal.tabs.list", input: {}, path: APP_GRANTS_PATH } },
      { kind: "capability", input: { kind: APP_GRANTS_PATH } },
    ];
    for (const [index, attempt] of attempts.entries()) {
      await app.broker.receive(JSON.stringify({ type: "matrix:app-request", launchId: "launch", ...identity, id: index + 50, ...attempt }), runtimeUrl);
    }
    await settle();
    expect(app.request).not.toHaveBeenCalled();
    expect(app.bridgeRequest).not.toHaveBeenCalled();
  });

  it.each(["os.describe", "os.anything", "kernel.submit"])("refuses the host operation %s from a page that skips the client", async (operation) => {
    const app = launch();
    await settle();
    const identity = app.identity();
    for (const [id, kind, input] of [[50, "os.call", { operation, input: {} }], [51, "os.open", { stream: 9, operation, input: {} }]] as const) {
      await app.broker.receive(JSON.stringify({ type: "matrix:app-request", launchId: "launch", ...identity, id, kind, input }), runtimeUrl);
    }
    await settle();
    expect(app.request).not.toHaveBeenCalled();
    expect(app.connection.openSocket).not.toHaveBeenCalled();
    expect(app.scripts.filter((script) => script.includes("invalid_request"))).toHaveLength(2);
  });

  it.each([["no key", undefined], ["another key", "0".repeat(32)], ["an empty key", ""]])("takes no App OS message with %s, and every other bridge message without one", async (_name, key) => {
    const app = launch();
    const { socket } = await app.open();
    const before = socket.sent.length, { documentId } = app.identity();
    const send = (message: object) => app.broker.receive(JSON.stringify({ launchId: "launch", documentId, key, ...message }), runtimeUrl);
    await send({ type: "matrix:app-stream", stream: 1, frame: { type: "input", data: "x" } });
    await send({ type: "matrix:app-stream", stream: 1, close: true });
    await send({ type: "matrix:app-request", id: 50, kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } });
    expect(socket.sent).toHaveLength(before);
    expect(app.request).not.toHaveBeenCalled();
    await send({ type: "matrix:app-request", id: 51, kind: "db", input: { action: "schema" } });
    expect(app.bridgeRequest).toHaveBeenCalledTimes(1);
  });

  it("gives each document a fresh key, in a script that no frame but the registered one uses", async () => {
    const app = launch();
    await settle();
    const first = app.identity();
    // A frame that is not the main frame can name a document, but not receive its key.
    await app.broker.receive(JSON.stringify({ type: "matrix:app-ready", launchId: "launch", documentId: "other" }), runtimeUrl);
    await settle();
    expect(keyScripts(app.scripts)).toHaveLength(2);
    void app.run("MatrixOS.terminal.tabs.list()");
    await settle();
    expect(JSON.parse(app.posted.at(-1)!)).toMatchObject({ kind: "os.call", key: first.key });
    expect(app.request).not.toHaveBeenCalled();
    app.load();
    await settle();
    const keys = keyScripts(app.scripts).map(keyFrom);
    expect(keys[0]).toBe(first.key);
    expect(new Set(keys).size).toBe(3);
    // The page's own globals, and messages of the other bridges, never hold it.
    await app.run("MatrixOS.db.schema()");
    await app.run("MatrixOS.terminal.tabs.list()");
    const { key } = app.identity();
    expect(app.run("JSON.stringify(Object.keys(window).map(function(name){return String(window[name])+JSON.stringify(window[name])}))")).not.toContain(key);
    expect(app.posted.filter((data) => data.includes(key!)).map((data) => JSON.parse(data).kind ?? JSON.parse(data).type)).toEqual(["os.call", "matrix:app-stream"]);
  });

  it("refuses App OS, and serves the other bridges, when no key reaches the page", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch();
    app.stall();
    const refused = Promise.allSettled([app.run("MatrixOS.terminal.tabs.list()"), app.subscribe()]);
    await settle();
    expect(keyScripts(app.scripts)).toHaveLength(1);
    jest.advanceTimersByTime(10_000);
    expect(await refused).toMatchObject(Array(2).fill({ status: "rejected", reason: { code: "unavailable" } }));
    expect(app.request).not.toHaveBeenCalled();
    void app.run("MatrixOS.db.schema()");
    await settle();
    expect(app.bridgeRequest).toHaveBeenCalledTimes(1);
  });

  it("refuses App OS when the phone has no secure random source", async () => {
    randomValues.mockImplementationOnce(() => { throw new Error("no source"); });
    const app = launch();
    await settle();
    expect(keyScripts(app.scripts)).toHaveLength(0);
    const call = { type: "matrix:app-request", launchId: "launch", ...app.identity(), id: 50, kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } };
    for (const key of [undefined, null, ""]) await app.broker.receive(JSON.stringify({ ...call, key }), runtimeUrl);
    expect(app.request).not.toHaveBeenCalled();
    void app.run("MatrixOS.db.schema()");
    await settle();
    expect(app.bridgeRequest).toHaveBeenCalledTimes(1);
  });

  it("offers no generate or navigate", () => {
    const app = launch();
    expect(app.run("[typeof MatrixOS.os.call, typeof MatrixOS.terminal.tab.attach, typeof MatrixOS.generate, typeof MatrixOS.navigate].join()"))
      .toBe("function,function,undefined,undefined");
  });
});

it("gives a late reply of one document to no request of the next", async () => {
  const app = launch();
  await app.run('MatrixOS.db.schema()');
  const late = app.scripts.at(-1)!;
  expect(late).toContain("__matrixAppReply");
  app.load();
  app.bridgeRequest.mockImplementation(async () => json({ fresh: true }));
  const pending = app.run("MatrixOS.db.schema()");
  app.run(`eval(${JSON.stringify(late)})`);
  await expect(pending).resolves.toEqual({ fresh: true });
});

describe("payload limits", () => {
  /** JSON text of exactly this many bytes. */
  const payload = (bytes: number) => ({ text: "x".repeat(bytes - '{"text":""}'.length) });

  it("carries a call input, a subscription input and a sent frame of exactly the published size", async () => {
    const app = launch();
    await expect(app.run(`MatrixOS.os.call("terminal.tabs.list",${JSON.stringify(payload(MAX_APP_OS_CALL_INPUT_BYTES))})`)).resolves.toEqual(list);
    const pending = app.run(`MatrixOS.os.subscribe("terminal.events",${JSON.stringify(payload(MAX_APP_OS_SEND_BYTES))},{})`);
    await settle();
    const socket = app.sockets[0];
    expect(socket.opens()[0].input).toEqual(payload(MAX_APP_OS_SEND_BYTES));
    socket.receive({ type: "opened", id: socket.opens()[0].id });
    (await pending).send(payload(MAX_APP_OS_SEND_BYTES));
    await settle();
    expect(socket.sent.at(-1)).toMatchObject({ type: "data", frame: payload(MAX_APP_OS_SEND_BYTES) });
  });

  it("refuses one byte more and a malformed name, from a page that skips the client's own checks", async () => {
    const app = launch();
    const { socket } = await app.open();
    const identity = app.identity();
    const send = (message: object) => app.broker.receive(JSON.stringify({ launchId: "launch", ...identity, ...message }), runtimeUrl);
    await send({ type: "matrix:app-request", id: 50, kind: "os.call", input: { operation: "terminal.tabs.list", input: payload(MAX_APP_OS_CALL_INPUT_BYTES + 1) } });
    await send({ type: "matrix:app-request", id: 51, kind: "os.open", input: { stream: 9, operation: "terminal.events", input: payload(MAX_APP_OS_SEND_BYTES + 1) } });
    await settle();
    expect(app.calls(APP_OS_CALL_PATH)).toEqual([]);
    expect(socket.opens()).toHaveLength(1);
    expect(app.scripts.filter((script) => script.includes("too_large"))).toHaveLength(2);
    await send({ type: "matrix:app-request", id: 52, kind: "os.open", input: { stream: 9, operation: "x".repeat(500), input: {} } });
    await settle();
    expect(socket.opens()).toHaveLength(1);
    expect(app.scripts.at(-1)).toContain("invalid_request");
    await send({ type: "matrix:app-stream", stream: 1, frame: payload(MAX_APP_OS_SEND_BYTES + 1) });
    await settle();
    expect(socket.sent.at(-1)).toMatchObject({ type: "close" });
    expect(app.events()).toEqual(["closed:unavailable"]);
  });
});

describe("streams", () => {
  const chunksOf = (id: string, event: object) => {
    const data = JSON.stringify(event);
    const size = Math.floor(MAX_APP_OS_SNAPSHOT_CHUNK_BYTES / 4);
    const total = Math.ceil(data.length / size);
    return Array.from({ length: total }, (_, index) => ({ type: "chunk", id, seq: 0, index, total, data: data.slice(index * size, (index + 1) * size) }));
  };
  const snapshotOf = (id: string, ansi: string) => chunksOf(id, { type: "snapshot", seq: 9, ansi });

  it("carries events and input over one socket", async () => {
    const app = launch();
    const first = await app.open();
    const second = await app.open();
    expect(app.connection.openSocket).toHaveBeenCalledTimes(1);
    first.socket.receive({ type: "event", id: first.id, event: { type: "output", seq: 1, data: "</script>" } });
    await settle();
    expect(app.events()).toEqual([{ type: "output", seq: 1, data: "</script>" }]);
    expect(app.scripts.join("")).not.toContain("<");
    second.stream.send({ type: "input", data: "ls\r" });
    await settle();
    expect(second.socket.sent.at(-1)).toEqual({ type: "data", id: second.id, frame: { type: "input", data: "ls\r" } });
    second.stream.close();
    await settle();
    expect(second.socket.sent.at(-1)).toEqual({ type: "close", id: second.id });
    expect(second.socket.closed).toBe(false);
  });

  it.each(["send", "close"])("ends streams as unavailable when the socket fails on %s, without its text", async (method) => {
    const app = launch();
    const { stream, socket } = await app.open();
    const other = await app.open();
    socket.failure = new Error("private /home/matrix");
    if (method === "send") expect(() => stream.send({ type: "input", data: "x" })).not.toThrow();
    else stream.close();
    await settle();
    // An app that closed a stream itself already heard `closed`.
    expect(app.events()).toEqual([method === "send" ? "closed:unavailable" : "closed:closed", "closed:unavailable"]);
    expect(() => other.stream.send({ type: "input", data: "x" })).toThrow(APP_OS_ERROR_MESSAGES.unavailable);
    expect(socket.closed).toBe(true);
    expect(app.scripts.join("")).not.toContain("private");
    expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain("private");
  });

  it("ends a stream as unavailable when the page cannot post a frame", async () => {
    const app = launch();
    const { stream } = await app.open();
    app.run('(window.ReactNativeWebView.postMessage=function(){throw new Error("private")})');
    expect(() => stream.send({ type: "input", data: "x" })).not.toThrow();
    await settle();
    expect(app.events()).toEqual(["closed:unavailable"]);
  });

  it.each(["unmount", "reload"])("closes the socket and its streams on %s", async (change) => {
    const app = launch();
    const { socket, id } = await app.open();
    if (change === "unmount") app.broker.dispose(); else app.load();
    await settle();
    expect(socket.closed).toBe(true);
    const scripts = app.scripts.length;
    socket.receive({ type: "event", id, event: { type: "output", seq: 1, data: "late" } });
    await settle();
    expect(app.scripts).toHaveLength(scripts);
  });

  it("ends the dial of a connection that was given up, and only that one", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch();
    app.connection.openSocket.mockImplementationOnce(() => new Promise(() => {}));
    const refused = app.subscribe().catch((error: unknown) => error);
    await settle();
    jest.advanceTimersByTime(APP_OS_HOST_TIMEOUT_MS);
    expect(await refused).toMatchObject({ code: "unavailable" });
    await app.open();
    const signals = () => app.connection.openSocket.mock.calls.map(([, , signal]) => signal.aborted);
    expect(signals()).toEqual([true, false]);
    app.broker.dispose();
    expect(signals()).toEqual([true, true]);
  });

  it("closes a socket that only connects after the document is gone", async () => {
    const app = launch();
    const late = new FakeSocket();
    let connect!: (socket: WebSocket) => void;
    app.connection.openSocket.mockImplementationOnce(() => new Promise((resolve) => { connect = resolve; }));
    void app.subscribe();
    await settle();
    app.broker.dispose();
    connect(late as unknown as WebSocket);
    await settle();
    expect(late.closed).toBe(true);
  });

  it("delivers a chunked snapshot intact in bounded scripts, while another stream keeps going", async () => {
    const app = launch();
    const snapshot = await app.open();
    const other = await app.open();
    const event = { type: "snapshot", seq: 9, ansi: "\u001b[1m😀é<\u2028".repeat(90_000) };
    for (const chunk of chunksOf(snapshot.id, event)) snapshot.socket.receive(chunk);
    other.socket.receive({ type: "event", id: other.id, event: { type: "output", seq: 1, data: "quick" } });
    for (let round = 0; round < 20; round++) await settle();
    const received = app.events() as Array<{ type: string; data?: string }>;
    expect(received[0]).toMatchObject({ data: "quick" });
    expect(received[1]).toEqual(event);
    expect(Math.max(...app.scripts.map((script) => script.length))).toBeLessThan(512 * 1024);
  });

  it("closes only the stream whose chunks do not fit together", async () => {
    const app = launch();
    const broken = await app.open();
    const other = await app.open();
    broken.socket.receive({ type: "chunk", id: broken.id, seq: 0, index: 1, total: 2, data: "x" });
    other.socket.receive({ type: "event", id: other.id, event: { type: "output", seq: 1, data: "fine" } });
    await settle();
    expect(app.events()).toEqual(["closed:unavailable", { type: "output", seq: 1, data: "fine" }]);
    expect(broken.socket.sent.at(-1)).toEqual({ type: "close", id: broken.id });
  });

  it.each(["not json", { type: "surprise" }, { type: "event" }, { type: "closed", id: "s1", reason: "because" }])("closes the streams on malformed frame %j", async (frame) => {
    const app = launch();
    const { socket, stream } = await app.open();
    socket.receive(frame);
    await settle();
    expect(app.events()).toEqual(["closed:unavailable"]);
    expect(socket.closed).toBe(true);
    expect(() => stream.send({ type: "input", data: "x" })).toThrow(APP_OS_ERROR_MESSAGES.unavailable);
    await app.open();
    expect(app.connection.openSocket).toHaveBeenCalledTimes(2);
  });

  it("closes with overflow when the page stops taking events, and injects nothing more meanwhile", async () => {
    const app = launch();
    const { socket, id } = await app.open();
    await settle();
    app.stall();
    const before = app.scripts.length;
    for (let index = 0; index < 40; index++) socket.receive({ type: "event", id, event: { type: "output", seq: index, data: "x".repeat(30_000) } });
    await settle();
    expect(app.scripts.length - before).toBe(1);
    expect(socket.sent.at(-1)).toEqual({ type: "close", id });
  });

  it.each([["denied", false], ["conflict", false], ["unavailable", false], ["ended", true], ["closed", true]])("on %s, still delivers what waits for a busy page: %s", async (reason, drained) => {
    const app = launch();
    const { socket, id } = await app.open();
    await settle();
    app.stall();
    // The first event is already with the page; the rest waits here.
    for (const data of ["first", "second"]) socket.receive({ type: "event", id, event: { type: "output", seq: 1, data } });
    for (const chunk of snapshotOf(id, "x".repeat(200_000))) socket.receive(chunk);
    socket.receive({ type: "closed", id, reason });
    app.resume();
    await settle();
    const received = app.events() as Array<string | { data?: string; type: string }>;
    expect(received.map((event) => typeof event === "string" ? event : event.data ?? event.type)).toEqual(["first", ...(drained ? ["second", "snapshot"] : []), `closed:${reason}`]);
    // A replaced app gets no other stream.
    if (reason === "conflict") return;
    const other = await app.open();
    other.socket.receive({ type: "event", id: other.id, event: { type: "output", seq: 1, data: "next" } });
    await settle();
    expect(app.events().at(-1)).toMatchObject({ data: "next" });
  });

  it("keeps serving other streams, and sends no more of a snapshot, once its subscription was closed", async () => {
    const app = launch();
    const snapshot = await app.open();
    const other = await app.open();
    await settle();
    app.stall();
    for (const chunk of snapshotOf(snapshot.id, "x".repeat(600_000))) snapshot.socket.receive(chunk);
    // One part is with the page when the app closes.
    snapshot.stream.close();
    app.resume();
    other.socket.receive({ type: "event", id: other.id, event: { type: "output", seq: 1, data: "quick" } });
    for (let round = 0; round < 10; round++) await settle();
    expect(app.events()).toEqual(["closed:closed", { type: "output", seq: 1, data: "quick" }]);
    expect(app.scripts.join("").length).toBeLessThan(300_000);
  });

  it("confirms the last part of a snapshot whose subscription was closed, without reading it", async () => {
    const app = launch();
    const snapshot = await app.open();
    const other = await app.open();
    await settle();
    app.stall();
    for (const chunk of snapshotOf(snapshot.id, "x".repeat(100_000))) snapshot.socket.receive(chunk);
    app.resume();
    app.stall();
    await settle();
    expect(app.scripts.at(-1)).toContain('"last":true');
    snapshot.stream.close();
    expect(() => app.resume()).not.toThrow();
    other.socket.receive({ type: "event", id: other.id, event: { type: "output", seq: 1, data: "quick" } });
    await settle();
    expect(app.events()).toEqual(["closed:closed", { type: "output", seq: 1, data: "quick" }]);
  });

  it("refuses a ninth stream", async () => {
    const app = launch();
    for (let index = 0; index < 8; index++) await app.open();
    await expect(app.subscribe()).rejects.toMatchObject({ code: "busy" });
  });

  it("pings well inside the idle limit and gives up on a silent socket", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch();
    const { socket } = await app.open();
    jest.advanceTimersByTime(APP_OS_SOCKET_IDLE_MS / 3);
    expect(socket.sent.at(-1)).toEqual({ type: "ping" });
    socket.receive({ type: "pong" });
    jest.advanceTimersByTime(APP_OS_SOCKET_IDLE_MS / 3);
    expect(socket.closed).toBe(false);
    jest.advanceTimersByTime(APP_OS_SOCKET_IDLE_MS / 3);
    await settle();
    expect(socket.closed).toBe(true);
    expect(app.events()).toEqual(["closed:unavailable"]);
  });
});

describe("an Android report that can be a new document or a history change", () => {
  it.each([["quiet", false], ["busy", true]])("ends the host of a replaced document within three seconds, with a %s queue", async (_name, busy) => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch(undefined, installation, "android");
    const { socket, id } = await app.open();
    await settle();
    app.leave();
    // A script it never confirmed can already be on its way.
    if (busy) socket.receive({ type: "event", id, event: { type: "output", seq: 1, data: "x" } });
    for (let second = 0; second < 3; second++) {
      expect(socket.closed).toBe(false);
      // Later reports do not postpone it.
      app.broker.navigated(runtimeUrl);
      await settle();
      jest.advanceTimersByTime(1_000);
    }
    expect(socket.closed).toBe(true);
  });

  it("keeps the streams of a document that answers", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch(undefined, installation, "android");
    await settle();
    // A page that still starts up, and used nothing, is not asked.
    app.broker.navigated(runtimeUrl);
    expect(app.scripts).toHaveLength(1);
    const { socket, id } = await app.open();
    for (let change = 0; change < 3; change++) app.broker.navigated(runtimeUrl);
    await settle();
    jest.advanceTimersByTime(4_000);
    socket.receive({ type: "event", id, event: { type: "output", seq: 1, data: "still" } });
    await settle();
    expect(socket.closed).toBe(false);
    expect(app.events()).toEqual([{ type: "output", seq: 1, data: "still" }]);
  });
});

describe("a page that stops confirming", () => {
  const stalledFor = 30_000;
  const waiting = (app: ReturnType<typeof launch>) => app.run('MatrixOS.os.call("terminal.tabs.list")').catch((error: unknown) => error);

  it("loses its socket and streams after the deadline, with one last script, and starts again once it runs", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch();
    const { socket, id } = await app.open();
    await settle();
    app.stall();
    const before = app.scripts.length;
    socket.receive({ type: "event", id, event: { type: "output", seq: 1, data: "x" } });
    const call = waiting(app);
    await settle();
    jest.advanceTimersByTime(stalledFor - 1);
    expect(socket.closed).toBe(false);
    jest.advanceTimersByTime(1);
    expect(socket.closed).toBe(true);
    jest.advanceTimersByTime(stalledFor);
    const late = waiting(app);
    await settle();
    expect(app.scripts.length - before).toBe(2);
    expect(app.request).toHaveBeenCalledTimes(1);
    app.resume();
    expect(await call).toMatchObject({ code: "unavailable" });
    expect(await late).toMatchObject({ code: "unavailable" });
    expect(app.events()).toEqual([{ type: "output", seq: 1, data: "x" }, "closed:unavailable"]);
    await expect(app.run("MatrixOS.terminal.tabs.list()")).resolves.toEqual(list);
    const again = await app.open();
    expect(again.socket).not.toBe(socket);
  });

  it("serves what the app asks for as soon as it hears that its stream ended", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch();
    const opening = app.run(`MatrixOS.terminal.tab.attach(${JSON.stringify(attach)},{onClose:function(){MatrixOS.terminal.tabs.list().then(function(r){events.push(r)},function(e){events.push(e.code)})}})`);
    await settle();
    const socket = app.sockets[0];
    const id = socket.opens()[0].id;
    socket.receive({ type: "opened", id });
    await opening;
    await settle();
    app.stall();
    socket.receive({ type: "event", id, event: { type: "output", seq: 1, data: "x" } });
    jest.advanceTimersByTime(stalledFor);
    app.resume();
    await settle();
    expect(app.events()).toEqual([list]);
  });

  it("keeps its streams when it confirms in time", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    const app = launch();
    const { socket, id } = await app.open();
    await settle();
    app.stall();
    socket.receive({ type: "event", id, event: { type: "output", seq: 1, data: "x" } });
    jest.advanceTimersByTime(stalledFor - 1);
    app.resume();
    await settle();
    // Only the ping deadline is left, and the socket answers it.
    socket.receive({ type: "pong" });
    jest.advanceTimersByTime(stalledFor - 1);
    expect(socket.closed).toBe(false);
  });

  it.each([
    ["replies larger than the queue together", 6, "x".repeat(7 * 1024 * 1024)],
    ["more small replies than lanes", 70, "x"],
  ])("loses its socket over %s", async (_name, replies, text) => {
    const app = launch(() => json({ ok: true, result: text }));
    const { socket } = await app.open();
    await settle();
    const identity = app.identity();
    app.stall();
    for (let index = 0; index < replies; index++) {
      expect(socket.closed).toBe(false);
      // A page that skips the client can have any number of requests answered.
      await app.broker.receive(JSON.stringify({ type: "matrix:app-request", launchId: "launch", ...identity, id: 100 + index, kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } }), runtimeUrl);
      if (socket.closed) break;
    }
    expect(socket.closed).toBe(true);
    const sent = app.request.mock.calls.length;
    await app.broker.receive(JSON.stringify({ type: "matrix:app-request", launchId: "launch", ...identity, id: 999, kind: "os.call", input: { operation: "terminal.tabs.list", input: {} } }), runtimeUrl);
    expect(app.request).toHaveBeenCalledTimes(sent);
  });
});
