import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, mkdirSync, chmodSync, realpathSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeFrame, HC_FRAME } from "@matrix-os/herdr-core-client/protocol";
import { fakeCore } from "./fixtures/fake-herdr-core";
import { createAttachmentSlots, DEFAULT_MAX_ATTACHMENTS } from "@matrix-os/herdr-core-client/sessions";
import { createLocalTerminalHost, localShellEnv, type LocalTerminalHostOptions } from "@desktop/main/local-terminals/host";
import { localLoginShell, resolveLocalTerminalRuntime, startLocalTerminalCore } from "@desktop/main/local-terminals/runtime";
import { LOCAL_TERMINAL_VERSION } from "@desktop/shared/local-terminals";

describe("local shell environment", () => {
  it("passes only the allowlist to the core and its shells", () => {
    expect(localShellEnv({
      HOME: "/Users/neo", USER: "neo", SHELL: "/bin/zsh", PATH: "/usr/bin", LANG: "en_US.UTF-8", LC_ALL: "C", TMPDIR: "/tmp/x",
      SSH_AUTH_SOCK: "/tmp/agent", MATRIX_API_ORIGIN: "x", OPERATOR_GATEWAY_URL: "x", ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: "--inspect", VITE_KEY: "x", POSTHOG_KEY: "x", CLERK_SECRET_KEY: "x", GITHUB_TOKEN: "x", ANTHROPIC_API_KEY: "x",
      XDG_CONFIG_HOME: "/elsewhere", undefinedValue: undefined,
    })).toEqual({ HOME: "/Users/neo", USER: "neo", SHELL: "/bin/zsh", PATH: "/usr/bin", LANG: "en_US.UTF-8", LC_ALL: "C",
      TMPDIR: "/tmp/x", SSH_AUTH_SOCK: "/tmp/agent" });
  });
});

describe("local status reporter", () => {
  it("installs a private executable reporter and emits herdr's actual OSC format", async () => {
    const { installLocalStatusReporter } = await import("@desktop/main/local-terminals/status-reporter");
    const root = scratchDir("mx-status-");
    const bin = await installLocalStatusReporter(root);
    const executable = join(bin, "matrix-status");
    expect(statSync(executable).mode & 0o777).toBe(0o700);
    expect(execFileSync(executable, ["blocked", "approve v2?"], { encoding: "utf8" }))
      .toBe("\x1b]7501;state=blocked:msg=YXBwcm92ZSB2Mj8=\x1b\\");
    expect(() => execFileSync(executable, ["bogus"], { stdio: "ignore" })).toThrow();
    expect(() => execFileSync(executable, ["blocked", "x".repeat(201)], { stdio: "ignore" })).toThrow();
  });
});

describe("local terminal shell", () => {
  it("uses SHELL, then the account's login shell, and /bin/sh only as a last resort", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(localLoginShell({ SHELL: "/bin/zsh" }, () => "/bin/bash")).toBe("/bin/zsh");
    // Opened from the Dock: no SHELL in the environment.
    expect(localLoginShell({}, () => "/opt/homebrew/bin/fish")).toBe("/opt/homebrew/bin/fish");
    expect(localLoginShell({ SHELL: "" }, () => "/bin/zsh")).toBe("/bin/zsh");
    expect(localLoginShell({ SHELL: "zsh" }, () => null)).toBe("/bin/sh");
    expect(localLoginShell({}, () => "relative/shell")).toBe("/bin/sh");
    expect(localLoginShell({}, () => { throw new Error("no passwd entry"); })).toBe("/bin/sh");
  });
});

describe("local terminal runtime location", () => {
  const base = { resourcesPath: "/app/resources", userData: "/Users/neo/Library/Application Support/Matrix OS", home: "/Users/neo" };
  it("uses only the bundled binary in a packaged app, ignoring any override", () => {
    const runtime = resolveLocalTerminalRuntime({ ...base, isPackaged: true, env: { MATRIX_DESKTOP_HC_PATH: "/usr/local/bin/hc" }, exists: () => true });
    expect(runtime.binaryPath).toBe("/app/resources/herdr/hc");
    expect(resolveLocalTerminalRuntime({ ...base, isPackaged: true, env: { MATRIX_DESKTOP_HC_PATH: "/usr/local/bin/hc" }, exists: () => false }).binaryPath).toBeNull();
  });
  it("allows an explicit absolute path in development and never searches PATH", () => {
    expect(resolveLocalTerminalRuntime({ ...base, isPackaged: false, env: { MATRIX_DESKTOP_HC_PATH: "/opt/hc" }, exists: () => false }).binaryPath).toBe("/opt/hc");
    expect(resolveLocalTerminalRuntime({ ...base, isPackaged: false, env: { MATRIX_DESKTOP_HC_PATH: "hc", PATH: "/usr/bin" }, exists: () => false }).binaryPath).toBeNull();
  });
  it("offers the bundled licence notices only when they ship inside the app", () => {
    const shipped = resolveLocalTerminalRuntime({ ...base, isPackaged: true, env: {}, exists: () => true });
    expect(shipped.noticesPath).toBe("/app/resources/herdr/NOTICES.txt");
    const dev = resolveLocalTerminalRuntime({ ...base, isPackaged: false, env: { MATRIX_DESKTOP_HC_PATH: "/opt/hc" }, exists: () => false });
    expect(dev.noticesPath).toBeNull();
  });
  it("keeps sockets in a short per-profile directory and state under userData", () => {
    const runtime = resolveLocalTerminalRuntime({ ...base, isPackaged: true, env: {}, exists: () => true });
    expect(runtime.runtimeDir).toMatch(/^\/Users\/neo\/\.matrixos\/dt\/[0-9a-f]{8}$/);
    expect(runtime.dataDir).toBe(`${base.userData}/herdr`);
    expect(resolveLocalTerminalRuntime({ ...base, userData: "/other", isPackaged: true, env: {}, exists: () => true }).runtimeDir).not.toBe(runtime.runtimeDir);
  });
});

// Every temporary directory a test makes is removed when that test ends.
const scratch: string[] = [];
function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("local terminal host preconditions", () => {
  const sink = { output: vi.fn(), closed: vi.fn() };
  function options(overrides: Partial<LocalTerminalHostOptions>): LocalTerminalHostOptions {
    const root = scratchDir("mx-host-");
    return { binaryPath: process.execPath, expectedVersion: LOCAL_TERMINAL_VERSION, runtimeDir: join(root, "r"), dataDir: join(root, "d"),
      home: root, shell: "/bin/sh", env: {}, uid: userInfo().uid,
      startCore: vi.fn(async () => { throw new Error("no core"); }), openSocket: (path) => connect(path), ...overrides };
  }
  it("reports not-installed, without starting anything, when no binary is installed", async () => {
    const opts = options({ binaryPath: null });
    const host = createLocalTerminalHost(opts, sink);
    await expect(host.list()).rejects.toThrow();
    expect(host.status()).toBe("not-installed");
    expect(opts.startCore).not.toHaveBeenCalled();
  });
  it("refuses directories owned by another user, for sockets and for state alike", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const opts = options({ uid: userInfo().uid + 1 });
    const host = createLocalTerminalHost(opts, sink);
    await expect(host.list()).rejects.toThrow("not private");
    expect(host.status()).toBe("unavailable");
    expect(opts.startCore).not.toHaveBeenCalled();

    const state = options({});
    mkdirSync(state.dataDir); chmodSync(state.dataDir, 0o755);
    await expect(createLocalTerminalHost(state, sink).list()).rejects.toThrow("not private");
    expect(state.startCore).not.toHaveBeenCalled();
  });
  it("refuses a socket directory that is a symlink or open to other users", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const linked = options({});
    const target = scratchDir("mx-target-");
    symlinkSync(target, linked.runtimeDir);
    await expect(createLocalTerminalHost(linked, sink).list()).rejects.toThrow();
    expect(linked.startCore).not.toHaveBeenCalled();

    const open = options({});
    mkdirSync(open.runtimeDir); chmodSync(open.runtimeDir, 0o755);
    await expect(createLocalTerminalHost(open, sink).list()).rejects.toThrow();
    expect(open.startCore).not.toHaveBeenCalled();
  });
  it("refuses a socket path the operating system cannot hold", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const opts = options({});
    const host = createLocalTerminalHost({ ...opts, runtimeDir: join(opts.home, "x".repeat(90)) }, sink);
    await expect(host.list()).rejects.toThrow();
    expect(opts.startCore).not.toHaveBeenCalled();
  });
  it("stops restarting a core that keeps failing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const opts = options({});
    const host = createLocalTerminalHost(opts, sink);
    for (let attempt = 0; attempt < 5; attempt += 1) await host.list().catch(() => undefined);
    expect(opts.startCore).toHaveBeenCalledTimes(3);
  });
});

