import { rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
/** The operations of the ENG-635 App OS API; the public API (spec 2773) adds more, tested in tests/public-api. */
const ENG_635_OPERATIONS = ["permissions.request", "kernel.submit", "terminal.tabs.list", "terminal.events", "terminal.tab.attach"];
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalWorkspaceSchema } from "@matrix-os/contracts";
import { TerminalRuntimeError, TerminalRuntimeSocketClient, TerminalWorkspaceStore } from "@matrix-os/terminal-runtime";
import { APP_OS_ERROR_MESSAGES, APP_OS_OPERATIONS, AppOsDescriptionSchema, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { encodeSocketFrame } from "../../../packages/terminal-runtime/src/socket-framing";
import { authorizeAppOs } from "../../../packages/gateway/src/app-os/authorize";
import { createAppOsGrantStore } from "../../../packages/gateway/src/app-os/grant-store";
import { createGateway, HERDR_WORKSPACE_ID, jwtHeaders, stubManagedEnv, workspace, WORKSPACE_ID } from "./gateway";
import { bindingOf, createHome, installApp, installationOf, NO_INSTALLATION, removeHome } from "./helpers";

let home: string;
beforeEach(async () => { stubManagedEnv(); home = await createHome(); });
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await removeHome(home); });

async function reply(response: Response | Promise<Response>): Promise<AppOsCallReply> {
  const settled = await response;
  expect(settled.status).toBe(200);
  return await settled.json() as AppOsCallReply;
}
const failure = (code: keyof typeof APP_OS_ERROR_MESSAGES, scope?: string) =>
  ({ ok: false, error: { code, message: APP_OS_ERROR_MESSAGES[code], ...(scope ? { scope } : {}) } });
/** What a host needs to ask the owner about exactly this installation. */
const challenge = async (scope: string, identity = "term") => {
  const { ok, error } = failure("approval_required", scope);
  return { ok, error: { ...error, installation: await installationOf(home, identity) } };
};

