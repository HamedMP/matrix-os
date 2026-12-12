import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createStudioHerdrAttachmentConnection, createStudioHerdrDiscovery, createStudioHerdrLaunchReader, registerStudioHerdrDiscoveryIpc } from "@desktop/main/local-terminals/studio-herdr-discovery";
import { createHcSessions } from "@matrix-os/herdr-core-client/sessions";
import { HC_FRAME } from "@matrix-os/herdr-core-client/protocol";
import { windowMayInvoke } from "@desktop/shared/terminal-window";
import { fakeCore } from "./fixtures/fake-herdr-core";

const uid = process.getuid?.() ?? -1;

async function socketAt(path: string): Promise<Server> {
  const server = createServer();
  await new Promise<void>((ready, fail) => { server.once("error", fail); server.listen(path, ready); });
  return server;
}

it("only lists verified local Herdr cores for the main Studio window and keeps exact identities", async () => {
  const root = await mkdtemp(join(tmpdir(), "mx-v1-herdr-"));
  const paths = join(root, "herdr-core");
  await mkdir(paths, { mode: 0o700 });
  const personal = join(paths, "personal.sock");
  const offline = join(paths, "offline.sock");
  const privateMatrix = join(paths, "mx.sock");
  const holder = join(paths, "personal.holder.01234567.sock");
  const servers = await Promise.all([personal, offline, privateMatrix, holder].map(socketAt));
  try {
    await symlink(personal, join(paths, "alias.sock"));
    await writeFile(join(paths, "config.sock"), "not a socket");
    const core = fakeCore();
    core.onCall(({ id, method, params }) => {
      if (method === "server.status") core.reply(id, { result: { core: { id: "67b2ae55" } } });
      if (method !== "terminal.list") return;
      const terminals = [
        { address: "t7", state: "live", created_ms: 123, cwd: "/owner/private", name: "Builder", title: "shell", parent: "t1", labels: { "herdr.space": "sp_2", "herdr.tab": "tb_4", where: "Factory / Build" }, foreground: { name: "codex" } },
        { address: "ci/t7", state: "live", created_ms: 123, name: "Mirrored" },
        { address: "t8", state: "finished", created_ms: 125, name: "Ended" },
        { address: "ci/t8", state: "finished", created_ms: 125, name: "Ended mirror" },
        { address: "t9", state: "live", created_ms: 0, name: "Unverifiable" },
        { address: "t10", state: "live", created_ms: 126, title: "user@machine:~", foreground: { name: "zsh" } },
        { address: "t11", state: "live", created_ms: 127, name: "Shell",
          labels: { "herdr.space": "sp_2", "herdr.tab": "tb_6", where: "Factory / Shell" }, foreground: { name: "zsh" } },
        { address: "t12", state: "live", created_ms: 128, labels: { "herdr.space": "sp_2", where: "Factory" } },
        { address: "t13", state: "live", created_ms: 129, name: "Prompt", title: "Home",
          labels: { "herdr.space": "sp_2", "herdr.tab": "tb_7", where: "Factory / ambiguous / label" } },
        { address: "t14", state: "live", created_ms: 130, name: "Worker",
          labels: { where: "Factory / Legacy worker" } },
        { address: "machine/../t7", state: "live", created_ms: 130, name: "Malformed address" },
      ];
      const visible = params.all === true ? terminals : terminals.filter(({ state }) => state === "live");
      core.reply(id, { result: { terminals: visible, hidden_finished: terminals.length - visible.length } });
    });
    const opened: string[] = [];
    const discover = createStudioHerdrDiscovery({
      home: root, uid, env: { XDG_RUNTIME_DIR: root }, privateSocket: privateMatrix,
      openSocket(path) {
        opened.push(path);
        if (path === personal) return core.socket;
        const error = new Error("Unavailable socket");
        Object.assign(error, { code: "ECONNREFUSED" });
        throw error;
      },
    });
    let invoke: ((event: unknown, payload: unknown) => Promise<unknown>) | undefined;
    registerStudioHerdrDiscoveryIpc({ handle(channel, handler) {
      expect(channel).toBe("studio:herdr-discover"); invoke = handler;
    } }, discover, (event, channel) => (event === "main" || event === "terminal") && windowMayInvoke(event, channel));
    if (!invoke) throw new Error("Discovery is not registered");
    await expect(invoke("terminal", {})).rejects.toThrow("invalid request");
    await expect(invoke("main", { path: personal })).rejects.toThrow("invalid request");
    expect(await invoke("main", {})).toEqual({ status: "ready", sessions: [
      { session: "offline", status: "unavailable" },
      { session: "personal", status: "ready", coreId: "67b2ae55", terminals: [
        { address: "t7", createdAtMs: 123, name: "Builder", parentAddress: "t1", space: { id: "sp_2", name: "Factory" }, tab: { id: "tb_4", name: "Build" }, agent: "codex" },
        { address: "t10", createdAtMs: 126, name: "user@machine:~", space: null, tab: null },
        { address: "t11", createdAtMs: 127, name: "Shell", space: { id: "sp_2", name: "Factory" }, tab: { id: "tb_6", name: "Shell" } },
        { address: "t12", createdAtMs: 128, name: "t12", space: { id: "sp_2", name: "Factory" }, tab: null },
        { address: "t13", createdAtMs: 129, name: "Prompt", space: { id: "sp_2", name: null }, tab: { id: "tb_7", name: null } },
        { address: "t14", createdAtMs: 130, name: "Worker", space: null, tab: null },
      ], omissions: [
        { address: "ci/t7", reason: "remote-source" },
        { address: "t8", reason: "not-live" },
        { address: "ci/t8", reason: "not-live" },
        { address: "t9", reason: "missing-birth" },
        { address: "t10", reason: "unlabelled" },
        { address: "t12", reason: "missing-membership" },
        { address: "t13", reason: "missing-name" },
        { address: "t14", reason: "missing-membership" },
      ], unidentified: 1 },
    ] });
    expect(opened.sort()).toEqual([offline, personal]);
    expect(core.sent.calls.map(({ method, params }) => ({ method, params }))).toEqual([
      { method: "server.status", params: {} }, { method: "terminal.list", params: { all: true } },
    ]);
    expect(core.socket.destroyed).toBe(true);
  } finally {
    await Promise.all(servers.map(server => new Promise<void>((done) => server.close(() => done()))));
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps live pane discovery available when finished omissions reach their limit", async () => {
  const root = await mkdtemp(join(tmpdir(), "mx-v1-herdr-"));
  const path = join(root, "personal.sock");
  const server = await socketAt(path);
  try {
    const finished = Array.from({ length: 513 }, (_, i) => ({ address: `t${i + 1}`, state: "finished" }));
    const live = { address: "t900", state: "live", created_ms: 123, name: "Shell",
      labels: { "herdr.space": "sp_2", "herdr.tab": "tb_4", where: "Factory / Shell" } };
    const core = fakeCore();
    core.onCall(({ id, method, params }) => core.reply(id, { result: method === "server.status"
      ? { core: { id: "67b2ae55" } }
      : { terminals: params.all === true ? [...finished, live] : [live], hidden_finished: params.all === true ? 0 : finished.length } }));
    const discover = createStudioHerdrDiscovery({ home: root, uid, env: { HC_SOCKET: path }, openSocket: () => core.socket });
    expect(await discover()).toEqual({ status: "ready", sessions: [{
      session: "default", status: "ready", coreId: "67b2ae55", truncated: true,
      terminals: [{ address: "t900", createdAtMs: 123, name: "Shell", space: { id: "sp_2", name: "Factory" }, tab: { id: "tb_4", name: "Shell" } }],
      omissions: finished.slice(0, 512).map(({ address }) => ({ address, reason: "not-live" })),
    }] });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

it("reads launch cwd from a freshly verified local Herdr pane without a remote inventory query", async () => {
  const root = await mkdtemp(join(tmpdir(), "mx-v1-herdr-"));
  const path = join(root, "personal.sock");
  const server = await socketAt(path);
  try {
    let coreId = "67b2ae55";
    const pane = { address: "t7", state: "live", created_ms: 123, cwd: "/owner/launch",
      foreground: { cwd: "/owner/different-checkout" } };
    const cores: ReturnType<typeof fakeCore>[] = [];
    const read = createStudioHerdrLaunchReader({ home: root, uid, env: { HC_SOCKET: path, HC_SESSION: "personal" },
      openSocket(openedPath) {
        expect(openedPath).toBe(path);
        const core = fakeCore();
        cores.push(core);
        core.onCall(({ id, method }) => core.reply(id, { result: method === "server.status" ? { core: { id: coreId } } : pane }));
        return core.socket;
      },
    });
    const ref = { session: "personal", coreId, address: "t7", createdAtMs: 123 };
    await expect(read({ ...ref, address: "ci/t7" })).resolves.toBeNull();
    await expect(read({ ...ref, session: "other" })).resolves.toBeNull();
    expect(cores).toHaveLength(0);

    await expect(read(ref)).resolves.toEqual({ cwd: "/owner/launch" });
    expect(cores[0]?.sent.calls.map(({ method, params }) => ({ method, params }))).toEqual([
      { method: "server.status", params: {} }, { method: "terminal.get", params: { terminal: "t7" } },
    ]);

    pane.created_ms = 124;
    await expect(read(ref)).resolves.toBeNull();
    pane.created_ms = 123;
    pane.address = "t8";
    await expect(read(ref)).resolves.toBeNull();
    pane.address = "t7";
    pane.state = "finished";
    await expect(read(ref)).resolves.toBeNull();
    pane.state = "live";
    pane.cwd = "../invalid";
    await expect(read(ref)).resolves.toBeNull();
    coreId = "deadbeef";
    await expect(read(ref)).resolves.toBeNull();
    expect(cores.at(-1)?.sent.calls.map(({ method }) => method)).toEqual(["server.status"]);
    expect(cores).toHaveLength(6);
    expect(cores.every(({ socket }) => socket.destroyed)).toBe(true);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

it("reads the owner state fallback and refuses a shared runtime directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "mx-v1-herdr-"));
  await mkdir(join(root, "herdr-core", "default"), { recursive: true, mode: 0o700 });
  const socket = join(root, "herdr-core", "default", "default.sock");
  const server = await socketAt(socket);
  const openSocket = (path: string) => {
    expect(path).toBe(socket);
    const core = fakeCore();
    core.onCall(({ id, method }) => core.reply(id, { result: method === "server.status" ? { core: { id: "67b2ae55" } } : { terminals: [] } }));
    return core.socket;
  };
  try {
    const discovery = createStudioHerdrDiscovery({ home: root, uid, env: { XDG_STATE_HOME: root }, openSocket, loginRuntimeDir: join(root, "no-run") });
    expect(await discovery()).toEqual({ status: "ready", sessions: [{ session: "default", status: "ready", coreId: "67b2ae55", terminals: [] }] });
    await chmod(join(root, "herdr-core"), 0o777);
    const invalid = createStudioHerdrDiscovery({ home: root, uid, env: { XDG_RUNTIME_DIR: root }, openSocket });
    expect(await invalid()).toEqual({ status: "unavailable" });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

it("applies the external source exclusions to overrides and still accepts a custom socket", async () => {
  const root = await mkdtemp(join(tmpdir(), "mx-v1-herdr-"));
  const runtime = join(root, "runtime");
  const alias = join(root, "alias");
  const dir = join(runtime, "herdr-core");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await symlink(runtime, alias);
  const privateSocket = join(dir, "mx.sock");
  const holder = join(dir, "personal.holder.01234567.sock");
  const legacyHolder = join(dir, "personal.holder.sock");
  const reserved = join(dir, "matrix-managed.sock");
  const custom = join(dir, "custom.endpoint");
  const servers = await Promise.all([privateSocket, holder, legacyHolder, reserved, custom].map(socketAt));
  const opened: string[] = [];
  function discover(path: string, session = "personal") {
    return createStudioHerdrDiscovery({
      home: root, uid, privateSocket, env: { HC_SOCKET: path, HC_SESSION: session },
      openSocket(path) {
        opened.push(path);
        const core = fakeCore();
        core.onCall(({ id, method }) => core.reply(id, {
          result: method === "server.status" ? { core: { id: "67b2ae55" } } : { terminals: [] },
        }));
        return core.socket;
      },
    })();
  }
  try {
    for (const [path, session] of [
      [join(alias, "herdr-core", "mx.sock"), "personal"], [holder, "personal"], [legacyHolder, "personal"],
      [reserved, "personal"], [custom, "matrix-managed"],
    ]) {
      expect(await discover(path, session)).toEqual({ status: "ready", sessions: [] });
    }

    expect(await discover(custom)).toEqual({ status: "ready", sessions: [
      { session: "personal", status: "ready", coreId: "67b2ae55", terminals: [] },
    ] });
    expect(opened).toEqual([custom]);
  } finally {
    await Promise.all(servers.map(server => new Promise<void>((done) => server.close(() => done()))));
    await rm(root, { recursive: true, force: true });
  }
});

it("pins a Studio attachment to the exact local profile, core and birth", async () => {
  const root = await mkdtemp(join(tmpdir(), "mx-v1-herdr-attach-"));
  const path = join(root, "personal.sock");
  const server = await socketAt(path);
  const profileId = "8d6448d3-e8d6-4b9e-8e88-148104ff45bd";
  const ref = { profileId, session: "personal", coreId: "67b2ae55", address: "t7", createdAtMs: 123 };
  let observedCore = ref.coreId;
  let observedBirth = ref.createdAtMs;
  const connections: ReturnType<typeof fakeCore>[] = [];
  try {
    const open = createStudioHerdrAttachmentConnection({
      home: root, uid, profileId: async () => profileId, env: { HC_SOCKET: path, HC_SESSION: ref.session },
      openSocket(openedPath) {
        expect(openedPath).toBe(path);
        const remote = fakeCore();
        connections.push(remote);
        remote.onCall(({ id, method }) => remote.reply(id, { result: method === "server.status"
          ? { core: { id: observedCore } }
          : method === "terminal.get"
            ? { address: ref.address, state: "live", created_ms: observedBirth }
            : { channel: 4 } }));
        return remote.socket;
      },
    });
    await expect(open({ ...ref, profileId: "0cd28d09-4d79-43aa-86d8-28934d2976cd" })).rejects.toThrow();
    await expect(open({ ...ref, address: "ci/t7" })).rejects.toThrow();
    expect(connections).toHaveLength(0);

    const closed: number[] = [];
    const output: string[] = [];
    const panes = createHcSessions({ ensure: async () => { throw new Error("private Matrix core must not be used"); } }, {
      output: (_id, data) => output.push(data), closed: (id) => closed.push(id),
    });
    const attach = () => panes.attach(ref.address, { cols: 80, rows: 24 }, { openOwnedConnection: () => open(ref) });
    const first = await attach();
    expect(connections[0]?.sent.calls.map(({ method, params }) => [method, params])).toEqual([
      ["server.status", {}], ["terminal.get", { terminal: ref.address }],
      ["terminal.attach", { terminal: ref.address, cols: 80, rows: 24, history: 2_000 }],
    ]);
    connections[0]?.stream(4, HC_FRAME.DATA, Buffer.from("retained replay"));
    expect(output).toEqual(["retained replay"]);
    panes.connectionLost();
    expect(panes.input(first, "still connected", false)).toBe(true);
    panes.detach(first);
    expect(connections[0]?.socket.destroyed).toBe(true);

    const reopened = await attach();
    expect(reopened).not.toBe(first);
    connections[1]?.stream(4, HC_FRAME.DATA, Buffer.from("fresh after reopen"));
    expect(output).toEqual(["retained replay", "fresh after reopen"]);
    connections[1]?.socket.emit("close");
    expect(closed).toEqual([reopened]);

    observedBirth += 1;
    await expect(attach()).rejects.toThrow();
    expect(connections[2]?.sent.calls.map(({ method }) => method)).toEqual(["server.status", "terminal.get"]);
    expect(connections[2]?.socket.destroyed).toBe(true);

    observedCore = "96f7ae01";
    await expect(attach()).rejects.toThrow();
    expect(connections[3]?.sent.calls.map(({ method }) => method)).toEqual(["server.status"]);
    expect(connections[3]?.socket.destroyed).toBe(true);
    expect(panes.attached()).toBe(0);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