/** A socket on which nothing is listening, as the operating system reports it. */
function deadSocket(code: string) {
  const socket = new EventEmitter() as EventEmitter & { write(): void; destroy(): void };
  socket.write = () => undefined;
  socket.destroy = () => undefined;
  queueMicrotask(() => socket.emit("error", Object.assign(new Error(code), { code })));
  return socket;
}

describe("local terminal host against a scripted core", () => {
  type Call = { id: number; method: string; params: Record<string, unknown> };
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });

  function start(script: (core: ReturnType<typeof fakeCore>, call: Call) => void, overrides: Partial<LocalTerminalHostOptions> = {}) {
    const root = scratchDir("mx-host-");
    const cores: Array<ReturnType<typeof fakeCore>> = [];
    const sink = { output: vi.fn(), closed: vi.fn() };
    const opts: LocalTerminalHostOptions = {
      binaryPath: process.execPath, expectedVersion: LOCAL_TERMINAL_VERSION, runtimeDir: join(root, "r"), dataDir: join(root, "d"),
      home: root, shell: "/bin/zsh", uid: userInfo().uid,
      env: { HOME: root, PATH: "/usr/bin", GITHUB_TOKEN: "secret", MATRIX_API_ORIGIN: "x" },
      startCore: vi.fn(async () => undefined),
      openSocket: () => {
        const core = fakeCore();
        core.onCall((call) => script(core, call));
        cores.push(core);
        return core.socket;
      },
      // The user's shell finds every agent unless a test says otherwise; no real login shell runs here.
      detectAgents: async () => ({ agents: { claude: true, codex: true, opencode: true, pi: true }, folders: {} }),
      ...overrides,
    };
    return { host: createLocalTerminalHost(opts, sink), sink, opts, cores, root };
  }

  describe("saved SSH folder read binding", () => {
    const ci = { name: "ci", id: "fedcba1234567890", target: "tailscale ssh ci", via: true, session: "mx", state: "connected" };
    const directoryCommand = ["python3", "-c", "fixture script", "projects/a folder"] as const;
    const reply = { code: 0, stdout: Buffer.from("fixture listing").toString("base64"), stderr: "", timed_out: false, truncated: false, ms: 1 };

    function savedMachine() {
      let machines: Array<typeof ci & { temporary?: boolean }> = [ci];
      let local = { id: "0123456789abcdef", name: "desktop" };
      let beforeReply: (() => void) | undefined;
      const executions: Call["params"][] = [];
      const h = start((core, call) => {
        if (call.method === "server.status") core.reply(call.id, { result: { core: local } });
        if (call.method === "machine.list") core.reply(call.id, { result: { machines } });
        if (call.method === "machine.exec") {
          executions.push(call.params);
          beforeReply?.();
          core.reply(call.id, { result: reply });
        }
      });
      return { ...h, executions, changeMachines: (next: typeof machines) => { machines = next; },
        changeLocal: (next: typeof local) => { local = next; }, onExec: (callback: () => void) => { beforeReply = callback; } };
    }

    it("routes signed-out ci through the existing private core by verified core ID and keeps a stable binding for paging", async () => {
      const { host, executions, cores, opts } = savedMachine();
      try {
        const request = () => host.withSavedSshRead("ssh:ci", async ({ bindingId, run }) => ({ bindingId, result: await run(directoryCommand) }));
        const first = await request();
        expect(first.bindingId).toBeTruthy();
        expect(first.bindingId).not.toContain(ci.target);
        expect(first.result).toEqual(reply);
        expect(await request()).toEqual(first);
        expect(executions).toEqual([
          { on: ci.id, argv: directoryCommand, timeout: expect.any(Number) },
          { on: ci.id, argv: directoryCommand, timeout: expect.any(Number) },
        ]);
        expect(cores).toHaveLength(1);
        expect(opts.startCore).not.toHaveBeenCalled();
      } finally { host.dispose(); }
    });

    it("rejects temporary, login-required, offline and shadowed machine identities before any command", async () => {
      const { host, changeMachines, changeLocal, executions } = savedMachine();
      try {
        const request = () => host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand));
        for (const [machines, code] of [
          [[{ ...ci, temporary: true }], "unavailable"],
          [[{ ...ci, state: "needs_login" }], "ssh_auth_required"],
          [[{ ...ci, state: "unreachable" }], "offline"],
          [[ci, { ...ci, name: ci.id, id: "8888888888888888" }], "target_changed"],
        ] as const) {
          changeMachines([...machines]);
          await expect(request()).rejects.toMatchObject({ code });
        }
        changeMachines([ci]);
        changeLocal({ id: "0123456789abcdef", name: ci.id });
        await expect(request()).rejects.toMatchObject({ code: "target_changed" });
        expect(executions).toEqual([]);
      } finally { host.dispose(); }
    });

    it("rejects a replaced alias at dispatch and a changed route before publishing the reply", async () => {
      const { host, changeMachines, onExec, executions } = savedMachine();
      try {
        await expect(host.withSavedSshRead("ssh:ci", ({ run }) => {
          changeMachines([{ ...ci, id: "8888888888888888" }]);
          return run(directoryCommand);
        })).rejects.toMatchObject({ code: "target_changed" });
        expect(executions).toEqual([]);
        changeMachines([ci]);
        onExec(() => changeMachines([{ ...ci, session: "different" }]));
        await expect(host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand))).rejects.toMatchObject({ code: "target_changed" });
        expect(executions).toHaveLength(1);
      } finally { host.dispose(); }
    });

    it("retires an in-flight reply and paging binding on private core disconnect", async () => {
      const { host, cores, onExec, executions } = savedMachine();
      try {
        const binding = () => host.withSavedSshRead("ssh:ci", async ({ bindingId }) => bindingId);
        const old = await binding();
        onExec(() => cores[0]!.socket.emit("close"));
        await expect(host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand))).rejects.toMatchObject({ code: "target_changed" });
        expect(cores).toHaveLength(1);
        expect(executions).toHaveLength(1);
        expect(await binding()).not.toBe(old);
        expect(cores).toHaveLength(2);
      } finally { host.dispose(); }
    });

    it("discards a reply after cancellation and spends no second command on the retired request", async () => {
      const { host, onExec, executions } = savedMachine();
      const controller = new AbortController();
      onExec(() => controller.abort());
      try {
        const request = () => host.withSavedSshRead("ssh:ci", ({ run }) => run(directoryCommand), controller.signal);
        await expect(request()).rejects.toMatchObject({ name: "AbortError" });
        await expect(request()).rejects.toMatchObject({ name: "AbortError" });
        expect(executions).toHaveLength(1);
      } finally { host.dispose(); }
    });
  });

  it("ends exact local and SSH addresses and only acknowledges a matching finished observation", async () => {
    const proof = { createdAtMs: 1234, foreground: { name: "zsh" } };
    type Observation = { address: string; state: "live" | "finished"; created_ms?: number; foreground?: { name: string } };
    let live: Observation = { address: "t7", state: "live", created_ms: 1234, foreground: { name: "zsh" } };
    let result: Observation = { ...live, state: "finished" };
    let readError = false;
    let killError = false;
    const killed: unknown[] = [];
    const { host, cores } = start((core, call) => {
      if (call.method === "terminal.list") core.reply(call.id, { result: { terminals: [live] } });
      if (call.method === "terminal.get") core.reply(call.id, readError ? { error: { code: "not_found", message: "Terminal missing" } } : { result: live });
      if (call.method === "terminal.kill") {
        killed.push(call.params.terminal);
        core.reply(call.id, killError ? { error: { code: "unavailable", message: "Offline" } } : { result });
      }
    });
    try {
      await host.list();
      expect(await host.endFocused("t7", proof)).toBe(true);
      expect(killed).toEqual(["t7"]);
      expect(cores).toHaveLength(1);
      live = { ...live, created_ms: 1235 };
      expect(await host.endFocused("t7", proof)).toBe(false);
      expect(killed).toEqual(["t7"]);

      live = { address: "ci/t7", state: "live" };
      result = { ...live };
      expect(await host.endFocused("ci/t7", proof)).toBe(false);
      result = { address: "t7", state: "finished" };
      expect(await host.endFocused("ci/t7", proof)).toBe(false);
      result = { address: "ci/t7", state: "finished", created_ms: 1244 };
      expect(await host.endFocused("ci/t7", proof)).toBe(false);
      result = { address: "ci/t7", state: "finished" };
      killError = true;
      await expect(host.endFocused("ci/t7", proof)).rejects.toThrow();
      killError = false;
      expect(await host.endFocused("ci/t7", proof)).toBe(true);
      expect(await host.endFocused("ci/t7", {})).toBe(true);
      expect(killed).toEqual(["t7", "ci/t7", "ci/t7", "ci/t7", "ci/t7", "ci/t7", "ci/t7"]);
      readError = true;
      await expect(host.endFocused("ci/t7", proof)).rejects.toThrow();
      expect(killed).toHaveLength(7);
      expect(cores).toHaveLength(1);
    } finally { host.dispose(); }
  });

  it("refuses a known unconfirmed foreground change before ending the exact SSH pane", async () => {
    const live = { address: "ci/t7", state: "live", foreground: { name: "vim" } };
    const { host, cores } = start((core, call) => {
      if (call.method === "terminal.list") core.reply(call.id, { result: { terminals: [] } });
      if (call.method === "terminal.get") core.reply(call.id, { result: live });
      if (call.method === "terminal.kill") core.reply(call.id, { result: { ...live, state: "finished" } });
    });
    try {
      await host.list();
      expect(await host.endFocused("ci/t7", { foreground: { name: "zsh" } })).toBe(false);
      expect(await host.endFocused("ci/t7", { foreground: { name: "codex" } })).toBe(false);
      expect(await host.endFocused("ci/t7", {})).toBe(false);
      expect(cores[0]?.sent.calls.filter(({ method }) => method === "terminal.kill")).toHaveLength(0);
      expect(await host.endFocused("ci/t7", { foreground: { name: "vim" } })).toBe(true);
      expect(cores[0]?.sent.calls.filter(({ method }) => method === "terminal.kill")).toHaveLength(1);
    } finally { host.dispose(); }
  });

  it("does not redial or kill a replacement core after guarded End preflight", async () => {
    const live = { address: "t7", state: "live", created_ms: 1234, foreground: { name: "zsh" } };
    const { host, cores } = start((core, call) => {
      if (call.method === "terminal.list") core.reply(call.id, { result: { terminals: [live] } });
      if (call.method === "terminal.get") {
        core.reply(call.id, { result: live });
        core.socket.emit("close");
      }
    });
    try {
      await host.list();
      expect(await host.endFocused("t7", { createdAtMs: 1234, foreground: { name: "zsh" } })).toBe(false);
      expect(cores).toHaveLength(1);
      expect(cores[0]?.sent.calls.some(({ method }) => method === "terminal.kill")).toBe(false);
    } finally { host.dispose(); }
  });

  const listing = (terminals: unknown[]) => (core: ReturnType<typeof fakeCore>, call: Call) => {
    if (call.method === "terminal.list") core.reply(call.id, { result: { terminals } });
  };

  // Spec 2706 layer 4: status follows herdr-core's events, and "seen" is Herdr's own label.
  function fakeEvents(facts: Array<Record<string, unknown>>) {
    const state = { started: 0, stopped: 0, onChange: null as null | ((facts: unknown[]) => void) };
    return {
      state,
      createEvents: (options: { onChange(facts: unknown[]): void }) => {
        state.onChange = options.onChange;
        return {
          start: () => { state.started += 1; },
          stop: () => { state.stopped += 1; },
          facts: () => facts,
          fact: (id: string) => facts.find((fact) => fact.id === id),
        } as never;
      },
    };
  }

  it("follows status only once the core runs, and stops when told", async () => {
    const events = fakeEvents([{ id: "t1", title: "zsh", status: null, statusAt: null, turn: 0, seenTurn: null, finished: false }]);
    const { host, sink } = start(listing([]), { createEvents: events.createEvents as never });
    const facts = vi.fn();
    Object.assign(sink, { facts });
    expect(await host.watch()).toEqual([expect.objectContaining({ id: "t1" })]);
    expect(events.state.started).toBe(1);
    events.state.onChange?.([]);
    expect(facts).toHaveBeenCalledWith([]);
    host.unwatch();
    expect(events.state.stopped).toBe(1);
  });

  // Fault detected (Greptile, #3566): a window closed while the core was starting left the events client running.
  it("does not start following when the window left while the core was starting", async () => {
    const events = fakeEvents([]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { host } = start(listing([]), {
      createEvents: events.createEvents as never,
      startCore: vi.fn(async () => { await gate; }),
      openSocket: (() => { let dials = 0; const live = fakeCore(); return () => (dials++ === 0 ? deadSocket("ENOENT") : live.socket); })(),
    });
    const watching = host.watch();
    host.unwatch();
    release();
    await expect(watching).rejects.toThrow("watch ended");
    expect(events.state.started).toBe(0);
  });

  it("marks seen with Herdr's turn label, or the finished label once a terminal ended", async () => {
    const events = fakeEvents([
      { id: "t1", title: "claude", status: "done", statusAt: 1, turn: 7, seenTurn: 6, finished: false },
      { id: "t2", title: "tests", status: null, statusAt: 1, turn: 2, seenTurn: null, finished: true, finishedSeen: false },
    ]);
    const labels: unknown[] = [];
    const { host } = start((core, call) => {
      if (call.method === "terminal.label") { labels.push(call.params); core.reply(call.id, { result: {} }); }
    }, { createEvents: events.createEvents as never });
    await host.seen("t1");
    await host.seen("t2");
    expect(labels).toEqual([
      { terminal: "t1", labels: { "herdr.seen": "7" } },
      { terminal: "t2", labels: { "matrix.seen.finished": "1" } },
    ]);
    await expect(host.seen("t9")).rejects.toThrow("not listed");
  });

  it.each(["t1j0", "t3m4", "t15j", "mac/t15j"])("creates a terminal with interleaved core address %s", async (address) => {
    const { host } = start((core, call) => {
      if (call.method === "terminal.run") core.reply(call.id, { result: { address } });
    });
    try {
      const launch = address.startsWith("mac/") ? { machine: "mac" } : {};
      expect(await host.create({ cols: 80, rows: 24 }, launch)).toBe(address);
    } finally { host.dispose(); }
  });

  // Spec 2706 layer 7.
  it("starts a shell on an added machine and an ssh login terminal with a fixed argv", async () => {
    const runs: Array<Record<string, unknown>> = [];
    let next = 3;
    const { host } = start((core, call) => {
      if (call.method === "terminal.run") { runs.push(call.params); core.reply(call.id, { result: { address: runs.length === 1 ? `t${next++}` : `t${next++}` } }); }
    });
    expect(await host.create({ cols: 80, rows: 24 }, { machine: "vps" })).toBe("vps/t3");
    expect(runs[0]).toEqual({ on: "vps", size: { cols: 80, rows: 24 }, no_parent: true, no_notify: true, wait: false });
    expect(await host.sshLogin("can@10.0.0.7:2222", { cols: 80, rows: 24 })).toBe("t4");
    expect(runs[1]).toMatchObject({ labels: { "matrix.title": "ssh can@10.0.0.7:2222" } });
    const argv = runs[1]!.argv as string[];
    // Fault detected (Greptile, #3570): OpenSSH does not read a trailing :port.
    expect(argv.slice(argv.indexOf("ssh"))).toEqual(["ssh", "-p", "2222", "--", "can@10.0.0.7"]);
  });

  it("removes a finished terminal with herdr-core's terminal.rm", async () => {
    const calls: unknown[] = [];
    const { host } = start((core, call) => {
      if (call.method === "terminal.rm") { calls.push(call.params); core.reply(call.id, { result: { removed: true } }); }
    });
    await host.remove("vps/t3");
    expect(calls).toEqual([{ terminal: "vps/t3" }]);
  });

  it("lists live terminals with safe titles, and one malformed entry does not hide the rest", async () => {
    const { host } = start(listing([
      { address: "t1", state: "live", title: "\u202Egnp.exe\u0007 build", status: { state: "blocked", message: "free text" } },
      { address: "t2", state: "live", title: "x".repeat(5_000), status: { state: "made-up" } },
      { address: "t3", state: "live", title: 42, name: "named" },
      { address: "t4", state: "exited", title: "gone" },
      { address: "../../etc", state: "live" },
      "not an object",
    ]));
    expect(await host.list()).toEqual([
      { id: "t1", title: "gnp.exe build", status: "blocked" },
      { id: "t2", title: "x".repeat(256), status: null },
      { id: "t3", title: "named", status: null },
    ]);
    expect(host.status()).toBe("ready");
  });

  it("starts a core only when nothing is listening, and gives it the allowlisted environment", async () => {
    let dials = 0;
    const live = start(listing([]));
    const fresh = start(listing([]), { openSocket: () => (dials++ === 0 ? deadSocket("ENOENT") : live.opts.openSocket("")) });
    expect(await fresh.host.list()).toEqual([]);
    expect(fresh.opts.startCore).toHaveBeenCalledTimes(1);
    const env = vi.mocked(fresh.opts.startCore).mock.calls[0]![1];
    expect(env).toEqual({
      HOME: fresh.root, PATH: "/usr/bin", HC_SESSION: "mx",
      XDG_STATE_HOME: join(fresh.root, "d/state"), XDG_CONFIG_HOME: join(fresh.root, "d/config"), XDG_RUNTIME_DIR: join(fresh.root, "r"),
    });

    // A core that is there but refuses the connection is not started over.
    const refused = start(listing([]), { openSocket: () => deadSocket("EACCES") });
    await expect(refused.host.list()).rejects.toThrow();
    expect(refused.opts.startCore).not.toHaveBeenCalled();
    expect(refused.host.status()).toBe("unavailable");
  });

  // An app update replaces the bundled binary while the previous app's core keeps
  // running with its terminals. That older core is asked for herdr-core's planned
  // restart (programs keep running, the next core adopts them), then the bundled
  // core is started. A newer or unknown core is reported and never restarted over.
  function runningCore(version: string, calls: string[], methods = ["terminal.list", "server.restart"]) {
    const core = fakeCore({ version, hello: { result: {
      version, generation: 1, framed: true, features: ["framed", "attach"], methods, core: {},
    } } });
    core.onCall((call) => {
      calls.push(call.method);
      if (call.method === "server.restart") { core.reply(call.id, { result: { stopped: true } }); queueMicrotask(() => core.socket.emit("close")); }
    });
    return core.socket;
  }

  it("bundles the herdr-core version the app requires", () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, "../../desktop/herdr-core.json"), "utf8")) as { version: string };
    expect(LOCAL_TERMINAL_VERSION).toBe("0.1.23");
    expect(manifest.version).toBe(LOCAL_TERMINAL_VERSION);
  });

  it.each(["0.1.19", "0.1.22"])("hands an older %s core's terminals to the bundled core with a planned restart", async (version) => {
    const calls: string[] = [];
    let dials = 0;
    const live = start(listing([{ address: "t1", state: "live", title: "zsh" }]));
    const updated = start(listing([]), {
      openSocket: () => (dials++ < 2 ? runningCore(version, calls) : live.opts.openSocket("")),
    });
    expect((await updated.host.list()).map((terminal) => terminal.id)).toEqual(["t1"]);
    expect(calls).toEqual(["server.restart"]);
    expect(updated.opts.startCore).toHaveBeenCalledTimes(1);
    expect(updated.host.status()).toBe("ready");
  });

  it("never restarts over a core newer than the bundled one, or one off the 0.1 line", async () => {
    for (const version of ["0.1.999", "0.2.0", "dev"]) {
      const calls: string[] = [];
      const newer = start(listing([]), { openSocket: () => runningCore(version, calls) });
      await expect(newer.host.list(), version).rejects.toThrow();
      expect(newer.host.status(), version).toBe("version-mismatch");
      expect(calls, version).toEqual([]);
      expect(newer.opts.startCore, version).not.toHaveBeenCalled();
    }
  });

  it("leaves an older core that offers no planned restart running and reports the mismatch", async () => {
    const calls: string[] = [];
    const older = start(listing([]), { openSocket: () => runningCore("0.1.19", calls, ["terminal.list"]) });
    await expect(older.host.list()).rejects.toThrow();
    expect(older.host.status()).toBe("version-mismatch");
    expect(calls).toEqual([]);
    expect(older.opts.startCore).not.toHaveBeenCalled();
  });

  /** An older core whose answer to the planned restart the test decides. */
  function restartingCore(onRestart: (core: ReturnType<typeof fakeCore>, id: number) => void, methods = ["terminal.list", "server.restart"]) {
    const core = fakeCore({ hello: { result: { version: "0.1.22", generation: 1, framed: true, features: ["framed", "attach"], methods, core: {} } } });
    core.onCall((call) => { if (call.method === "server.restart") onRestart(core, call.id); });
    return core.socket;
  }

  it("starts the bundled core when the older one exits without answering the restart", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let dials = 0;
    const live = start(listing([{ address: "t1", state: "live", title: "zsh" }]));
    const updated = start(listing([]), {
      openSocket: () => (dials++ < 2 ? restartingCore((core) => { queueMicrotask(() => core.socket.emit("close")); }) : live.opts.openSocket("")),
    });
    expect((await updated.host.list()).map((terminal) => terminal.id)).toEqual(["t1"]);
    expect(updated.opts.startCore).toHaveBeenCalledTimes(1);
  });

  it("waits past the call timeout for an older core that is slow to save and exit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      let dials = 0;
      const live = start(listing([]));
      const updated = start(listing([]), {
        openSocket: () => (dials++ < 2 ? restartingCore((core) => { setTimeout(() => core.socket.emit("close"), 7_000); }) : live.opts.openSocket("")),
      });
      const listed = expect(updated.host.list()).resolves.toEqual([]);
      // The handshakes run on real file access, so wait for the restart to be asked before moving the clock.
      await vi.waitFor(() => expect(dials).toBe(2));
      await vi.advanceTimersByTimeAsync(7_500);
      await listed;
      expect(updated.opts.startCore).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("dials again after a failed handover and starts the bundled core when the older one is gone", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let dials = 0;
    const live = start(listing([]));
    const refusing = () => restartingCore((core, id) => core.reply(id, { error: { data: { kind: "unavailable" } } }));
    const updated = start(listing([]), {
      openSocket: () => { dials += 1; return dials <= 2 ? refusing() : dials === 3 ? deadSocket("ECONNREFUSED") : live.opts.openSocket(""); },
    });
    expect(await updated.host.list()).toEqual([]);
    expect(updated.opts.startCore).toHaveBeenCalledTimes(1);

    // Still there after refusing: reported, never started over.
    const kept = start(listing([]), { openSocket: refusing });
    await expect(kept.host.list()).rejects.toThrow("version mismatch");
    expect(kept.host.status()).toBe("version-mismatch");
    expect(kept.opts.startCore).not.toHaveBeenCalled();
  });

  it("keeps its start budget while an older core without a planned restart is running", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let running = true;
    let started = false;
    const live = start(listing([]));
    const updated = start(listing([]), {
      openSocket: () => (running ? restartingCore(() => undefined, ["terminal.list"]) : started ? live.opts.openSocket("") : deadSocket("ENOENT")),
      startCore: vi.fn(async () => { started = true; }),
    });
    for (let attempt = 0; attempt < 4; attempt += 1) await expect(updated.host.list()).rejects.toThrow("version mismatch");
    // The person stops that core: the bundled one starts at once.
    running = false;
    expect(await updated.host.list()).toEqual([]);
    expect(updated.opts.startCore).toHaveBeenCalledTimes(1);
  });

  it("stops asking an older core that refuses every planned restart", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let asked = 0;
    const updated = start(listing([]), {
      openSocket: () => restartingCore((core, id) => { asked += 1; core.reply(id, { error: { data: { kind: "unavailable" } } }); }),
    });
    for (let attempt = 0; attempt < 5; attempt += 1) await expect(updated.host.list()).rejects.toThrow();
    expect(asked).toBe(3);
  });

  it("starts the login shell without the core's own variables", async () => {
    const runs: Call[] = [];
    const { host } = start((core, call) => {
      if (call.method === "terminal.list") core.reply(call.id, { result: { terminals: [] } });
      if (call.method === "terminal.run") { runs.push(call); core.reply(call.id, { result: { address: "t7" } }); }
    });
    await expect(host.create({ cols: 100, rows: 30 })).resolves.toBe("t7");
    const argv = runs[0]!.params.argv as string[];
    expect(argv.slice(0, 1)).toEqual(["/usr/bin/env"]);
    for (const name of ["XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "HC_SESSION", "HC_TERMINAL_SOCKET"]) {
      expect(argv.join(" ")).toContain(`-u ${name}`);
    }
    expect(argv.slice(-2)).toEqual(["/bin/zsh", "-l"]);
    expect(Object.keys(runs[0]!.params.env as object).sort()).toEqual(["COLORTERM", "PATH", "TERM", "TERM_PROGRAM"]);
    // Named after the folder it starts in (home), for every client of the core.
    expect(runs[0]!.params.labels).toEqual({ "matrix.title": "home", "matrix.title.source": "folder" });
  });

  it("names a plain shell started in a folder after that folder", async () => {
    const runs: Call[] = [];
    const { host, root } = start((core, call) => {
      if (call.method === "terminal.run") { runs.push(call); core.reply(call.id, { result: { address: "t9" } }); }
    });
    mkdirSync(join(root, "projects", "site", "repo"), { recursive: true });
    await host.create({ cols: 100, rows: 30 }, { folder: "projects/site/repo" });
    expect(runs[0]!.params.labels).toEqual({ "matrix.title": "site", "matrix.title.source": "folder" });
  });

  it("records the verified local launch repo in the core run without sending the remote URL", async () => {
    const runs: Call[] = [];
    const { host, root } = start((core, call) => {
      if (call.method === "terminal.run") { runs.push(call); core.reply(call.id, { result: { address: "t9" } }); }
    });
    const cwd = join(root, "projects", "factory");
    mkdirSync(join(cwd, "src"), { recursive: true });
    execFileSync("/usr/bin/git", ["init", "-q", cwd]);
    execFileSync("/usr/bin/git", ["-C", cwd, "config", "remote.origin.url", "git@github.com:Owner/Factory.git"]);
    await host.create({ cols: 100, rows: 30 }, { folder: "projects/factory/src" });
    expect(runs[0]!.params).toMatchObject({
      cwd: realpathSync(join(cwd, "src")), labels: { "matrix.launch.repo": "github.com/owner/factory" },
    });
    expect(JSON.stringify(runs[0]!.params)).not.toContain("git@github.com");
  });

  // Fault detected: an agent started from the window runs a command the renderer
  // chose, runs outside the user's home, or loses its login environment.
  it("starts a known agent through the login shell, in a folder under home only", async () => {
    const runs: Call[] = [];
    const { host, root } = start((core, call) => {
      if (call.method === "terminal.run") { runs.push(call); core.reply(call.id, { result: { address: "t8" } }); }
    });
    mkdirSync(join(root, "projects", "app"), { recursive: true });
    symlinkSync(tmpdir(), join(root, "escape"));
    await expect(host.create({ cols: 100, rows: 30 }, { agent: "codex", folder: "projects/app" })).resolves.toBe("t8");
    const argv = runs[0]!.params.argv as string[];
    expect(argv.slice(-6)).toEqual(["/bin/sh", "-c", '"$1" -l -i -c "$2"; exec "$1" -l', "matrix-agent", "/bin/zsh", "codex --no-daemon"]);
    expect(runs[0]!.params.cwd).toBe(realpathSync(join(root, "projects", "app")));
    expect(runs[0]!.params.labels).toEqual({ "matrix.agent": "codex" });
    await expect(host.create({ cols: 100, rows: 30 }, { folder: "escape" })).rejects.toThrow("not a folder in your home");
    await expect(host.create({ cols: 100, rows: 30 }, { folder: "missing" })).rejects.toThrow("not a folder in your home");
    expect(runs).toHaveLength(1);
  });

  // Fault detected: Pi installed under another fnm Node version opens as "command not found: pi".
  it("starts an agent found only in a version manager's folder with that folder first on its PATH", async () => {
    const runs: Call[] = [];
    const pi = "/home/me/Library/Application Support/fnm/node-versions/v24.13.1/installation/bin";
    let detection: Promise<unknown> = Promise.resolve({ agents: { claude: true, codex: true, opencode: true, pi: true }, folders: { pi } });
    const { host } = start((core, call) => {
      if (call.method === "terminal.run") { runs.push(call); core.reply(call.id, { result: { address: `t${runs.length}` } }); }
    }, { detectAgents: () => detection as never });
    await host.create({ cols: 100, rows: 30 }, { agent: "pi" });
    let argv = runs[0]!.params.argv as string[];
    expect(argv.slice(-6)).toEqual(["/bin/sh", "-c", '"$1" -l -i -c "$2"; exec "$1" -l', "matrix-agent", "/bin/zsh", 'PATH="$MATRIX_AGENT_DIR:$PATH" pi']);
    expect((runs[0]!.params.env as Record<string, string>).MATRIX_AGENT_DIR).toBe(pi);
    await host.create({ cols: 100, rows: 30 }, { agent: "codex" });
    argv = runs[1]!.params.argv as string[];
    expect(argv.at(-1)).toBe("codex --no-daemon");
    expect(runs[1]!.params.env).not.toHaveProperty("MATRIX_AGENT_DIR");
    await expect(host.agents()).resolves.toEqual({ claude: true, codex: true, opencode: true, pi: true });
    // A failed check still starts the agent as before.
    detection = Promise.reject(new Error("shell timed out"));
    await host.create({ cols: 100, rows: 30 }, { agent: "pi" });
    expect((runs[2]!.params.argv as string[]).at(-1)).toBe("pi");
    expect(runs[2]!.params.env).not.toHaveProperty("MATRIX_AGENT_DIR");
  });

  it("renames through a label that wins over the program's title, and puts pasted files beside the terminal", async () => {
    const calls: Call[] = [];
    const { host } = start((core, call) => {
      calls.push(call);
      if (call.method === "terminal.label") core.reply(call.id, { result: {} });
      if (call.method === "terminal.put") core.reply(call.id, { result: { path: "/tmp/hc/t1/shot.png", bytes: 2 } });
      if (call.method === "terminal.list") {
        core.reply(call.id, { result: { terminals: [{ address: "t1", state: "live", title: "zsh", labels: { "matrix.title": "review\u202e" } }] } });
      }
    });
    await host.rename("t1", "review");
    await expect(host.put("t1", "shot.png", "aGk=")).resolves.toBe("/tmp/hc/t1/shot.png");
    await expect(host.list()).resolves.toEqual([{ id: "t1", title: "review", status: null }]);
    expect(calls.filter((call) => call.method !== "terminal.list").map((call) => [call.method, call.params])).toEqual([
      ["terminal.label", { terminal: "t1", labels: { "matrix.title": "review", "matrix.title.source": "user" } }],
      ["terminal.put", { terminal: "t1", name: "shot.png", data: "aGk=" }],
    ]);
  });

  it("limits how fast terminals are started, not how many exist", async () => {
    const terminals: unknown[] = Array.from({ length: 40 }, (_, index) => ({ address: `t${index + 1}`, state: "live" }));
    let time = 1_000_000;
    let runs = 0;
    const { host } = start((core, call) => {
      if (call.method === "terminal.list") core.reply(call.id, { result: { terminals: [...terminals] } });
      if (call.method === "terminal.run") {
        runs += 1;
        terminals.push({ address: `t${terminals.length + 1}`, state: "live" });
        core.reply(call.id, { result: { address: `t${terminals.length}` } });
      }
    }, { now: () => time });
    // Forty terminals already exist; that alone stops nothing.
    expect(await host.list()).toHaveLength(40);
    const burst = await Promise.all(Array.from({ length: 12 }, () => host.create({ cols: 80, rows: 24 })));
    expect(burst.filter((id) => id !== null)).toHaveLength(10);
    expect(burst.slice(10)).toEqual([null, null]);
    expect(runs).toBe(10);
    time += 10_001;
    await expect(host.create({ cols: 80, rows: 24 })).resolves.toBe("t51");
    expect(await host.list()).toHaveLength(51);
  });

  function attaching(overrides: Partial<LocalTerminalHostOptions> = {}) {
    let channel = 10;
    const started = start((core, call) => {
      if (call.method === "terminal.attach") core.reply(call.id, { result: { channel: ++channel } });
    }, overrides);
    return { ...started, lastChannel: () => channel };
  }

  it("returns flow-control credit only for output the window acknowledged", async () => {
    const { host, sink, cores, lastChannel } = attaching();
    const attachId = await host.attach("t1", { cols: 80, rows: 24 });
    const core = cores[0]!;
    core.stream(lastChannel(), HC_FRAME.DATA, Buffer.from("one"));
    core.stream(lastChannel(), HC_FRAME.DATA, Buffer.from("three"));
    expect(sink.output.mock.calls).toEqual([[attachId, "one"], [attachId, "three"]]);
    const credits = () => core.sent.frames.filter((frame) => frame.kind === HC_FRAME.CREDIT).map((frame) => frame.payload.readUInt32LE(0));
    expect(credits()).toEqual([]);
    expect(host.acknowledge(attachId, 1)).toBe(true);
    expect(credits()).toEqual([3]);
    expect(host.acknowledge(attachId, 50)).toBe(true);
    expect(credits()).toEqual([3, 5]);
    expect(host.acknowledge(attachId + 1, 1)).toBe(false);
  });

  it("draws attachments from a budget shared with the window's other hosts", async () => {
    const slots = createAttachmentSlots(2);
    const taken = slots.acquire();
    const { host } = attaching({ slots });
    const attachId = await host.attach("t1", { cols: 80, rows: 24 });
    expect(attachId).not.toBe(taken);
    await expect(host.attach("t1", { cols: 80, rows: 24 })).rejects.toThrow("too many");
    host.detach(attachId);
    expect(slots.acquire()).not.toBeNull();
  });

  it("frees every attachment when the window goes away, so a new window can attach again", async () => {
    const { host, sink, cores } = attaching();
    // Fault detected (Greptile, #3569): the budget of 8 left panes 9-16 of a full tab unattached.
    const first = await Promise.all(Array.from({ length: DEFAULT_MAX_ATTACHMENTS }, () => host.attach("t1", { cols: 80, rows: 24 })));
    expect(DEFAULT_MAX_ATTACHMENTS).toBeGreaterThanOrEqual(16);
    await expect(host.attach("t1", { cols: 80, rows: 24 })).rejects.toThrow("too many");
    host.detachAll();
    expect(cores[0]!.sent.frames.filter((frame) => frame.kind === HC_FRAME.CLOSE)).toHaveLength(DEFAULT_MAX_ATTACHMENTS);
    // The window is gone: nothing is announced to it, and its ids are dead.
    expect(sink.closed).not.toHaveBeenCalled();
    expect(host.input(first[0]!, "ls", false)).toBe(false);
    expect(host.resize(first[0]!, { cols: 90, rows: 30 })).toBe(false);
    await expect(host.attach("t1", { cols: 80, rows: 24 })).resolves.toEqual(expect.any(Number));
  });

  it("does not complete an attach for a window that went away while the core was connecting", async () => {
    let connect!: () => void;
    const gate = new Promise<void>((resolve) => { connect = resolve; });
    const live = attaching();
    const slow = attaching();
    const host = createLocalTerminalHost({ ...slow.opts,
      // The first dial finds nothing; starting the core takes a while.
      openSocket: (() => { let dials = 0; return () => (dials++ === 0 ? deadSocket("ENOENT") : live.opts.openSocket("")); })(),
      startCore: vi.fn(async () => { await gate; }) }, slow.sink);
    const pending = host.attach("t1", { cols: 80, rows: 24 });
    const failure = expect(pending).rejects.toThrow("attachment ended");
    // The window reloads before the core is up.
    host.detachAll();
    connect();
    await failure;
    // Nothing was opened on the core for the departed window.
    expect(live.cores.flatMap((core) => core.sent.calls).filter((call) => call.method === "terminal.attach")).toEqual([]);
    // The next window attaches normally.
    await expect(host.attach("t1", { cols: 80, rows: 24 })).resolves.toEqual(expect.any(Number));
  });

  it("tells the window when a terminal ends or the core goes away, exactly once", async () => {
    const { host, sink, cores, lastChannel } = attaching();
    const ended = await host.attach("t1", { cols: 80, rows: 24 });
    const kept = await host.attach("t2", { cols: 80, rows: 24 });
    cores[0]!.stream(lastChannel() - 1, HC_FRAME.CLOSE, Buffer.alloc(0));
    expect(sink.closed.mock.calls).toEqual([[ended]]);
    cores[0]!.socket.emit("close");
    expect(sink.closed.mock.calls).toEqual([[ended], [kept]]);
  });

  it("fails an attach whose terminal ended while the core was still answering", async () => {
    const { host, sink } = start((core, call) => {
      if (call.method === "terminal.attach") core.socket.emit("data", Buffer.concat([
        core.replyBytes(call.id, { result: { channel: 4 } }), encodeFrame(4, HC_FRAME.CLOSE, Buffer.alloc(0)),
      ]));
    });
    await expect(host.attach("t1", { cols: 80, rows: 24 })).rejects.toThrow();
    expect(sink.closed).toHaveBeenCalledTimes(1);
    // Nothing is left attached for a dead terminal.
    expect(host.input(sink.closed.mock.calls[0]![0] as number, "x", false)).toBe(false);
  });

  function probing() {
    const { host, cores } = start((core, call) => {
      if (call.method === "terminal.run") core.reply(call.id, { result: { address: "t24" } });
      if (call.method === "terminal.attach") core.reply(call.id, { result: { channel: 24 } });
      if (call.method === "terminal.kill") core.reply(call.id, { result: {} });
    });
    const core = () => cores[0]!;
    const input = () => core().sent.frames.filter((frame) => frame.kind === HC_FRAME.DATA);
    const output = (data: string) => core().stream(24, HC_FRAME.DATA, Buffer.from(data));
    const attached = () => vi.waitFor(() => {
      expect(core().sent.calls.find((call) => call.method === "terminal.attach")?.params.terminal).toBe("t24");
    });
    return { host, core, cores, input, output, attached };
  }

  it("waits before sending the trigger, ignores unverified output and closes only the dedicated check", async () => {
    const { host, core, input, output, attached } = probing();
    const probe = await host.prepareChatTerminalProbe();
    const runCall = core().sent.calls.find((call) => call.method === "terminal.run")!;
    const argv = runCall.params.argv as string[];
    expect(runCall.params.labels).toEqual({ "matrix.title": "Mac terminal check" });
    expect(argv.slice(0, 5)).toEqual(["/usr/bin/env", "-i", "/bin/bash", "--noprofile", "--norc"]);
    expect(argv[6]).toContain("/usr/bin/uname -s");
    expect(probe.id).toBe("t24");
    expect(input()).toHaveLength(0);

    const run = probe.run(new AbortController().signal);
    const completed = vi.fn();
    void run.then(completed, completed);
    await attached();
    output(`MATRIX_MAC_PROBE_RESULT:${argv.at(-1)}:Darwin:\r\n`);
    expect(input()).toHaveLength(0);
    output("Mac terminal check ready\r\nMATRIX_MAC_PROBE_");
    output(`READY:${argv.at(-1)}:\x1b[4;1H`);
    await vi.waitFor(() => expect(input().map((frame) => [frame.channel, frame.payload.toString("ascii")])).toEqual([[24, `${argv.at(-2)}\r`]]));
    output("Darwin\r\nMATRIX_MAC_PROBE_RESULT:wrong:Darwin:\r\n");
    output(`MATRIX_MAC_PROBE_RESULT:${argv.at(-1)}:Darwinfoo:\r\n`);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(completed).not.toHaveBeenCalled();
    output(`MATRIX_MAC_PROBE_RESULT:${argv.at(-1)}:Dar`);
    output("win:\r\n");
    await expect(run).resolves.toBe("Darwin");
    await expect(probe.run(new AbortController().signal)).rejects.toThrow();
    expect(input()).toHaveLength(1);
    await Promise.all([probe.dispose(), probe.dispose()]);
    expect(core().sent.calls.filter((call) => call.method === "terminal.kill").map((call) => call.params)).toEqual([{ terminal: "t24" }]);
  });

  it("releases the attachment on cancel and ignores late readiness", async () => {
    const { host, core, input, output, attached } = probing();
    const probe = await host.prepareChatTerminalProbe();
    const controller = new AbortController();
    const failure = expect(probe.run(controller.signal)).rejects.toThrow();
    await attached();
    controller.abort();
    await failure;
    expect(core().sent.frames.find((frame) => frame.kind === HC_FRAME.CLOSE)?.channel).toBe(24);
    output("Mac terminal check ready\r\n");
    expect(input()).toHaveLength(0);
    await probe.dispose();
  });

  it("returns only verified fixed system checks from the dedicated terminal", async () => {
    const { host, core, input, output, attached } = probing();
    const probe = await host.prepareChatTerminalProbe("system-checks");
    const argv = core().sent.calls.find(call => call.method === "terminal.run")!.params.argv as string[];
    const tag = argv.at(-1);
    expect(argv[6]).toContain("/usr/bin/uname -s");
    expect(argv[6]).toContain("/usr/bin/uname -m");
    expect(argv[6]).toContain("/usr/bin/sw_vers -productVersion");
    const run = probe.run(new AbortController().signal);
    const complete = vi.fn();
    void run.then(complete, complete);
    try {
      await attached();
      output(`MATRIX_MAC_PROBE_READY:${tag}:\r\n`);
      await vi.waitFor(() => expect(input()).toHaveLength(1));
      output(`MATRIX_MAC_CHECKS:${tag}:Darwin,arm64,USER_VALUE:\r\n`);
      output(`MATRIX_MAC_PROBE_RESULT:${tag}:Darwin:\r\n`);
      output("MATRIX_MAC_CHECKS:wrong:Darwin,arm64,15.7.2:\r\n");
      await new Promise(resolve => setImmediate(resolve));
      expect(complete).not.toHaveBeenCalled();
      output(`MATRIX_MAC_CHECKS:${tag}:Darwin,arm`);
      output("64,15.7.2:\r\n");
      await expect(run).resolves.toEqual({ kernel: "Darwin", architecture: "arm64", macOSVersion: "15.7.2" });
      expect(input()).toHaveLength(1);
    } finally {
      await probe.dispose();
    }
  });

  it("rejects an oversized output instead of waiting indefinitely for a frame", async () => {
    const { host, output, attached } = probing();
    const probe = await host.prepareChatTerminalProbe();
    const failure = expect(probe.run(new AbortController().signal)).rejects.toThrow("output");
    await attached();
    output("X".repeat(4_097));
    await failure;
    await probe.dispose();
  });

  it("never redials to close an address after its original core disconnects", async () => {
    const { host, core, cores } = probing();
    const probe = await host.prepareChatTerminalProbe();
    const original = core();
    original.socket.emit("close");
    await expect(probe.dispose()).rejects.toThrow();
    expect(original.sent.calls.some((call) => call.method === "terminal.kill")).toBe(false);
    expect(cores).toHaveLength(1);
  });
});