describe("POST /api/app-os/call authorization", () => {
  it("refuses each missing condition with its own code, then accepts", async () => {
    const gateway = createGateway(home);
    const submit = { context: "Summarize my notes" };
    expect(await reply(gateway.call("kernel.submit", submit))).toEqual(failure("denied"));
    await installApp(home, "term", { manifest: { installed_from: { slug: "term", installedAt: "2026-12-01T00:00:00.000Z" } } });
    expect(await reply(gateway.call("kernel.submit", submit))).toEqual(failure("denied"));
    await installApp(home, "term");
    expect(await reply(gateway.call("terminal.tabs.list"))).toEqual(failure("undeclared", "terminal.list"));
    // `generate()` predates scopes, so an eligible app counts as having declared it.
    expect(await reply(gateway.call("kernel.submit", submit))).toEqual(await challenge("agents.run"));
    expect(await reply(gateway.grant("term", "agents.run"))).toMatchObject({ ok: true });
    expect(await reply(gateway.call("kernel.submit", submit))).toEqual({ ok: true, result: { accepted: true } });
    expect(await reply(gateway.send("DELETE", "/api/app-grants/term/agents.run"))).toMatchObject({ ok: true });
    expect(await reply(gateway.call("kernel.submit", submit))).toEqual(await challenge("agents.run"));
  });

  it("refuses bad requests, unknown operations and streams without reading the app", async () => {
    await installApp(home, "term", { permissions: ["terminal.list"] });
    const gateway = createGateway(home);
    for (const body of ["{", JSON.stringify([]), JSON.stringify({ app: "../x", operation: "terminal.tabs.list", input: {}, installation: NO_INSTALLATION }),
      JSON.stringify({ app: "term", operation: "terminal.tabs.list", input: {} }),
      JSON.stringify({ app: "term", operation: "terminal.tabs.list", input: {}, installation: await installationOf(home, "term"), scope: "terminal.control" })]) {
      expect(await reply(gateway.send("POST", "/api/app-os/call", body))).toEqual(failure("invalid_request"));
    }
    expect(await reply(gateway.call("terminal.tabs.list", { all: true }))).toEqual(failure("invalid_request"));
    expect(await reply(gateway.call("kernel.submit", { context: " " }))).toEqual(failure("invalid_request"));
    expect(await reply(gateway.call("terminal.events"))).toEqual(failure("invalid_request"));
    expect(await reply(gateway.call("terminal.tabs.destroy"))).toEqual(failure("not_found"));
    expect(await reply(gateway.call("constructor.name"))).toEqual(failure("not_found"));
  });

  it("answers 413 above 256 KiB, with and without a declared length", async () => {
    const gateway = createGateway(home);
    const body = JSON.stringify({ app: "term", operation: "kernel.submit", input: { context: "a".repeat(256 * 1024) } });
    const declared = await gateway.send("POST", "/api/app-os/call", body);
    expect([declared.status, await declared.json()]).toEqual([413, failure("too_large")]);
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } });
    const request = new Request("http://gateway/api/app-os/call", { method: "POST", body: stream, duplex: "half", headers: await jwtHeaders() } as RequestInit);
    const chunked = await gateway.app.request(request);
    expect([chunked.status, await chunked.json()]).toEqual([413, failure("too_large")]);
  });

  it("refuses the 11th kernel.submit in a minute, per app", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const gateway = createGateway(home);
    for (const app of ["term", "other"]) {
      await installApp(home, app);
      await gateway.grant(app, "agents.run");
    }
    const submit = (app = "term") => reply(gateway.call("kernel.submit", { context: "go" }, app));
    for (let index = 0; index < 10; index++) expect((await submit()).ok).toBe(true);
    expect(await submit()).toEqual(failure("busy"));
    expect((await submit("other")).ok).toBe(true);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await submit()).ok).toBe(true);
  });

  it("refuses the 601st call in a minute", async () => {
    const gateway = createGateway(home);
    const codes: string[] = [];
    for (let index = 0; index < 601; index++) {
      const answer = await reply(gateway.call("terminal.tabs.list"));
      codes.push(answer.ok ? "ok" : answer.error.code);
    }
    expect(codes.slice(0, 600).every((code) => code === "denied")).toBe(true);
    expect(codes[600]).toBe("busy");
  });

  it("holds an app to 16 calls in flight and all apps to 64, until the work ends", async () => {
    let finish = () => {};
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const gateway = createGateway(home, { terminal: { listWorkspaces: async () => { await gate; return []; } } });
    for (const app of ["a", "b", "c", "d", "e"]) await installApp(home, app, { permissions: ["terminal.list"] });
    const apps = ["a", "b", "c", "d"];
    const answers: string[] = [];
    const pending = apps.flatMap((app) => Array.from({ length: 16 }, () => reply(gateway.call("terminal.tabs.list", {}, app))
      .then((answer) => { answers.push(answer.ok ? "ok" : answer.error.code); })));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(answers).toEqual([]);
    expect(await reply(gateway.call("os.describe", {}, "e"))).toEqual(failure("busy"));
    finish();
    await Promise.all(pending);
    expect(answers).toEqual(Array.from({ length: 64 }, () => "ok"));
    const one = await Promise.all(Array.from({ length: 20 }, () => reply(gateway.call("terminal.tabs.list", {}, "a"))));
    expect(one.filter((answer) => !answer.ok && answer.error.code === "busy")).toHaveLength(4);
  });

  it("charges one app once, whichever name is used, and all unknown names together", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await installApp(home, "lite", { dir: "tools/lite", permissions: ["terminal.list"] });
    const gateway = createGateway(home);
    const codes = async (count: number, name: (index: number) => string) => {
      const seen = new Map<string, number>();
      for (let index = 0; index < count; index++) {
        const answer = await reply(gateway.call("os.describe", {}, name(index)));
        const code = answer.ok ? "ok" : answer.error.code;
        seen.set(code, (seen.get(code) ?? 0) + 1);
      }
      return Object.fromEntries(seen);
    };
    expect(await codes(601, (index) => index % 2 ? "lite" : "tools/lite")).toEqual({ ok: 600, busy: 1 });
    expect(await codes(601, (index) => `missing-${index}`)).toEqual({ ok: 600, busy: 1 });
    await installApp(home, "term");
    expect(await codes(1, () => "term")).toEqual({ ok: 1 });
  });

  it("takes a slot before it reads a body, on the call and both approval changes, and gives it back", async () => {
    await installApp(home, "term", { permissions: ["terminal.list"] });
    const gateway = createGateway(home);
    const headers = await jwtHeaders();
    const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
    const targets = [["POST", "/api/app-os/call"], ["POST", "/api/app-grants"], ["DELETE", "/api/app-grants/term/agents.run"]] as const;
    // No declared length, so the body limit has to read to the end.
    const slow = Array.from({ length: 64 }, (_, index) => {
      const [method, path] = targets[index % targets.length]!;
      const body = new ReadableStream<Uint8Array>({ start(controller) { bodies.push(controller); } });
      return gateway.app.request(new Request(`http://gateway${path}`, { method, body, duplex: "half", headers } as RequestInit));
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const [method, path] of targets) {
      expect([path, await reply(gateway.send(method, path, "{}"))]).toEqual([path, failure("busy")]);
    }
    for (const body of bodies) body.close();
    await Promise.all(slow);
    expect(await reply(gateway.call("terminal.tabs.list"))).toMatchObject({ ok: true });
    const open = await Promise.all(Array.from({ length: 64 }, () => reply(gateway.send("GET", "/api/app-grants"))));
    expect(open.every((answer) => answer.ok)).toBe(true);
  });

  it("answers unavailable when the work passes its deadline", async () => {
    await installApp(home, "term", { permissions: ["terminal.list"] });
    const gateway = createGateway(home, { callTimeoutMs: 20, terminal: { listWorkspaces: () => new Promise(() => {}) } });
    expect(await reply(gateway.call("terminal.tabs.list"))).toEqual(failure("unavailable"));
    // Hung work still counts, so a timeout is no way around the limits.
    for (const app of ["a", "b", "c", "d"]) await installApp(home, app, { permissions: ["terminal.list"] });
    await Promise.all(["a", "b", "c", "d"].flatMap((app) => Array.from({ length: 16 }, () => gateway.call("terminal.tabs.list", {}, app))));
    expect(await reply(gateway.call("os.describe"))).toEqual(failure("busy"));
  });

  it("refuses calls after close", async () => {
    await installApp(home, "term", { permissions: ["terminal.list"] });
    const gateway = createGateway(home);
    await gateway.handle.close();
    expect(await reply(gateway.call("terminal.tabs.list"))).toEqual(failure("unavailable"));
    expect(await reply(gateway.grant("term", "agents.run"))).toEqual(failure("unavailable"));
  });
});

