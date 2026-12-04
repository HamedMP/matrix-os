import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_OS_ERROR_MESSAGES, APP_OS_HOST_TIMEOUT_MS, APP_OS_STREAMS_PER_DOCUMENT, AppOsError, MAX_APP_OS_CALL_INPUT_BYTES, MAX_APP_OS_CALL_REPLY_BYTES,
  MAX_APP_OS_SEND_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure, type AppOsChunk, type AppOsDescription,
} from "@matrix-os/contracts/app-os";
import { createApprovalQueue, type AppPermissionAsk } from "../../packages/ui/src/app-os/approval-queue";
import { createAppGrantsClient } from "../../packages/ui/src/app-os/client";
import { isAllowedBridgeFetchUrl } from "../../shell/src/components/app-viewer-bridge-policy";
import { prepareBridgeFetchRequest } from "../../shell/src/components/app-viewer-bridge-request";
import { createAppOsHost, readAppOsBinding } from "../../packages/ui/src/app-os/host";
import { createAppOsSocket, createUnreadOutput, type AppOsWebSocket } from "../../packages/ui/src/app-os/socket";
import { shellAppOsTransport } from "../../shell/src/lib/app-os-approvals";
import { APP_OS_HOST_ONLY_PATHS, pathSpellings } from "../helpers/app-os-host-only-paths";
import { createFakeAppOsGateway } from "../helpers/fake-app-os-gateway";

const GATEWAY = "https://app.matrix-os.test/vm/dev";
const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
const attach = { ref, mode: "control", cols: 80, rows: 24 } as const;
const flush = () => vi.waitFor(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });

let gateway: ReturnType<typeof createFakeAppOsGateway>;
let answers: boolean[];
let prompts: AppPermissionAsk[];
beforeEach(() => {
  gateway = createFakeAppOsGateway();
  answers = [];
  prompts = [];
  vi.stubGlobal("fetch", vi.fn(gateway.fetch));
  vi.stubGlobal("WebSocket", gateway.WebSocket);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  expect(gateway.violations).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What `os.describe` said before this document loaded. */
const loaded = (installation = gateway.installation): AppOsDescription => ({ version: 1, operations: [], ...(installation ? { installation, name: gateway.name } : {}) });

function host(documentId = "doc", getWsToken = async (): Promise<string | null> => "short-lived", binding: AppOsDescription | null = loaded(), onUnbound?: () => void) {
  const approvals = createApprovalQueue({
    ask: (request) => {
      prompts.push(request);
      const answer = answers.shift();
      return answer === undefined ? new Promise(() => undefined) : Promise.resolve(answer);
    },
    grant: createAppGrantsClient({
      request: async (method, path, body) => (await fetch(`${GATEWAY}${path}`, { method, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(1000) })).json(),
    }).grant,
    timeoutMs: 300_000,
  });
  return createAppOsHost({ app: "term", viewerId: `viewer-${documentId}`, documentId, binding, approvals, onUnbound, ...shellAppOsTransport("term", GATEWAY, getWsToken) });
}
function recorder() {
  const events: unknown[] = [];
  const closed: string[] = [];
  return { events, closed, onEvent: (event: unknown) => { events.push(event); }, onClose: (reason: string) => { closed.push(reason); } };
}
const code = async (work: Promise<unknown>): Promise<string> => {
  try { await work; } catch (error: unknown) { return error instanceof AppOsError ? error.code : "not-an-app-os-error"; }
  return "resolved";
};
const output = (seq: number) => ({ type: "output", seq, data: `line ${seq}` });

describe("calls", () => {
  it("asks once, saves the grant and retries exactly once", async () => {
    answers = [true];
    expect(await host().call("kernel.submit", { context: "go" })).toEqual({ ok: true, result: { accepted: true } });
    expect(gateway.requests.map(({ method, prefix, path }) => `${method} ${prefix}${path}`)).toEqual([
      "POST /vm/dev/api/app-os/call", "POST /vm/dev/api/app-grants", "POST /vm/dev/api/app-os/call"]);
    expect(prompts).toEqual([expect.objectContaining({ app: "term", name: "My Terminal", scope: "agents.run" })]);
    expect(gateway.requests[0]!.body).toEqual({ app: "term", operation: "kernel.submit", input: { context: "go" }, installation: gateway.installation });
  });

  it("does not loop when the gateway still wants approval after a grant", async () => {
    answers = [true, true];
    const challenge = appOsFailure("approval_required", "agents.run", "a".repeat(64));
    gateway.onCall = () => challenge;
    expect(await host().call("kernel.submit", { context: "go" })).toEqual(challenge);
    expect(prompts).toHaveLength(1);
    expect(gateway.operations()).toHaveLength(2);
  });

  it("does not ask about a refusal that was on its way while the owner approved the same", async () => {
    answers = [true];
    const app = host();
    let late!: () => void;
    gateway.onCall = () => { gateway.onCall = null; return new Promise((resolve) => { late = () => resolve(appOsFailure("approval_required", "agents.run", gateway.installation!)); }); };
    const slow = app.call("kernel.submit", { context: "slow" });
    await flush();
    expect(await app.call("kernel.submit", { context: "fast" })).toMatchObject({ ok: true });
    late();
    expect(await slow).toEqual({ ok: true, result: { accepted: true } });
    expect(prompts).toHaveLength(1);
    expect(gateway.paths("/api/app-grants")).toHaveLength(1);
  });

  it("returns denied without a second call when the owner refuses", async () => {
    answers = [false];
    expect(await host().call("kernel.submit", { context: "go" })).toEqual(appOsFailure("denied", "agents.run"));
    expect(gateway.operations()).toHaveLength(1);
    expect(gateway.held.size).toBe(0);
  });

  it("gives the installation back with the grant exactly as received", async () => {
    answers = [true];
    gateway.installation = "0123456789abcdef".repeat(4);
    expect(await host().call("permissions.request", { scope: "apps.write" })).toEqual({ ok: true, result: { granted: true } });
    expect(gateway.paths("/api/app-grants").map(({ body }) => body)).toEqual([{ app: "term", scope: "apps.write", installation: gateway.installation }]);
  });

  it("reports denied and stores nothing when the app was replaced while the owner decided", async () => {
    answers = [true, true];
    gateway.onGrant = async () => { gateway.replace(); };
    const app = host();
    expect(await app.call("kernel.submit", { context: "go" })).toEqual(appOsFailure("denied", "agents.run"));
    expect(await code(app.open("terminal.tab.attach", attach, recorder()))).toBe("conflict");
    expect(gateway.held.size).toBe(0);
    expect(prompts).toHaveLength(1);
  });

  it("takes input up to the published limit and refuses more without sending it", async () => {
    const fits = (bytes: number) => ({ x: "x".repeat(bytes - JSON.stringify({ x: "" }).length) });
    expect(await host().call("terminal.nope", fits(MAX_APP_OS_CALL_INPUT_BYTES))).toEqual(appOsFailure("not_found"));
    expect(await host().call("terminal.nope", fits(MAX_APP_OS_CALL_INPUT_BYTES + 1))).toEqual(appOsFailure("too_large"));
    expect(gateway.operations()).toHaveLength(1);
  });

  it("never prompts for another refusal, and replaces server text with the fixed message", async () => {
    gateway.onCall = () => ({ ok: false, error: { code: "undeclared", message: "pg: relation /home/x missing" } });
    expect(await host().call("kernel.submit", { context: "go" })).toEqual(appOsFailure("undeclared"));
    expect(prompts).toHaveLength(0);
  });

  it.each<[string, () => Response, string]>([
    ["an error page", () => new Response("<html>", { status: 502 }), "unavailable"],
    ["a signed-out reply", () => new Response("{}", { status: 401 }), "denied"],
    ["an oversized request", () => new Response("{}", { status: 413 }), "too_large"],
    ["a malformed reply", () => Response.json({ ok: "yes" }), "unavailable"],
    ["a success without a result", () => Response.json({ ok: true }), "unavailable"],
    ["a reply over the limit", () => new Response(`{"ok":true,"result":"${"x".repeat(MAX_APP_OS_CALL_REPLY_BYTES)}"}`), "unavailable"],
  ])("maps %s to a code", async (_name, reply, expected) => {
    gateway.onCall = reply;
    expect(await host().call("terminal.tabs.list", {})).toEqual(appOsFailure(expected as "denied"));
  });

  it("stops a call at the 35 s deadline, and when the document goes away", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const app = host();
    gateway.onCall = () => new Promise((_resolve, reject) => {
      gateway.requests.at(-1)!.init.signal!.addEventListener("abort", () => reject(new DOMException("gone", "AbortError")));
    });
    const call = app.call("terminal.tabs.list", {});
    await flush();
    expect(timeout).toHaveBeenCalledWith(APP_OS_HOST_TIMEOUT_MS);
    app.dispose();
    expect(await call).toEqual(appOsFailure("unavailable"));
  });

  it("describes operations, and fails on a gateway without the API", async () => {
    const description = { version: 1, operations: [{ name: "terminal.tabs.list", state: "available" }] };
    gateway.onDescribe = () => Response.json({ ok: true, result: { ...description, installation: gateway.installation } });
    expect(await host().describe()).toEqual(description);
    gateway.onDescribe = () => new Response(null, { status: 404 });
    expect(await code(host().describe())).toBe("unavailable");
  });
});

// The installation is the one named before the document loaded, so a replaced app's window cannot use its successor's approvals.
describe("installation", () => {
  it("goes with every call and socket, and refuses everything once the app is replaced", async () => {
    gateway.held.add("terminal.control");
    const old = host();
    const tab = recorder();
    expect(await old.call("terminal.tabs.list", {})).toMatchObject({ ok: true });
    await old.open("terminal.events", {}, tab);
    gateway.replace();
    gateway.held.add("terminal.control").add("agents.run");
    await flush();
    expect(tab.closed).toEqual(["conflict"]);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await old.call("kernel.submit", { context: "go" })).toEqual(appOsFailure("conflict"));
      expect(await code(old.open("terminal.tab.attach", attach, recorder()))).toBe("conflict");
      expect(await code(old.describe())).toBe("conflict");
    }
    expect(new Set(gateway.calls().map(({ installation }) => installation))).toEqual(new Set(["a".repeat(64)]));
    expect(prompts).toEqual([]);
    const reloaded = host("reloaded");
    expect(await reloaded.call("kernel.submit", { context: "go" })).toMatchObject({ ok: true });
    expect(await code(reloaded.open("terminal.tab.attach", attach, recorder()))).toBe("resolved");
    expect(gateway.sockets.map(({ url }) => url.searchParams.get("installation"))).toEqual(["a".repeat(64), "b".repeat(64)]);
  });

  it.each<[string, () => AppOsDescription | null, string]>([
    ["describe failed", () => null, "unavailable"],
    ["describe named none", () => ({ version: 1, name: "Term", operations: [{ name: "terminal.events", state: "denied" }] }), "denied"],
    // The app is eligible, and the gateway could not read what its installation ID is made from.
    ["its installation could not be read", () => ({ version: 1, operations: [{ name: "terminal.events", state: "unavailable" }, { name: "kernel.submit", state: "undeclared" }] }), "unavailable"],
  ])("answers without asking the gateway when %s before the load", async (_name, binding, expected) => {
    gateway.held.add("terminal.control");
    const app = host("doc", undefined, binding());
    expect(await app.call("terminal.tabs.list", {})).toEqual(appOsFailure(expected as "denied"));
    expect(await code(app.open("terminal.events", {}, recorder()))).toBe(expected);
    if (binding()) expect(await app.describe()).toEqual({ version: 1, operations: binding()!.operations });
    else expect(await code(app.describe())).toBe("unavailable");
    expect(gateway.requests).toEqual([]);
    expect(gateway.sockets).toEqual([]);
  });

  it("asks its owner to load the app again on every use while the read before the load had failed, and never when the app may not use the API", async () => {
    const onUnbound = vi.fn();
    const app = host("doc", undefined, null, onUnbound);
    expect(await app.call("terminal.tabs.list", {})).toEqual(appOsFailure("unavailable"));
    expect(await code(app.open("terminal.events", {}, recorder()))).toBe("unavailable");
    expect(await code(app.describe())).toBe("unavailable");
    expect(onUnbound).toHaveBeenCalledTimes(3);
    const denied = vi.fn();
    const refused = host("denied", undefined, { version: 1, name: "Term", operations: [{ name: "terminal.events", state: "denied" }] }, denied);
    expect(await refused.call("terminal.tabs.list", {})).toEqual(appOsFailure("denied"));
    expect(await code(refused.open("terminal.events", {}, recorder()))).toBe("denied");
    expect(denied).not.toHaveBeenCalled();
    expect(gateway.requests).toEqual([]);
  });

  it("asks only by the name that came with the loaded installation, and never without one", async () => {
    const before = host("before");
    gateway.name = "Another app";
    answers = [false, false, false];
    expect(await before.call("kernel.submit", { context: "go" })).toEqual(appOsFailure("denied", "agents.run"));
    expect(await host("after").call("kernel.submit", { context: "go" })).toEqual(appOsFailure("denied", "agents.run"));
    gateway.name = undefined;
    expect(await host("unnamed").call("kernel.submit", { context: "go" })).toEqual(appOsFailure("unavailable"));
    expect(prompts).toMatchObject([{ name: "My Terminal" }, { name: "Another app" }]);
    expect(gateway.paths("/api/apps")).toEqual([]);
  });

  it("never asks the owner about another installation than the loaded one", async () => {
    gateway.onCall = () => appOsFailure("approval_required", "agents.run", "c".repeat(64));
    expect(await host().call("kernel.submit", { context: "go" })).toEqual(appOsFailure("conflict"));
    expect(prompts).toEqual([]);
  });

  it("is read without naming one, and is nothing when the gateway cannot say", async () => {
    expect((await readAppOsBinding({ app: "term", post: shellAppOsTransport("term", GATEWAY).post }))?.installation).toBe(gateway.installation);
    expect(gateway.requests.map(({ body }) => body)).toEqual([{ app: "term", operation: "os.describe", input: {} }]);
    for (const reply of [() => new Response(null, { status: 404 }), () => Response.json({ ok: true }), () => Response.json({ ok: true, result: { installation: "a".repeat(64) } }),
      () => Promise.reject(new TypeError("offline"))]) {
      gateway.onDescribe = reply;
      expect(await readAppOsBinding({ app: "term", post: shellAppOsTransport("term", GATEWAY).post })).toBeNull();
    }
  });

  it("waits out a gateway that is slow while the shell loads, up to 15 s, and a later answer does not count", async () => {
    vi.useFakeTimers();
    gateway.onDescribe = () => new Promise((resolve) => { setTimeout(() => resolve(Response.json({ ok: true, result: loaded() })), 7_000); });
    const slow = readAppOsBinding({ app: "term", post: shellAppOsTransport("term", GATEWAY).post });
    await vi.advanceTimersByTimeAsync(7_000);
    expect((await slow)?.installation).toBe(gateway.installation);
    gateway.onDescribe = () => new Promise((resolve) => { setTimeout(() => resolve(Response.json({ ok: true, result: loaded() })), 16_000); });
    let binding: unknown = "waiting";
    void readAppOsBinding({ app: "term", post: shellAppOsTransport("term", GATEWAY).post }).then((value) => { binding = value; });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(binding).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(binding).toBeNull();
    expect(gateway.requests[1]!.init.signal!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(binding).toBeNull();
  });
});