// The real pinned binary: an opt-in check of the same behaviour against
// herdr-core itself. It runs where a matching binary is installed (or
// MATRIX_DESKTOP_HC_PATH names one) and is skipped elsewhere; the scripted-core
// suite above is the one that always runs. Set MATRIX_DESKTOP_HC_REQUIRED=1 to
// fail instead of skip.
const candidates = [process.env.MATRIX_DESKTOP_HC_PATH, join(homedir(), ".local/bin/hc")].filter((path): path is string => !!path);
const binary = candidates.find((path) => {
  try { return existsSync(path) && execFileSync(path, ["--version"], { encoding: "utf8", timeout: 3_000 }).trim().endsWith(LOCAL_TERMINAL_VERSION); }
  catch { return false; }
});
if (process.env.MATRIX_DESKTOP_HC_REQUIRED === "1" && !binary) throw new Error(`herdr-core ${LOCAL_TERMINAL_VERSION} is required for this lane`);

(binary ? describe : describe.skip)("local terminals on the real herdr-core", () => {
  // A short path: Unix sockets cannot live under a long temporary directory.
  const root = binary ? realpathSync(mkdtempSync("/tmp/mxh-")) : "";
  const base: LocalTerminalHostOptions = {
    binaryPath: binary!, expectedVersion: LOCAL_TERMINAL_VERSION, runtimeDir: join(root, "r"), dataDir: join(root, "d"),
    home: root, shell: "/bin/sh", uid: userInfo().uid,
    env: { HOME: root, PATH: "/usr/bin:/bin", USER: userInfo().username, MATRIX_SECRET_CANARY: "must-not-leak", ELECTRON_RUN_AS_NODE: "1" },
    startCore: startLocalTerminalCore, openSocket: (path) => connect(path),
  };
  const coreEnv = { HOME: root, PATH: "/usr/bin:/bin", HC_SESSION: "mx", XDG_STATE_HOME: join(root, "d/state"),
    XDG_CONFIG_HOME: join(root, "d/config"), XDG_RUNTIME_DIR: join(root, "r") };
  const outputs = new Map<number, string>();
  const closed: number[] = [];
  const sink = {
    // Acknowledge as a window would, so the core keeps sending.
    output: (id: number, data: string) => { outputs.set(id, (outputs.get(id) ?? "") + data); host.acknowledge(id, 1); },
    closed: (id: number) => { closed.push(id); },
  };
  const until = (read: () => boolean) => vi.waitFor(() => { if (!read()) throw new Error("waiting"); }, { timeout: 10_000, interval: 50 });
  let host = createLocalTerminalHost(base, sink);
  let terminalId = "";

  beforeAll(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterAll(() => {
    host.dispose();
    try { execFileSync(binary!, ["server", "stop"], { env: coreEnv, timeout: 5_000 }); }
    catch (error: unknown) { console.error("test core stop failed", error instanceof Error ? error.name : error); }
    rmSync(root, { recursive: true, force: true });
  });

  it("starts a private core and runs a shell whose environment is only the allowlist", async () => {
    const created = await host.create({ cols: 100, rows: 30 });
    expect(created).toMatch(/^t[0-9]+$/);
    terminalId = created!;
    expect(host.status()).toBe("ready");
    expect(statSync(join(root, "r")).mode & 0o077).toBe(0);
    expect(existsSync(join(root, "r/herdr-core/mx.sock"))).toBe(true);
    expect((await host.list()).map((terminal) => terminal.id)).toEqual([terminalId]);

    const attachId = await host.attach(terminalId, { cols: 100, rows: 30 });
    host.input(attachId, "echo MX_$((40+2)); env | sort | sed 's/^/E:/'; echo MX_DONE\r", false);
    // A line that is exactly MX_DONE: the echoed command line also contains the word.
    await until(() => /(^|\n)MX_DONE\r\n/.test(outputs.get(attachId) ?? ""));
    const text = outputs.get(attachId)!;
    expect(text).toContain("MX_42");
    const names = [...text.matchAll(/E:([A-Z_a-z0-9]+)=/g)].map((match) => match[1]!);
    expect(names).toEqual(expect.arrayContaining(["HOME", "PATH", "TERM"]));
    // The login shell's own startup files may set other XDG_* names (Ubuntu's
    // /etc/profile.d sets XDG_DATA_DIRS); the core's isolation variables must not appear.
    for (const name of names) expect(name, name).not.toMatch(/^(XDG_(STATE_HOME|CONFIG_HOME|RUNTIME_DIR)$|HC_|MATRIX_|ELECTRON_|NODE_)/);
    host.detach(attachId);
  }, 30_000);

  it("guards final-pane End on a real direct core and leaves its sibling alive", async () => {
    const victim = await host.create({ cols: 80, rows: 24 });
    const sibling = await host.create({ cols: 80, rows: 24 });
    expect(victim).toBeTruthy();
    expect(sibling).toBeTruthy();
    try {
      const expected = await vi.waitFor(async () => {
        const fact = (await host.watch()).find(({ id }) => id === victim);
        if (!fact?.createdAtMs || !fact.foreground) throw new Error("waiting for exact foreground");
        return { createdAtMs: fact.createdAtMs, foreground: fact.foreground };
      }, { timeout: 10_000 });
      expect(await host.endFocused(victim!, { ...expected, createdAtMs: expected.createdAtMs + 1 })).toBe(false);
      expect(await host.endFocused(victim!, expected)).toBe(true);
      await vi.waitFor(async () => {
        const live = (await host.list()).map(({ id }) => id);
        expect(live).not.toContain(victim);
        expect(live).toContain(sibling);
      }, { timeout: 5_000 });
    } finally {
      host.unwatch();
      if (sibling) await host.kill(sibling);
    }
  }, 25_000);

  it("follows a real local terminal's folder through the main-process watch after detaching", async () => {
    mkdirSync(join(root, "two  spaces"));
    const attachId = await host.attach(terminalId, { cols: 100, rows: 30 });
    try {
      await host.watch();
      host.input(attachId, "cd 'two  spaces'\r", false);
      await vi.waitFor(async () => expect((await host.watch()).find((tab) => tab.id === terminalId)?.currentFolder?.cwd)
        .toBe("two  spaces"), { timeout: 8_000 });
      host.input(attachId, "cd ..\r", false);
      host.detach(attachId);
      await vi.waitFor(async () => expect((await host.watch()).find((tab) => tab.id === terminalId)?.currentFolder?.cwd)
        .toBe(""), { timeout: 8_000 });
    } finally {
      host.detach(attachId);
      host.unwatch();
    }
  }, 20_000);

  it("runs matrix-status in the login shell and relays bounded status messages", async () => {
    const attachId = await host.attach(terminalId, { cols: 100, rows: 30 });
    host.input(attachId, 'matrix-status blocked "approve the migration?"\r', false);
    await vi.waitFor(async () => expect((await host.list()).find(terminal => terminal.id === terminalId)?.status).toBe("blocked"), { timeout: 10_000 });
    expect((await host.list()).find(terminal => terminal.id === terminalId)).toMatchObject({ status: "blocked", statusMessage: "approve the migration?" });
    host.input(attachId, 'matrix-status blocked "approve v2?"\r', false);
    await vi.waitFor(async () => expect((await host.list()).find(terminal => terminal.id === terminalId)?.statusMessage).toBe("approve v2?"), { timeout: 10_000 });
    host.detach(attachId);
  }, 30_000);

  it("passes focus to a program that asked for focus reports, and answers its colour query from the display facts", async () => {
    const attachId = await host.attach(terminalId, { cols: 100, rows: 30 });
    host.facts(attachId, { fg: "#eeeeee", bg: "#123456", cursor: "#ff0000", cell: [9, 18] });
    host.input(attachId, "stty -echo raw; printf '\\033[?1004h\\033]11;?\\007'; dd bs=1 count=30 2>/dev/null | od -c; stty sane\r", false);
    await new Promise((resolve) => setTimeout(resolve, 500));
    host.focus(attachId, true);
    host.focus(attachId, false);
    // The core's answer to OSC 11, then the focus reports, as the program read them.
    await until(() => /0000036/.test(outputs.get(attachId) ?? ""));
    // od prints each byte, with its own offset columns between them.
    const read = (outputs.get(attachId) ?? "").split(/\s+/).filter((token) => !/^[0-7]{7}$/.test(token)).join("");
    expect(read).toContain("]11;rgb:1212/3434/5656");
    expect(read).toContain("033[I033[O");
    host.detach(attachId);
  }, 30_000);

  it("keeps terminals running across an app restart and reattaches them", async () => {
    host.dispose();
    host = createLocalTerminalHost({ ...base, startCore: vi.fn(async () => { throw new Error("must reuse the running core"); }) }, sink);
    expect((await host.list()).map((terminal) => terminal.id)).toEqual([terminalId]);
    const attachId = await host.attach(terminalId, { cols: 100, rows: 30 });
    host.input(attachId, "echo STILL_$((1+1))\r", false);
    await until(() => (outputs.get(attachId) ?? "").includes("STILL_2"));
    host.resize(attachId, { cols: 120, rows: 40 });
    host.detach(attachId);
  }, 30_000);

  it("writes a pasted file beside the terminal in one put and refuses one over the cap", async () => {
    // The app sends a whole file in one terminal.put; cores from 0.1.22 also take
    // puts in pieces, so the single call must still land the exact bytes.
    const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, index) => index % 251));
    const path = await host.put(terminalId, "paste.bin", bytes.toString("base64"));
    expect(readFileSync(path)).toEqual(bytes);
    const over = Buffer.alloc(8 * 1024 * 1024 + 1).toString("base64");
    await expect(host.put(terminalId, "big.bin", over)).rejects.toThrow();
  }, 30_000);

  it("refuses a core of another version without creating terminals", async () => {
    const mismatched = createLocalTerminalHost({ ...base, expectedVersion: "9.9.9" }, sink);
    await expect(mismatched.create({ cols: 80, rows: 24 })).rejects.toThrow();
    expect(mismatched.status()).toBe("version-mismatch");
    mismatched.dispose();
    expect((await host.list()).map((terminal) => terminal.id)).toEqual([terminalId]);
  }, 30_000);

  it.skipIf(process.platform !== "darwin")("runs uname in a visible dedicated Mac PTY without changing the existing terminal", async () => {
    const probe = await host.prepareChatTerminalProbe();
    try {
      expect(await host.list()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: terminalId }),
        { id: probe.id, title: "Mac terminal check", status: null },
      ]));
      const attachId = await host.attach(probe.id, { cols: 100, rows: 30 });
      await until(() => (outputs.get(attachId) ?? "").includes("Mac terminal check ready"));
      expect(outputs.get(attachId)).not.toContain("/usr/bin/uname -s");
      await expect(probe.run(new AbortController().signal)).resolves.toBe("Darwin");
      await until(() => (outputs.get(attachId) ?? "").includes("/usr/bin/uname -s\r\nDarwin\r\n"));
      host.detach(attachId);
    } finally {
      await probe.dispose();
    }
    expect((await host.list()).map((terminal) => terminal.id)).toEqual([terminalId]);
  }, 30_000);

  it.skipIf(process.platform !== "darwin")("runs all three approved commands in a fresh Mac PTY", async () => {
    const probe = await host.prepareChatTerminalProbe("system-checks");
    try {
      const attachId = await host.attach(probe.id, { cols: 100, rows: 30 });
      await until(() => (outputs.get(attachId) ?? "").includes("Mac terminal check ready"));
      const result = await probe.run(new AbortController().signal);
      expect(result).toEqual({ kernel: "Darwin", architecture: expect.stringMatching(/^(arm64|x86_64)$/),
        macOSVersion: expect.stringMatching(/^\d+\.\d+(?:\.\d+)?$/) });
      await until(() => (outputs.get(attachId) ?? "").includes("/usr/bin/sw_vers -productVersion\r\n"));
      expect(outputs.get(attachId)).toContain("/usr/bin/uname -s\r\nDarwin\r\n/usr/bin/uname -m\r\n");
      host.detach(attachId);
    } finally {
      await probe.dispose();
    }
    expect((await host.list()).map(terminal => terminal.id)).toEqual([terminalId]);
  }, 30_000);

  it("ends a terminal on request and reports its stream closed", async () => {
    const attachId = await host.attach(terminalId, { cols: 100, rows: 30 });
    await host.kill(terminalId);
    await until(() => closed.includes(attachId));
    expect(await host.list()).toEqual([]);
  }, 30_000);
});