describe("the installation of a call", () => {
  const send = (gateway: ReturnType<typeof createGateway>, installation: string, operation = "terminal.tabs.list", input: unknown = {}) =>
    reply(gateway.send("POST", "/api/app-os/call", { app: "term", operation, input, installation }));

  it("is checked after eligibility and before declaration, approval and dispatch", async () => {
    const listWorkspaces = vi.fn(async () => []);
    const gateway = createGateway(home, { terminal: { listWorkspaces } });
    await installApp(home, "twin");
    const other = await installationOf(home, "twin");
    expect(await send(gateway, other)).toEqual(failure("denied"));
    await installApp(home, "term", { permissions: ["terminal.list"], manifest: { hidden: true } });
    expect(await send(gateway, other)).toEqual(failure("denied"));
    await installApp(home, "term");
    expect(await send(gateway, other)).toEqual(failure("conflict"));
    expect(await send(gateway, other, "kernel.submit", { context: "go" })).toEqual(failure("conflict"));
    await installApp(home, "term", { permissions: ["terminal.list"] });
    expect(await send(gateway, other)).toEqual(failure("conflict"));
    expect(listWorkspaces).not.toHaveBeenCalled();
    expect(await send(gateway, await installationOf(home, "term"))).toEqual({ ok: true, result: { workspaces: [] } });
  });

  it("keeps a replaced app's window from using its successor's approvals", async () => {
    const dir = await installApp(home, "term", { permissions: ["terminal.control"] });
    const gateway = createGateway(home);
    const old = await installationOf(home, "term");
    const use = (installation: string) => send(gateway, installation, "permissions.request", { scope: "terminal.control" });
    await rename(dir, join(home, "old"));
    await installApp(home, "term", { permissions: ["terminal.control"] });
    await gateway.grant("term", "terminal.control");
    expect(await use(old)).toEqual(failure("conflict"));
    expect(await send(gateway, old, "os.describe")).toEqual(failure("conflict"));
    expect(await use(await installationOf(home, "term"))).toEqual({ ok: true, result: { granted: true } });
  });

  it("stays the one every later decision is about, even if the app is replaced in between", async () => {
    const dir = await installApp(home, "term", { permissions: ["terminal.control"] });
    const installation = await installationOf(home, "term");
    const asked: string[] = [];
    const store = createAppOsGrantStore({ homePath: home });
    const grants = { installation: store.installation, recheck: store.recheck, scopes: async (app: { binding: string }) => {
      asked.push(app.binding);
      await rename(dir, join(home, "old"));
      await installApp(home, "term", { permissions: ["terminal.control"] });
      return [];
    } };
    const answer = await authorizeAppOs({ homePath: home, grants }, "term", "permissions.request", { scope: "terminal.control" }, installation);
    expect(answer).toMatchObject({ ok: false, error: { code: "approval_required", installation } });
    expect(asked).toEqual([await bindingOf(home, "../old")]);
  });
});