describe("streams", () => {
  it("opens one lazy socket with the short-lived token for all subscriptions", async () => {
    gateway.held.add("terminal.control");
    const app = host();
    await app.call("terminal.tabs.list", {});
    expect(gateway.sockets).toHaveLength(0);
    const tab = recorder();
    const [stream] = await Promise.all([app.open("terminal.tab.attach", attach, tab), app.open("terminal.events", {}, recorder())]);
    expect(gateway.sockets.map(({ url }) => url.href)).toEqual([`wss://app.matrix-os.test/vm/dev/ws/app-os?app=term&installation=${"a".repeat(64)}&token=short-lived`]);
    const [socket] = gateway.sockets;
    stream.send({ type: "input", data: "ls\r" });
    expect(socket!.frames.at(-1)).toMatchObject({ type: "data", frame: { type: "input", data: "ls\r" } });
    socket!.push({ type: "event", id: socket!.open[0]!, event: output(1) });
    await flush();
    expect(tab.events).toEqual([output(1)]);
    stream.close();
    expect(tab.closed).toEqual(["closed"]);
    expect(socket!.open).toHaveLength(1);
  });

  it("does not loop when a reopened stream is refused again", async () => {
    answers = [true, true];
    gateway.keepGrants = false;
    expect(await code(host().open("terminal.tab.attach", attach, recorder()))).toBe("approval_required");
    expect(prompts).toHaveLength(1);
    expect(gateway.sockets[0]!.frames.filter((frame) => frame.type === "open")).toHaveLength(2);
  });

  it("asks for approval on a refused open and opens once more on the same socket", async () => {
    answers = [true];
    await host().open("terminal.tab.attach", attach, recorder());
    expect(prompts.map((prompt) => prompt.scope)).toEqual(["terminal.control"]);
    expect(gateway.sockets).toHaveLength(1);
    expect(gateway.sockets[0]!.frames.filter((frame) => frame.type === "open")).toHaveLength(2);
    answers = [false];
    expect(await code(host("other").open("terminal.tab.attach", { ...attach, mode: "observe" }, recorder()))).toBe("resolved");
  });

  it("assembles interleaved snapshots per stream, with multi-byte text intact", async () => {
    gateway.held.add("terminal.control");
    const app = host();
    const [left, right] = [recorder(), recorder()];
    await app.open("terminal.tab.attach", attach, left);
    await app.open("terminal.tab.attach", attach, right);
    const [socket] = gateway.sockets;
    const snapshot = (text: string) => ({ type: "snapshot", canonicalSize: { cols: 80, rows: 24 }, seq: 1, ansi: text, viewport: { top: 0, rows: 24 } });
    const texts = ["héllo 世界 🚀 ".repeat(9000), "\u001b[31m".repeat(9000)];
    const chunks = texts.map((text, stream): AppOsChunk[] => {
      const json = JSON.stringify(snapshot(text));
      const parts = json.match(/[^]{1,15000}/g)!;
      return parts.map((data, index) => ({ type: "chunk", id: socket!.open[stream]!, seq: 7, index, total: parts.length, data }));
    });
    for (let index = 0; index < Math.max(...chunks.map((list) => list.length)); index++) {
      for (const list of chunks) if (list[index]) socket!.push(list[index]!);
    }
    await vi.waitFor(() => expect(right.events).toHaveLength(1));
    expect(left.events).toEqual([snapshot(texts[0]!)]);
    expect(right.events).toEqual([snapshot(texts[1]!)]);
  });

  it("passes fields a newer gateway adds, and only fixed error text", async () => {
    gateway.held.add("terminal.control");
    const tab = recorder();
    const list = recorder();
    const app = host();
    await app.open("terminal.tab.attach", attach, tab);
    await app.open("terminal.events", {}, list);
    const [socket] = gateway.sockets;
    const [tabId, listId] = socket!.open;
    const newer = { ...output(1), added: { by: ["a newer gateway"] } };
    const error = { type: "error", code: "busy", added: 1 };
    const facts = { type: "snapshot", seq: 1, added: 2, tabs: [{ ref: { ...ref, added: 3 }, name: "one", state: "live", added: 4 }] };
    for (const [id, event] of [[tabId!, newer], [tabId!, { ...error, message: "pg: /home/x missing" }], [listId!, facts]] as const) socket!.push({ type: "event", id, event });
    await flush();
    expect(tab.events).toEqual([newer, { ...error, message: APP_OS_ERROR_MESSAGES.busy }]);
    expect(list.events).toEqual([facts]);
  });

  it("forwards a stream the gateway advertises and this host does not know", async () => {
    const advertised = (name: string) => ({ ...loaded(), operations: [{ name, state: "available" as const }] });
    gateway.unknownStreams.add("notes.changes").add("notes.later");
    const app = host("doc", undefined, advertised("notes.changes"));
    const notes = recorder();
    const stream = await app.open("notes.changes", { folder: "x" }, notes);
    const [socket] = gateway.sockets;
    const id = socket!.open[0]!;
    expect(socket!.frames).toEqual([{ type: "open", id, operation: "notes.changes", input: { folder: "x" } }]);
    stream.send({ any: 1 });
    socket!.push({ type: "event", id, event: { changed: ["a"] } });
    await flush();
    expect(notes.events).toEqual([{ changed: ["a"] }]);
    // The envelope still holds: an event frame without an event closes the stream.
    socket!.raw(JSON.stringify({ type: "event", id }));
    await flush();
    expect(notes).toMatchObject({ events: [{ changed: ["a"] }], closed: ["unavailable"] });
    // Only what the gateway named, at the load or in a later answer.
    expect(await code(app.open("notes.later", {}, recorder()))).toBe("not_found");
    gateway.onDescribe = () => Response.json({ ok: true, result: advertised("notes.later") });
    await app.describe();
    expect(await code(app.open("notes.later", {}, recorder()))).toBe("resolved");
  });

  it("gives each stream its own send budget on a slow connection", async () => {
    gateway.held.add("terminal.control");
    const app = host();
    const [flood, quiet] = [recorder(), recorder()];
    const flooding = await app.open("terminal.tab.attach", attach, flood);
    const typing = await app.open("terminal.tab.attach", attach, quiet);
    const [socket] = gateway.sockets;
    socket!.stalled = true;
    const frame = { type: "input", data: "x".repeat(60_000) };
    for (let sent = 0; sent < 17; sent++) flooding.send(frame);
    typing.send({ type: "input", data: "a" });
    expect(flood.closed).toEqual([]);
    // It would fit by what waits already, and not with its own bytes.
    flooding.send(frame);
    expect(flood.closed).toEqual(["overflow"]);
    typing.send({ type: "input", data: "b" });
    expect(quiet.closed).toEqual([]);
    expect(socket!.frames.filter(({ type }) => type === "data")).toHaveLength(19);
    // What the connection took no longer counts.
    for (let round = 0; round < 3; round++) {
      socket!.drain();
      for (let sent = 0; sent < 17; sent++) typing.send(frame);
    }
    expect(quiet.closed).toEqual([]);
  });

  it("goes on counting what closed streams left on the connection, for the whole document", async () => {
    gateway.held.add("terminal.control");
    const app = host();
    const typing = recorder();
    const typed = await app.open("terminal.tab.attach", attach, typing);
    const [socket] = gateway.sockets;
    socket!.stalled = true;
    const flood = async () => {
      const tab = recorder();
      const stream = await app.open("terminal.tab.attach", attach, tab);
      for (let sent = 0; sent < 17 && tab.closed.length === 0; sent++) stream.send({ type: "input", data: "x".repeat(60_000) });
      stream.close();
      return tab.closed[0]!;
    };
    const limit = APP_OS_STREAMS_PER_DOCUMENT * MAX_APP_OS_STREAM_BUFFER_BYTES;
    const closed: string[] = [];
    while (closed.length < 20 && closed.at(-1) !== "overflow") closed.push(await flood());
    expect(closed).toEqual([...Array<string>(8).fill("closed"), "overflow"]);
    expect(socket!.bufferedAmount).toBeLessThanOrEqual(limit + 1024);
    // Nothing large starts until the connection took some, and a stream that still fits goes on.
    expect(await code(app.open("terminal.tab.attach", { ...attach, padding: "x".repeat(60_000) }, recorder()))).toBe("busy");
    typed.send({ type: "input", data: "a" });
    expect(typing.closed).toEqual([]);
    socket!.drain();
    expect(await flood()).toBe("closed");
  });

  it.each<[string, (id: string) => unknown]>([
    ["an event the operation does not allow", (id) => ({ type: "event", id, event: { type: "output", seq: -1, data: 4 } })],
    ["an unknown frame type", (id) => ({ type: "boom", id })],
    ["a chunk out of order", (id) => ({ type: "chunk", id, seq: 1, index: 1, total: 3, data: "x" })],
    ["a chunk whose seq does not rise", (id) => [0, 1].map(() => ({ type: "chunk", id, seq: 0, index: 0, total: 1, data: '{"type":"missed","seq":1}' }))],
    ["a chunk that is not JSON", (id) => ({ type: "chunk", id, seq: 1, index: 0, total: 1, data: "{" })],
  ])("closes only the stream that got %s", async (_name, frame) => {
    const app = host();
    const [bad, good] = [recorder(), recorder()];
    await app.open("terminal.events", {}, bad);
    await app.open("terminal.events", {}, good);
    const [socket] = gateway.sockets;
    const [badId, goodId] = socket!.open;
    for (const raw of [frame(badId!)].flat()) socket!.raw(JSON.stringify(raw));
    await flush();
    expect(bad.closed).toEqual(["unavailable"]);
    expect(socket!.open).toEqual([goodId]);
    socket!.push({ type: "event", id: goodId!, event: { type: "missed", seq: 2 } });
    await flush();
    expect(good).toMatchObject({ closed: [], events: [{ type: "missed", seq: 2 }] });
  });

  it.each<[string, unknown]>([["text that is not JSON", "{{"], ["a binary frame", new ArrayBuffer(4)], ["a frame over the limit", `"${"x".repeat(1024 * 1024)}"`]])(
    "ends every stream on %s", async (_name, raw) => {
      const tab = recorder();
      await host().open("terminal.events", {}, tab);
      gateway.sockets[0]!.raw(raw);
      await flush();
      expect(tab.closed).toEqual(["unavailable"]);
      expect(gateway.sockets[0]!.readyState).toBe(3);
    });

  it("ends streams when the socket drops, and reconnects only for a new subscription", async () => {
    vi.useFakeTimers();
    const app = host();
    const tab = recorder();
    await app.open("terminal.events", {}, tab);
    gateway.sockets[0]!.close();
    expect(tab.closed).toEqual(["unavailable"]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(gateway.sockets).toHaveLength(1);
    await app.open("terminal.events", {}, recorder());
    expect(gateway.sockets).toHaveLength(2);
  });

  it("connects again after a failed token or a gateway that never gets ready", async () => {
    vi.useFakeTimers();
    let fail = true;
    const app = host("doc", async () => { if (fail) throw new Error("offline"); return null; });
    expect(await code(app.open("terminal.events", {}, recorder()))).toBe("unavailable");
    fail = false;
    gateway.answerReady = false;
    const stuck = code(app.open("terminal.events", {}, recorder()));
    await vi.advanceTimersByTimeAsync(APP_OS_HOST_TIMEOUT_MS);
    expect(await stuck).toBe("unavailable");
    expect(gateway.sockets[0]!.readyState).toBe(3);
    gateway.answerReady = true;
    expect(await code(app.open("terminal.events", {}, recorder()))).toBe("resolved");
    expect(gateway.sockets[1]!.url.searchParams.has("token")).toBe(false);
  });

  it("bounds the connection setup, and gives the open its own time from when it is sent", async () => {
    vi.useFakeTimers();
    const tokens: ((token: string) => void)[] = [];
    const app = host("doc", () => new Promise((resolve) => { tokens.push(resolve); }));
    let outcome = "waiting";
    const wait = (work: Promise<unknown>) => { outcome = "waiting"; void code(work).then((value) => { outcome = value; }); };
    wait(app.open("terminal.events", {}, recorder()));
    await vi.advanceTimersByTimeAsync(APP_OS_HOST_TIMEOUT_MS);
    expect(outcome).toBe("unavailable");
    // The connection that took too long is given up, not joined.
    gateway.answerOpen = false;
    wait(app.open("terminal.events", {}, recorder()));
    expect(tokens).toHaveLength(2);
    tokens[0]!("late");
    await vi.advanceTimersByTimeAsync(APP_OS_HOST_TIMEOUT_MS - 1_000);
    expect(gateway.sockets).toHaveLength(0);
    tokens[1]!("in time");
    await vi.advanceTimersByTimeAsync(APP_OS_HOST_TIMEOUT_MS - 1);
    expect(outcome).toBe("waiting");
    expect(gateway.sockets[0]!.frames[0]).toMatchObject({ type: "open" });
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBe("unavailable");
    expect(gateway.sockets[0]!.frames.at(-1)).toMatchObject({ type: "close" });
    expect(gateway.sockets).toHaveLength(1);
    // A host that cannot stop connecting hands over its socket late.
    let connected!: (socket: AppOsWebSocket) => void;
    const stuck = createAppOsSocket({ advertises: () => false, openSocket: () => new Promise((resolve) => { connected = resolve; }) });
    wait(stuck.open("terminal.events", {}, recorder()));
    await vi.advanceTimersByTimeAsync(APP_OS_HOST_TIMEOUT_MS);
    expect(outcome).toBe("unavailable");
    const late = new gateway.WebSocket(gateway.sockets[0]!.url);
    connected(late as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.readyState).toBe(3);
  });

  it("pings well inside the gateway's 90 s idle limit", async () => {
    vi.useFakeTimers();
    await host().open("terminal.events", {}, recorder());
    await vi.advanceTimersByTimeAsync(89_000);
    expect(gateway.sockets[0]!.frames.filter((frame) => frame.type === "ping").length).toBeGreaterThanOrEqual(2);
    expect(gateway.sockets[0]!.readyState).toBe(1);
  });

  it("refuses a ninth stream, an unknown operation and an oversized frame", async () => {
    gateway.held.add("terminal.control");
    const app = host();
    const tab = recorder();
    const stream = await app.open("terminal.tab.attach", attach, tab);
    const fits = (bytes: number) => ({ type: "input", data: "x".repeat(bytes - JSON.stringify({ type: "input", data: "" }).length) });
    expect(() => stream.send(fits(MAX_APP_OS_SEND_BYTES + 1))).toThrow("Too much data");
    stream.send(fits(MAX_APP_OS_SEND_BYTES));
    expect(gateway.sockets[0]!.frames.at(-1)!.type).toBe("data");
    for (let index = 1; index < APP_OS_STREAMS_PER_DOCUMENT; index++) await app.open("terminal.events", {}, recorder());
    expect(await code(app.open("terminal.events", {}, recorder()))).toBe("busy");
    stream.close();
    expect(await code(app.open("terminal.nope", {}, recorder()))).toBe("not_found");
    expect(await code(app.open("kernel.submit", {}, recorder()))).toBe("invalid_request");
    expect(await code(app.open("terminal.events", {}, recorder()))).toBe("resolved");
  });

  it("closes the socket and ends streams and waiting opens on dispose, for good", async () => {
    const app = host();
    const tab = recorder();
    await app.open("terminal.events", {}, tab);
    const waiting = code(app.open("terminal.tab.attach", attach, recorder()));
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    app.dispose();
    expect(await waiting).toBe("unavailable");
    expect(prompts[0]!.signal.aborted).toBe(true);
    expect(tab.closed).toEqual(["closed"]);
    expect(gateway.sockets[0]!.readyState).toBe(3);
    expect(await code(app.open("terminal.events", {}, recorder()))).toBe("unavailable");
    expect(gateway.sockets).toHaveLength(1);
    expect(gateway.paths("/api/app-grants")).toEqual([]);
  });

  it("opens no socket when the document closes while the token loads", async () => {
    let release!: (token: string) => void;
    const app = host("doc", () => new Promise((resolve) => { release = resolve; }));
    const waiting = code(app.open("terminal.events", {}, recorder()));
    await flush();
    app.dispose();
    release("late");
    expect(await waiting).toBe("unavailable");
    await flush();
    expect(gateway.sockets).toHaveLength(0);
  });
});

it("gives back what the page confirmed, oldest first, with one snapshot besides", () => {
  const limit = MAX_APP_OS_STREAM_BUFFER_BYTES;
  const unread = createUnreadOutput();
  expect([limit - 10, limit + 1, 10].map(unread.add)).toEqual([true, true, true]);
  expect([1, limit + 1].map(unread.add)).toEqual([false, false]);
  unread.confirm();
  expect([limit + 1, limit - 9, limit - 10].map(unread.add)).toEqual([false, false, true]);
  unread.confirm();
  expect([1, limit + 1, limit + 1].map(unread.add)).toEqual([false, true, false]);
  for (let count = 0; count < 5; count++) unread.confirm();
  expect([limit + 1, limit, 1].map(unread.add)).toEqual([true, true, false]);
});

// App code reaches the gateway only through MatrixOS.os, where the host names the app and asks the owner.
describe("gatewayFetch", () => {
  const apps = ["term", "apps/term", "resource-manager", "app-gallery", "app-store"];

  it.each(APP_OS_HOST_ONLY_PATHS)("refuses %s and its spellings", (target) => {
    for (const app of apps) for (const url of pathSpellings(target)) for (const method of ["GET", "POST", "DELETE"]) {
      expect(isAllowedBridgeFetchUrl(app, url, method), `${app} ${method} ${url}`).toBe(false);
      expect(() => prepareBridgeFetchRequest(app, { url, init: { method, body: "{}" } }), url).toThrow();
    }
  });
});