// The real upgrade: an older herdr-core with a running program, then the app's
// own path to the bundled one. Opt-in, because it needs both binaries: set
// MATRIX_DESKTOP_HC_PREVIOUS_PATH (0.1.14 or later) beside MATRIX_DESKTOP_HC_PATH.
const previous = process.env.MATRIX_DESKTOP_HC_PREVIOUS_PATH;
if (previous && !binary) throw new Error(`the upgrade lane also needs herdr-core ${LOCAL_TERMINAL_VERSION}`);

(previous ? describe : describe.skip)("an app update on the real herdr-core", () => {
  const root = previous ? mkdtempSync("/tmp/mxu-") : "";
  const env = { HOME: root, PATH: "/usr/bin:/bin", USER: userInfo().username };
  const coreEnv = { ...env, HC_SESSION: "mx", XDG_STATE_HOME: join(root, "d/state"), XDG_CONFIG_HOME: join(root, "d/config"), XDG_RUNTIME_DIR: join(root, "r") };
  const outputs = new Map<number, string>();
  const hostFor = (binaryPath: string, expectedVersion: string) => {
    const host = createLocalTerminalHost({
      binaryPath, expectedVersion, runtimeDir: join(root, "r"), dataDir: join(root, "d"), home: root, shell: "/bin/sh",
      uid: userInfo().uid, env, startCore: startLocalTerminalCore, openSocket: (path) => connect(path),
    }, { output: (id, data) => { outputs.set(id, (outputs.get(id) ?? "") + data); host.acknowledge(id, 1); }, closed: () => undefined });
    return host;
  };
  const serverStatus = (path: string) =>
    JSON.parse(execFileSync(path, ["server", "status"], { env: coreEnv, encoding: "utf8", timeout: 5_000 })) as { pid: number; version: string };
  const until = (read: () => boolean) => vi.waitFor(() => { if (!read()) throw new Error("waiting"); }, { timeout: 15_000, interval: 50 });

  afterAll(() => {
    try { execFileSync(binary!, ["server", "stop"], { env: coreEnv, timeout: 5_000 }); }
    catch (error: unknown) { console.error("test core stop failed", error instanceof Error ? error.name : error); }
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps the program, its terminal id and its screen", async () => {
    const version = execFileSync(previous!, ["--version"], { encoding: "utf8", timeout: 3_000 }).trim().split(" ").at(-1)!;
    expect(version).not.toBe(LOCAL_TERMINAL_VERSION);
    const older = hostFor(previous!, version);
    const id = (await older.create({ cols: 100, rows: 30 }))!;
    const first = await older.attach(id, { cols: 100, rows: 30 });
    older.input(first, `MARK=survived42; echo $$ > ${root}/pid; echo BEFORE_$((20+1))\r`, false);
    await until(() => (outputs.get(first) ?? "").includes("BEFORE_21"));
    const pid = readFileSync(join(root, "pid"), "utf8").trim();
    const before = serverStatus(previous!);
    expect(before.version).toBe(version);
    older.dispose();

    outputs.clear();
    const updated = hostFor(binary!, LOCAL_TERMINAL_VERSION);
    expect((await updated.list()).map((terminal) => terminal.id)).toEqual([id]);
    const after = serverStatus(binary!);
    expect(after.version).toBe(LOCAL_TERMINAL_VERSION);
    expect(after.pid).not.toBe(before.pid);
    const second = await updated.attach(id, { cols: 100, rows: 30 });
    await until(() => (outputs.get(second) ?? "").includes("BEFORE_21"));
    updated.input(second, "echo V_$MARK PID_$$\r", false);
    await until(() => (outputs.get(second) ?? "").includes(`V_survived42 PID_${pid}`));
    updated.dispose();
  }, 60_000);
});