describe("permissions.request", () => {
  const request = (gateway: ReturnType<typeof createGateway>, scope: string) => reply(gateway.call("permissions.request", { scope }));

  it("asks once for a declared risky scope, then answers granted", async () => {
    await installApp(home, "term", { permissions: ["terminal.control"] });
    const gateway = createGateway(home);
    expect(await request(gateway, "terminal.control")).toEqual(await challenge("terminal.control"));
    await gateway.grant("term", "terminal.control");
    const granted = { ok: true, result: { granted: true } };
    expect(await request(gateway, "terminal.control")).toEqual(granted);
    // `terminal.control` includes it.
    expect(await request(gateway, "terminal.observe")).toEqual(granted);
  });

  it("refuses undeclared scopes, agents.run included, and scopes nobody is asked about", async () => {
    await installApp(home, "term", { permissions: ["terminal.list"] });
    const gateway = createGateway(home);
    expect(await request(gateway, "apps.write")).toEqual(failure("undeclared", "apps.write"));
    expect(await request(gateway, "agents.run")).toEqual(failure("undeclared", "agents.run"));
    // Approved through `generate()`, which still does not declare it.
    await gateway.grant("term", "agents.run");
    expect(await request(gateway, "agents.run")).toEqual(failure("undeclared", "agents.run"));
    for (const scope of ["terminal.list", "root"]) expect(await request(gateway, scope)).toEqual(failure("invalid_request"));
    expect(await reply(gateway.call("permissions.request"))).toEqual(failure("invalid_request"));
  });
});

describe("terminal.tabs.list", () => {
  beforeEach(() => installApp(home, "term", { permissions: ["terminal.list"] }));

  it("returns only the public fields and no Herdr terminal", async () => {
    const tab = `tt_${"b".repeat(32)}`;
    const chat = `tt_${"c".repeat(32)}`;
    const herdr = `tt_${"d".repeat(32)}`;
    const gateway = createGateway(home, { terminal: { listWorkspaces: async () => [
      workspace(WORKSPACE_ID, [{ id: tab, name: "build", accessScope: "owner" }, { id: chat, name: "chat tab", accessScope: "chat" }]),
      workspace(HERDR_WORKSPACE_ID, [{ id: herdr, name: "herdr" }]),
    ] } });
    expect(await reply(gateway.call("terminal.tabs.list"))).toEqual({ ok: true, result: { workspaces: [{
      id: WORKSPACE_ID, scope: "main", status: "running",
      tabs: [
        { ref: { workspaceId: WORKSPACE_ID, tabId: tab }, name: "build", status: "running" },
        // Same list as the owner's native route: a Chat's tab is named here, and attaching to it stays refused.
        { ref: { workspaceId: WORKSPACE_ID, tabId: chat }, name: "chat tab", status: "running" },
      ],
    }] } });
  });

  it("accepts what the runtime's own store lists, next to a Herdr workspace", async () => {
    const store = new TerminalWorkspaceStore({ homePath: home });
    const main = await store.ensureWorkspace();
    const project = await store.ensureWorkspace({ projectId: "proj_site" });
    const live = await store.createTab(main.id, { name: "build", cwd: "projects/site" });
    const ended = await store.createTab(project.id, { name: "tests", cwd: "" });
    await store.markTabExited({ workspaceId: project.id, tabId: ended.id }, 3);
    const native = [...await store.listWorkspaces(), workspace(HERDR_WORKSPACE_ID, [{ id: `tt_${"d".repeat(32)}`, name: "herdr" }])];
    // The native contract, so this list and the fixtures above are shapes the runtime can send.
    for (const entry of native) expect(TerminalWorkspaceSchema.parse(entry)).toEqual(entry);
    const answer = await reply(createGateway(home, { terminal: { listWorkspaces: async () => native } }).call("terminal.tabs.list"));
    const tab = (workspaceId: string, tabId: string) => ({ workspaceId, tabId });
    expect(answer).toEqual({ ok: true, result: { workspaces: [
      { id: main.id, scope: "main", status: main.status, tabs: [{ ref: tab(main.id, live.id), name: "build", status: live.status }] },
      { id: project.id, scope: "project", projectId: "proj_site", status: project.status, tabs: [
        { ref: tab(project.id, ended.id), name: "tests", status: "exited", exitCode: 3 },
      ] },
    ] } });
  });

  it("applies the terminal owner rule of the native route before reading the runtime", async () => {
    const listWorkspaces = vi.fn(async () => []);
    expect(await reply(createGateway(home, { terminalOwnerIds: ["someone_else"], terminal: { listWorkspaces } }).call("terminal.tabs.list")))
      .toEqual(failure("not_found"));
    expect(await reply(createGateway(home, { terminalOwnerIds: [], terminal: { listWorkspaces } }).call("terminal.tabs.list")))
      .toEqual(failure("unavailable"));
    expect(listWorkspaces).not.toHaveBeenCalled();
  });

  it("answers unavailable, never an empty list, without a working runtime", async () => {
    expect(await reply(createGateway(home, { terminal: null }).call("terminal.tabs.list"))).toEqual(failure("unavailable"));
    const broken = createGateway(home, { terminal: { listWorkspaces: async () => { throw new TerminalRuntimeError("unavailable", "/run/matrix/terminal-runtime.sock"); } } });
    expect(await reply(broken.call("terminal.tabs.list"))).toEqual(failure("unavailable"));
    const invalid = createGateway(home, { terminal: { listWorkspaces: async () => [{ ...workspace(WORKSPACE_ID, []), status: "on fire" }] as never } });
    expect(await reply(invalid.call("terminal.tabs.list"))).toEqual(failure("unavailable"));
  });

  it("refuses a reply above 8 MiB", async () => {
    const tabs = Array.from({ length: 10_000 }, (_, index) => ({ id: `tt_${index.toString(16).padStart(32, "0")}`, name: "n".repeat(120) }));
    const ids = ["1", "2", "3", "4"].map((digit) => `tws_${digit.repeat(32)}`);
    const gateway = createGateway(home, { terminal: { listWorkspaces: async () => ids.map((id) => workspace(id, tabs)) } });
    expect(await reply(gateway.call("terminal.tabs.list"))).toEqual(failure("too_large"));
  });
});

describe("os.describe while the terminal runtime is not reachable", () => {
  it("reports every terminal operation as unavailable within the readiness time, and asks a hung runtime once", async () => {
    await installApp(home, "term", { permissions: ["terminal.list", "terminal.control"] });
    let mode: "fails" | "hangs" | "works" = "fails";
    let wake = () => {};
    const listWorkspaces = vi.fn(async () => {
      if (mode === "fails") throw new TerminalRuntimeError("unavailable", "down");
      if (mode === "hangs") await new Promise<void>((resolve) => { wake = resolve; });
      return [];
    });
    const gateway = createGateway(home, { streams: true, terminal: { listWorkspaces } });
    await gateway.grant("term", "terminal.control");
    const terminalStates = async () => {
      const answer = await reply(gateway.call("os.describe"));
      if (!answer.ok) throw new Error(answer.error.code);
      const { operations } = AppOsDescriptionSchema.parse(answer.result);
      return [...new Set(operations.filter(({ name }) => name.startsWith("terminal.")).map(({ state }) => state))];
    };
    expect(await terminalStates()).toEqual(["unavailable"]);
    mode = "hangs";
    const before = listWorkspaces.mock.calls.length;
    const started = Date.now();
    expect(await Promise.all([terminalStates(), terminalStates()])).toEqual([["unavailable"], ["unavailable"]]);
    expect(await terminalStates()).toEqual(["unavailable"]);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(listWorkspaces.mock.calls.length - before).toBe(1);
    mode = "works";
    wake();
    await vi.waitFor(async () => expect(await terminalStates()).toEqual(["available"]));
  });

  it("gives up on a hung runtime within a second, closes that connection, and asks again at the next describe", async () => {
    await installApp(home, "term", { permissions: ["terminal.list"] });
    const socketPath = join(home, "runtime.sock");
    let asked = 0;
    let open = 0;
    let answers = false;
    const server = createServer(socket => {
      asked++; open++;
      socket.on("close", () => { open--; }).on("error", () => undefined);
      socket.on("data", data => {
        const { requestId } = JSON.parse(data.subarray(4).toString()) as { requestId: string };
        if (answers) socket.write(encodeSocketFrame({ version: 1, requestId, ok: true, result: [] }));
      });
    });
    await new Promise<void>(resolve => { server.listen(socketPath, resolve); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const gateway = createGateway(home, { streams: true, terminal: new TerminalRuntimeSocketClient({ socketPath }) });
      const state = async () => {
        const answer = await reply(gateway.call("os.describe"));
        return answer.ok && AppOsDescriptionSchema.parse(answer.result).operations.find(({ name }) => name === "terminal.tabs.list")?.state;
      };
      expect(await state()).toBe("unavailable");
      await vi.waitFor(() => expect([asked, open]).toEqual([1, 0]));
      answers = true;
      expect(await state()).toBe("available");
      expect(asked).toBe(2);
    } finally { await new Promise(resolve => { server.close(resolve); }); }
  });

  it("does not ask the runtime for an app without terminal scopes", async () => {
    await installApp(home, "term");
    const listWorkspaces = vi.fn(async () => []);
    await reply(createGateway(home, { streams: true, terminal: { listWorkspaces } }).call("os.describe"));
    expect(listWorkspaces).not.toHaveBeenCalled();
  });
});

describe("os.describe", () => {
  async function states(gateway: ReturnType<typeof createGateway>): Promise<Record<string, string>> {
    const answer = await reply(gateway.call("os.describe"));
    if (!answer.ok) throw new Error(answer.error.code);
    // Domain operations (spec 2773 S7) are described the same way; these tests pin the core ones.
    return Object.fromEntries(AppOsDescriptionSchema.parse(answer.result).operations
      .filter(({ name }) => ENG_635_OPERATIONS.includes(name)).map(({ name, state }) => [name, state]));
  }

  it("describes every registered operation and keeps section 87 authorizations distinct", async () => {
    await installApp(home, "term", { permissions: ["terminal.list", "computeNodes.read"] });
    const gateway = createGateway(home, { terminal: null });
    const answer = await reply(gateway.call("os.describe"));
    if (!answer.ok) throw new Error(answer.error.code);
    const { operations } = AppOsDescriptionSchema.parse(answer.result);
    expect(operations.map(({ name }) => name).sort()).toEqual(Object.keys(APP_OS_OPERATIONS).sort());
    expect(Object.fromEntries(operations.map(({ name, state }) => [name, state]))).toMatchObject({
      "terminal.tabs.list": "unavailable",
      "computeNodes.list": "available",
      "computeNodes.enrollments.decide": "denied",
      "setupImport.targets": "undeclared",
      "setupImport.runs.apply": "denied",
    });
    expect(await reply(gateway.call("computeNodes.unknown"))).toEqual(failure("not_found"));
    expect(await reply(gateway.call("computeNodes.enrollments.decide", { userCode: "K7M4-P9Q2", decision: "approve" }))).toEqual(failure("denied"));
  });

  it("reports denied, undeclared, approval and availability without needing a scope", async () => {
    const gateway = createGateway(home, { streams: true });
    const names = ["permissions.request", "kernel.submit", "terminal.tabs.list", "terminal.events", "terminal.tab.attach"];
    expect(await states(gateway)).toEqual(Object.fromEntries(names.map((name) => [name, "denied"])));
    await installApp(home, "term", { permissions: ["terminal.list"] });
    expect(await states(gateway)).toEqual({
      "permissions.request": "undeclared",
      "kernel.submit": "needs_approval", "terminal.tabs.list": "available", "terminal.events": "available", "terminal.tab.attach": "undeclared",
    });
    await installApp(home, "term", { permissions: ["terminal.control"] });
    await gateway.grant("term", "terminal.control");
    expect(await states(gateway)).toEqual({
      "permissions.request": "available",
      "kernel.submit": "needs_approval", "terminal.tabs.list": "undeclared", "terminal.events": "undeclared", "terminal.tab.attach": "available",
    });
  });

  it("reports what this gateway cannot serve as unavailable", async () => {
    await installApp(home, "term", { permissions: ["terminal.list", "terminal.observe"] });
    expect(await states(createGateway(home))).toMatchObject({ "terminal.tabs.list": "available", "terminal.events": "unavailable" });
    expect(await states(createGateway(home, { streams: true, terminal: null }))).toEqual({
      "permissions.request": "available",
      "kernel.submit": "needs_approval", "terminal.tabs.list": "unavailable", "terminal.events": "unavailable", "terminal.tab.attach": "unavailable",
    });
    await writeFile(join(home, "system/app-os-grants.json"), "{");
    expect(await states(createGateway(home, { streams: true }))).toMatchObject({
      "permissions.request": "unavailable",
      "kernel.submit": "unavailable", "terminal.tabs.list": "available", "terminal.tab.attach": "unavailable",
    });
  });

  it("names an installation and its app together, also right after a replacement, and nothing for an app that cannot use the API", async () => {
    const gateway = createGateway(home);
    const described = async (app: string) => {
      const answer = await reply(gateway.call("os.describe", {}, app));
      if (!answer.ok) throw new Error(answer.error.code);
      const { installation, name } = AppOsDescriptionSchema.parse(answer.result);
      return { installation, name };
    };
    const nothing = { installation: undefined, name: undefined };
    expect(await described("term")).toEqual(nothing);
    await installApp(home, "term", { manifest: { installed_from: { slug: "term", installedAt: "2026-12-01T00:00:00.000Z" } } });
    expect(await described("term")).toEqual(nothing);
    const next = await installApp(home, "term", { dir: "../next", name: "New\n\u202eTerm" });
    const dir = await installApp(home, "term", { name: "Old Term" });
    const old = await described("term");
    expect(old).toEqual({ installation: await installationOf(home, "term"), name: "Old Term" });
    // The app index is still warm from the old app.
    await rename(dir, join(home, "old"));
    await rename(next, dir);
    const current = await described("term");
    expect(current).toEqual({ installation: await installationOf(home, "term"), name: "New Term" });
    expect(current.installation).not.toBe(old.installation);
    await installApp(home, "lite", { dir: "tools/lite" });
    expect((await described("lite")).installation).toBe(await installationOf(home, "tools/lite"));
  });

  it("takes no input", async () => {
    expect(await reply(createGateway(home).call("os.describe", { app: "other" }))).toEqual(failure("invalid_request"));
  });
});

describe("authorize, as the stream socket uses it", () => {
  it("picks the scope from the attach mode and reports a revoke to listeners", async () => {
    await installApp(home, "lite", { dir: "tools/lite", permissions: ["terminal.control"] });
    const { handle, grant, send } = createGateway(home, { streams: true });
    const installation = await installationOf(home, "tools/lite");
    const attach = (mode: string) => handle.authorize("lite", "terminal.tab.attach", {
      ref: { workspaceId: WORKSPACE_ID, tabId: `tt_${"b".repeat(32)}` }, mode, cols: 80, rows: 24,
    }, installation);
    expect(await attach("observe")).toEqual(await challenge("terminal.observe", "tools/lite"));
    await grant("lite", "terminal.observe", "tools/lite");
    expect(await attach("observe")).toMatchObject({ ok: true, app: { identity: "tools/lite" }, scope: "terminal.observe" });
    expect(await attach("control")).toEqual(await challenge("terminal.control", "tools/lite"));
    expect(await handle.authorize("lite", "terminal.tab.attach", { mode: "observe" }, installation)).toEqual(failure("invalid_request"));
    const changed: string[] = [];
    const stop = handle.grants.onChanged((identity) => { changed.push(identity); });
    await send("DELETE", "/api/app-grants/lite/terminal.observe");
    stop();
    expect(changed).toEqual(["tools/lite"]);
    expect(await attach("observe")).toEqual(await challenge("terminal.observe", "tools/lite"));
  });

  it("refuses risky scopes while the grants file is malformed", async () => {
    await installApp(home, "term", { permissions: ["terminal.list"] });
    await writeFile(join(home, "system/app-os-grants.json"), "{}");
    const { handle } = createGateway(home);
    const installation = await installationOf(home, "term");
    expect(await handle.authorize("term", "kernel.submit", { context: "go" }, installation)).toEqual(failure("unavailable"));
    expect(await handle.authorize("term", "terminal.tabs.list", {}, installation)).toMatchObject({ ok: true, scope: "terminal.list" });
  });
});
