import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { registerLocalTerminalIpc } from "@desktop/main/local-terminals/ipc";
import type { LocalTerminalHost, LocalTerminalHostStatus } from "@desktop/main/local-terminals/host";
import { LOCAL_TERMINAL_INVOKE_CHANNELS } from "@desktop/shared/local-terminals";
import { windowMayInvoke } from "@desktop/shared/terminal-window";
import { HcCallError, type HcConnection } from "@desktop/main/local-terminals/hc-client";

function setup(authorized = true, openStudioHerdrConnection?: () => Promise<HcConnection>) {
  let status: LocalTerminalHostStatus = "ready";
  const sender = { postMessage: vi.fn() };
  const standalone = { postMessage: vi.fn() };
  const host = {
    status: () => status,
    list: vi.fn(async () => [{ id: "t1", title: "zsh", status: null }]),
    create: vi.fn(async (): Promise<string | null> => "t2"),
    kill: vi.fn(async () => undefined),
    endFocused: vi.fn(async (_id: string, _proof: unknown, canDispatch: () => boolean) => canDispatch()),
    rename: vi.fn(async () => undefined),
    put: vi.fn(async () => "/tmp/hc/t1/shot.png"),
    attach: vi.fn(async (_id: string, _size: { cols: number; rows: number }, options?: { onReserved?: (attachId: number) => void; openOwnedConnection?: () => Promise<HcConnection> }) => {
      options?.onReserved?.(5);
      return 5;
    }),
    input: vi.fn(() => true),
    resize: vi.fn(() => true),
    acknowledge: vi.fn(() => true),
    detach: vi.fn(),
    detachAll: vi.fn(),
    dispose: vi.fn(),
    watch: vi.fn(async () => [{ id: "t1", title: "zsh", status: "done", statusAt: 1, turn: 2, seenTurn: null, finished: false }]),
    unwatch: vi.fn(),
    seen: vi.fn(async () => undefined),
    read: vi.fn(async () => "$ npm test\n  12 passing"),
    remove: vi.fn(async () => undefined),
    machines: vi.fn(async () => [{ name: "vps", target: "can@10.0.0.7", state: "connected", temporary: false }]),
    addMachine: vi.fn(async (): Promise<unknown> => ({ ok: true, machine: { name: "vps", target: "can@10.0.0.7", state: "connected", temporary: false } })),
    removeMachine: vi.fn(async () => undefined),
    connectMachine: vi.fn(async () => undefined),
    sshLogin: vi.fn(async (): Promise<string | null> => "t4"),
    tailscalePeers: vi.fn(async () => ({ status: "ready", peers: [] })),
    machineLogin: vi.fn(async (): Promise<string | null> => "t6"),
    installMachine: vi.fn(async () => ({ ok: true })),
    updateMachine: vi.fn(async (): Promise<unknown> => ({ ok: true })),
    agents: vi.fn(async (): Promise<unknown> => ({ claude: true, codex: true, opencode: true, pi: false })),
  };
  const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
  const authorize = vi.fn((event: unknown, channel: string) => authorized &&
    windowMayInvoke((event as { sender?: unknown }).sender === standalone ? "terminal" : "main", channel));
  const streams = { open: vi.fn((_attachId: number) => true), release: vi.fn(), releaseFor: vi.fn(() => []), isOwnedByAnother: vi.fn(() => false) };
  const releaseWindow = registerLocalTerminalIpc({ handle: (channel, listener) => { handlers.set(channel, listener); } }, host as unknown as LocalTerminalHost, authorize, streams, openStudioHerdrConnection);
  const invoke = (channel: string, payload: unknown) => Promise.resolve(handlers.get(channel)!({ sender }, payload));
  return { host, handlers, authorize, invoke, sender, standalone, streams, releaseWindow, setStatus: (next: LocalTerminalHostStatus) => { status = next; } };
}

describe("local terminal IPC", () => {
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });

  it("registers every local terminal channel", () => {
    expect([...setup().handlers.keys()].sort()).toEqual([...LOCAL_TERMINAL_INVOKE_CHANNELS].sort());
  });

  it("refuses every channel from a sender the policy does not authorize, before touching a terminal", async () => {
    const { host, invoke, sender, authorize } = setup(false);
    const valid: Record<string, unknown> = {
      "local-terminal:list": {}, "local-terminal:create": { cols: 80, rows: 24 }, "local-terminal:kill": { id: "t1" },
      "local-terminal:attach": { id: "t1", cols: 80, rows: 24 },
      "local-terminal:resize": { attachId: 1, cols: 80, rows: 24 },
      "local-terminal:detach": { attachId: 1 },
      "local-terminal:rename": { id: "t1", name: "review" },
      "local-terminal:put": { id: "t1", name: "shot.png", dataBase64: "aGk=" },
      "local-terminal:watch": {}, "local-terminal:seen": { id: "t1" }, "local-terminal:read": { id: "t1" }, "local-terminal:remove": { id: "t1" },
      "local-terminal:machines": {}, "local-terminal:machine-add": { target: "vps" }, "local-terminal:machine-remove": { name: "vps" },
      "local-terminal:machine-connect": { name: "vps" }, "local-terminal:ssh-login": { target: "vps", cols: 80, rows: 24 },
      "local-terminal:tailscale-peers": {}, "local-terminal:machine-login": { name: "vps", cols: 80, rows: 24 },
      "local-terminal:machine-install": { target: "vps", name: "vps" },
      "local-terminal:machine-update": { name: "vps", target: "me@vps" },
      "local-terminal:agents": {},
    };
    for (const channel of LOCAL_TERMINAL_INVOKE_CHANNELS) {
      await expect(invoke(channel, valid[channel]), channel).rejects.toThrow("invalid request");
      expect(authorize).toHaveBeenLastCalledWith({ sender }, channel);
    }
    for (const method of [host.list, host.create, host.kill, host.attach, host.resize, host.detach, host.watch, host.seen, host.addMachine, host.sshLogin]) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it("uses only the guarded path when a native birth proof was supplied", async () => {
    const { host, invoke } = setup();
    const expected = { createdAtMs: 1800, foreground: { name: "zsh" } };
    expect(await invoke("local-terminal:kill", { id: "t5", expected })).toEqual({ ok: true });
    expect(host.endFocused).toHaveBeenCalledWith("t5", expected, expect.any(Function));
    expect(host.kill).not.toHaveBeenCalled();
    host.endFocused.mockResolvedValueOnce(false);
    expect(await invoke("local-terminal:kill", { id: "t5", expected })).toEqual({ ok: false });
    expect(host.kill).not.toHaveBeenCalled();
    await expect(invoke("local-terminal:kill", { id: "t5", expected: { ...expected, createdAtMs: 0 } })).rejects.toThrow("invalid request");
    expect(await invoke("local-terminal:kill", { id: "ci/t5", expected: {} })).toEqual({ ok: true });
    expect(host.endFocused).toHaveBeenLastCalledWith("ci/t5", {}, expect.any(Function));
    expect(host.endFocused).toHaveBeenCalledTimes(3);
  });

  it("retires a guarded End while the originating window is being reloaded", async () => {
    const { host, invoke, sender, releaseWindow } = setup();
    let finish!: () => void;
    host.endFocused.mockImplementationOnce(async (_id, _proof, canDispatch) => {
      await new Promise<void>((ready) => { finish = ready; });
      return canDispatch();
    });
    const pending = invoke("local-terminal:kill", { id: "t5", expected: { createdAtMs: 1800, foreground: { name: "zsh" } } });
    releaseWindow(sender);
    finish();
    expect(await pending).toEqual({ ok: false });
    expect(host.kill).not.toHaveBeenCalled();
  });

  // This Mac's "+" menu (Figma 25.1): which agents the user's shell can start.
  it("answers which coding agents This Mac's shell can start", async () => {
    const { host, invoke } = setup();
    await expect(invoke("local-terminal:agents", {})).resolves
      .toEqual({ status: "ready", agents: { claude: true, codex: true, opencode: true, pi: false } });
    host.agents.mockRejectedValueOnce(new Error("shell timed out"));
    await expect(invoke("local-terminal:agents", {})).resolves.toEqual({ status: "unavailable" });
    host.agents.mockResolvedValueOnce({ claude: true, rm: true });
    await expect(invoke("local-terminal:agents", {})).rejects.toThrow("internal error");
  });

  // P0 (Studio v2 in the main window): the attachment's port must go to the window
  // that attached, not always to the Terminal window.
  it("opens the attachment's port in the window that asked for it", async () => {
    const { handlers, streams } = setup();
    const mainWindow = { postMessage: vi.fn(), isDestroyed: () => false };
    const reply = await handlers.get("local-terminal:attach")!({ sender: mainWindow }, { id: "t1", cols: 80, rows: 24 });
    expect(reply).toEqual({ ok: true, attachId: 5 });
    expect(streams.open).toHaveBeenCalledWith(5, mainWindow);
  });

  it("allows only Studio to request a scoped Herdr pane and guards a retired window", async () => {
    const open = vi.fn(async () => ({}) as HcConnection);
    const { host, handlers, invoke, streams, sender, standalone, releaseWindow } = setup(true, open);
    const request = {
      ref: { profileId: "8d6448d3-e8d6-4b9e-8e88-148104ff45bd", session: "default",
        coreId: "67b2ae55", address: "t5", createdAtMs: 1800 },
      cols: 80, rows: 24,
    };
    const handler = handlers.get("studio:herdr-attach")!;
    await expect(handler({ sender: standalone }, request)).rejects.toThrow("invalid request");
    await expect(invoke("studio:herdr-attach", { ...request, ref: { ...request.ref, address: "ci/t5" } }))
      .rejects.toThrow("invalid request");
    expect(host.attach).not.toHaveBeenCalled();

    host.attach.mockImplementationOnce(async (_id, _size, options) => {
      await options?.openOwnedConnection?.();
      options?.onReserved?.(5);
      return 5;
    });
    expect(await invoke("studio:herdr-attach", request)).toEqual({ ok: true, attachId: 5 });
    expect(open).toHaveBeenCalledWith(request.ref);
    expect(streams.open).toHaveBeenCalledWith(5, sender);

    streams.open.mockClear();
    host.attach.mockImplementationOnce(async (_id, _size, options) => {
      await options?.openOwnedConnection?.();
      releaseWindow(sender);
      options?.onReserved?.(6);
      return 6;
    });
    expect(await invoke("studio:herdr-attach", request)).toEqual({ ok: false });
    expect(streams.open).not.toHaveBeenCalled();
  });

  it("does not resize or detach a pane through a different window", async () => {
    const { host, handlers, streams, standalone } = setup();
    streams.isOwnedByAnother.mockReturnValue(true);
    await expect(handlers.get("local-terminal:resize")!({ sender: standalone }, { attachId: 5, cols: 80, rows: 24 }))
      .resolves.toEqual({ ok: false });
    await expect(handlers.get("local-terminal:detach")!({ sender: standalone }, { attachId: 5 }))
      .resolves.toEqual({ ok: false });
    expect(host.resize).not.toHaveBeenCalled();
    expect(host.detach).not.toHaveBeenCalled();
    expect(streams.release).not.toHaveBeenCalled();
  });

  it("releases an attachment whose requester closes before the core replies", async () => {
    const { host, handlers, streams } = setup();
    let closed = false;
    const studioWindow = { postMessage: vi.fn(), isDestroyed: () => closed };
    let finish!: (attachId: number) => void;
    host.attach.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const reply = handlers.get("local-terminal:attach")!({ sender: studioWindow }, { id: "t1", cols: 80, rows: 24 });
    closed = true;
    finish(5);
    await expect(reply).resolves.toEqual({ ok: false });
    expect(streams.open).not.toHaveBeenCalled();
    expect(host.detach).toHaveBeenCalledWith(5);
  });

  it("keeps watching local inventory for an open window with no attached local pane", async () => {
    const { host, handlers, releaseWindow } = setup();
    const studioWindow = { postMessage: vi.fn() };
    const terminalWindow = { postMessage: vi.fn() };
    await handlers.get("local-terminal:watch")!({ sender: terminalWindow }, {});

    releaseWindow(studioWindow);
    expect(host.unwatch).not.toHaveBeenCalled();
    releaseWindow(terminalWindow);
    expect(host.unwatch).toHaveBeenCalledOnce();
  });

  // Fault detected (Greptile, #3567): terminals on added machines were listed but could not be opened, renamed or ended.
  it("takes the same actions on a terminal of an added machine", async () => {
    const { host, invoke } = setup();
    expect(await invoke("local-terminal:attach", { id: "vps/t7", cols: 80, rows: 24 })).toEqual({ ok: true, attachId: 5 });
    expect(await invoke("local-terminal:rename", { id: "vps/t7", name: "deploy" })).toEqual({ ok: true });
    expect(await invoke("local-terminal:kill", { id: "vps/t7" })).toEqual({ ok: true });
    expect(host.attach).toHaveBeenCalledWith("vps/t7", { cols: 80, rows: 24 }, { onReserved: expect.any(Function) });
    await expect(invoke("local-terminal:kill", { id: "-vps/t7" })).rejects.toThrow("invalid request");
  });

  // Spec 2706 layer 7.
  it("adds an ssh machine from a validated target only, and never passes ssh options", async () => {
    const { host, invoke } = setup();
    expect(await invoke("local-terminal:machine-add", { target: "can@10.0.0.7:2222", name: "vps" })).toEqual({
      ok: true, machine: { name: "vps", target: "can@10.0.0.7", state: "connected", temporary: false },
    });
    expect(host.addMachine).toHaveBeenCalledWith({ target: "can@10.0.0.7:2222", name: "vps" });
    for (const request of [
      { target: "-oProxyCommand=sh" }, { target: "host -p 22" }, { target: "vps", via: "fly ssh console" }, { target: "vps", name: "../x" },
    ]) {
      await expect(invoke("local-terminal:machine-add", request), JSON.stringify(request)).rejects.toThrow("invalid request");
    }
    expect(host.addMachine).toHaveBeenCalledTimes(1);
    host.addMachine.mockRejectedValueOnce(new Error("local terminal call timed out"));
    expect(await invoke("local-terminal:machine-add", { target: "vps" })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("lists, dials and forgets machines, starts a shell on one, and opens an ssh login terminal", async () => {
    const { host, invoke } = setup();
    expect(await invoke("local-terminal:machines", {})).toEqual({ status: "ready", machines: [expect.objectContaining({ name: "vps" })] });
    expect(await invoke("local-terminal:machine-connect", { name: "vps" })).toEqual({ ok: true });
    expect(await invoke("local-terminal:machine-remove", { name: "vps" })).toEqual({ ok: true });
    host.create.mockResolvedValueOnce("vps/t3");
    expect(await invoke("local-terminal:create", { cols: 80, rows: 24, machine: "vps" })).toEqual({ status: "ready", id: "vps/t3" });
    expect(host.create).toHaveBeenLastCalledWith({ cols: 80, rows: 24 }, { machine: "vps" });
    await expect(invoke("local-terminal:create", { cols: 80, rows: 24, machine: "vps", agent: "claude" })).rejects.toThrow("invalid request");
    expect(await invoke("local-terminal:ssh-login", { target: "can@10.0.0.7", cols: 80, rows: 24 })).toEqual({ status: "ready", id: "t4" });
    expect(host.sshLogin).toHaveBeenCalledWith("can@10.0.0.7", { cols: 80, rows: 24 }, undefined);
    await expect(invoke("local-terminal:ssh-login", { target: "-oProxyCommand=sh", cols: 80, rows: 24 })).rejects.toThrow("invalid request");
  });

  // Spec 2706 layer 8.
  it("installs and updates a machine's core with validated fields only", async () => {
    const { host, invoke } = setup();
    expect(await invoke("local-terminal:machine-install", { target: "me@box", name: "box", ssh: { port: 2222 } })).toEqual({ ok: true });
    expect(host.installMachine).toHaveBeenCalledWith({ target: "me@box", name: "box", ssh: { port: 2222 } });
    await expect(invoke("local-terminal:machine-install", { target: "me@box", name: "box", via: "sh -c x" })).rejects.toThrow("invalid request");
    await expect(invoke("local-terminal:machine-update", { name: "-x", target: "me@box" })).rejects.toThrow("invalid request");
    // The update names the machine it was picked as: without its target it is refused.
    await expect(invoke("local-terminal:machine-update", { name: "box" })).rejects.toThrow("invalid request");
    expect(await invoke("local-terminal:machine-update", { name: "box", target: "me@box" })).toEqual({ ok: true });
    expect(host.updateMachine).toHaveBeenCalledWith({ name: "box", target: "me@box" });
    host.updateMachine.mockRejectedValueOnce(new Error("down"));
    expect(await invoke("local-terminal:machine-update", { name: "box", target: "me@box" })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("removes a finished terminal, and reports a refusal as not done", async () => {
    const { host, invoke } = setup();
    expect(await invoke("local-terminal:remove", { id: "vps/t3" })).toEqual({ ok: true });
    expect(host.remove).toHaveBeenCalledWith("vps/t3");
    host.remove.mockRejectedValueOnce(new Error("live"));
    expect(await invoke("local-terminal:remove", { id: "t3" })).toEqual({ ok: false });
  });

  // Spec 2706 layer 4.
  it("returns status facts to watch and marks terminals seen, here or on an added machine", async () => {
    const { host, invoke } = setup();
    expect(await invoke("local-terminal:watch", {})).toEqual({ status: "ready", terminals: [expect.objectContaining({ id: "t1", status: "done" })] });
    expect(await invoke("local-terminal:seen", { id: "vps/t4" })).toEqual({ ok: true });
    expect(host.seen).toHaveBeenCalledWith("vps/t4");
    await expect(invoke("local-terminal:seen", { id: "../t4" })).rejects.toThrow("invalid request");
    host.seen.mockRejectedValueOnce(new Error("not listed"));
    expect(await invoke("local-terminal:seen", { id: "t1" })).toEqual({ ok: false });
    host.watch.mockRejectedValueOnce(new Error("down"));
    expect(await invoke("local-terminal:watch", {})).toEqual({ status: "unavailable" });
  });

  it("rejects malformed requests without reaching the host", async () => {
    const { host, invoke } = setup();
    await expect(invoke("local-terminal:kill", { id: "../../etc/passwd" })).rejects.toThrow("invalid request");
    await expect(invoke("local-terminal:attach", { id: "t1", cols: 100_000, rows: 24 })).rejects.toThrow("invalid request");
    await expect(invoke("local-terminal:list", { extra: true })).rejects.toThrow("invalid request");
    expect(host.kill).not.toHaveBeenCalled();
    expect(host.attach).not.toHaveBeenCalled();
  });

  it("hands the window the attachment's port before replying, and takes it back on detach", async () => {
    const { host, invoke, sender, streams } = setup();
    await expect(invoke("local-terminal:attach", { id: "t1", cols: 80, rows: 24 })).resolves.toEqual({ ok: true, attachId: 5 });
    expect(streams.open).toHaveBeenCalledWith(5, sender);
    await expect(invoke("local-terminal:detach", { attachId: 5 })).resolves.toEqual({ ok: true });
    expect(streams.release).toHaveBeenCalledWith(5);
    expect(host.detach).toHaveBeenCalledWith(5);
    // A port handoff failure releases any partially opened port.
    streams.open.mockReturnValueOnce(false);
    streams.release.mockClear();
    await expect(invoke("local-terminal:attach", { id: "t1", cols: 80, rows: 24 })).resolves.toEqual({ ok: false });
    expect(streams.release).toHaveBeenCalledWith(5);
  });

  it("turns every failure into a fixed outcome that says why local terminals are missing", async () => {
    const { host, invoke, setStatus } = setup();
    host.list.mockRejectedValue(new Error("/Users/neo/.matrixos/dt/abc/herdr-core/mx.sock refused"));
    host.create.mockRejectedValue(new Error("secret path"));
    for (const status of ["not-installed", "unavailable", "version-mismatch"] as const) {
      setStatus(status);
      await expect(invoke("local-terminal:list", {})).resolves.toEqual({ status });
      await expect(invoke("local-terminal:create", { cols: 80, rows: 24 })).resolves.toEqual(status === "unavailable" ? { status, reason: "unknown" } : { status });
    }
    // A call that fails while the core is otherwise healthy is still a failure.
    setStatus("ready");
    await expect(invoke("local-terminal:list", {})).resolves.toEqual({ status: "unavailable" });
    // A failed start says why, as a bounded kind; the error's own text never reaches the window.
    await expect(invoke("local-terminal:create", { cols: 80, rows: 24 })).resolves.toEqual({ status: "unavailable", reason: "unknown" });
    host.create.mockRejectedValueOnce(new Error("local terminal call timed out"));
    await expect(invoke("local-terminal:create", { cols: 80, rows: 24 })).resolves.toEqual({ status: "unavailable", reason: "timeout" });
    host.create.mockRejectedValueOnce(new HcCallError("invalid_params"));
    await expect(invoke("local-terminal:create", { cols: 80, rows: 24 })).resolves.toEqual({ status: "unavailable", reason: "refused" });
    // Fault detected (Greptile, #3639): a reply without a valid address failed its schema and said nothing.
    host.create.mockRejectedValueOnce(z.object({ address: z.string() }).safeParse({}).error);
    await expect(invoke("local-terminal:create", { cols: 80, rows: 24 })).resolves.toEqual({ status: "unavailable", reason: "protocol" });
  });

  // Fault detected (Mac, 2026-11-22): every pane of a finished terminal logged a failure with no reason.
  it("logs a failed attach with the core's reason, but not a finished terminal's expected refusal", async () => {
    const { host, invoke } = setup();
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    host.attach.mockRejectedValueOnce(new HcCallError("finished"));
    await expect(invoke("local-terminal:attach", { id: "t1", cols: 80, rows: 24 })).resolves.toEqual({ ok: false });
    expect(warn).not.toHaveBeenCalled();
    host.attach.mockRejectedValueOnce(new HcCallError("not_found"));
    await expect(invoke("local-terminal:attach", { id: "t1", cols: 80, rows: 24 })).resolves.toEqual({ ok: false });
    expect(warn).toHaveBeenCalledWith("[local-terminals] local-terminal:attach failed:", "HcCallError (not_found): local terminal call failed");
  });

  it("reports a start that came too fast and a failed end", async () => {
    const { host, invoke } = setup();
    host.create.mockResolvedValueOnce(null);
    await expect(invoke("local-terminal:create", { cols: 80, rows: 24 })).resolves.toEqual({ status: "rate-limited" });
    host.kill.mockRejectedValueOnce(new Error("gone"));
    await expect(invoke("local-terminal:kill", { id: "t1" })).resolves.toEqual({ ok: false });
    await expect(invoke("local-terminal:attach", { id: "t1", cols: 80, rows: 24 })).resolves.toEqual({ ok: true, attachId: 5 });
  });

  // Spec 2706: the overview previews a terminal's screen; a failure is a fixed outcome, never the reason.
  it("reads a terminal's screen for the overview, and reports a failure without its reason", async () => {
    const { host, invoke } = setup();
    expect(await invoke("local-terminal:read", { id: "vps/t4" })).toEqual({ ok: true, text: "$ npm test\n  12 passing" });
    expect(host.read).toHaveBeenCalledWith("vps/t4");
    await expect(invoke("local-terminal:read", { id: "../t4" })).rejects.toThrow("invalid request");
    host.read.mockRejectedValueOnce(new Error("/Users/neo/secret refused"));
    expect(await invoke("local-terminal:read", { id: "t1" })).toEqual({ ok: false });
  });

  // Fault detected: the renderer can launch an arbitrary program, escape home, or
  // push an oversized or path-shaped file into the core.
  it("accepts only known agents, home-relative folders, bounded names and safe pasted files", async () => {
    const { host, invoke } = setup();
    await expect(invoke("local-terminal:create", { cols: 80, rows: 24, agent: "claude", folder: "projects/app" }))
      .resolves.toEqual({ status: "ready", id: "t2" });
    expect(host.create).toHaveBeenCalledWith({ cols: 80, rows: 24 }, { agent: "claude", folder: "projects/app" });
    for (const bad of [
      { cols: 80, rows: 24, agent: "bash" },
      { cols: 80, rows: 24, folder: "/etc" },
      { cols: 80, rows: 24, folder: "projects/../.." },
      { cols: 80, rows: 24, argv: ["rm"] },
    ]) {
      await expect(invoke("local-terminal:create", bad)).rejects.toThrow("invalid request");
    }
    await expect(invoke("local-terminal:rename", { id: "t1", name: "x\u0007" })).rejects.toThrow("invalid request");
    await expect(invoke("local-terminal:put", { id: "t1", name: "../shot.png", dataBase64: "aGk=" })).rejects.toThrow("invalid request");
    await expect(invoke("local-terminal:put", { id: "t1", name: "shot.png", dataBase64: "a".repeat(12_000_000) })).rejects.toThrow("invalid request");
    await expect(invoke("local-terminal:put", { id: "t1", name: "shot.png", dataBase64: "aGk=" })).resolves.toEqual({ ok: true, path: "/tmp/hc/t1/shot.png" });
    await expect(invoke("local-terminal:put", { id: "t1", name: "shot.png", dataBase64: "a=b" })).rejects.toThrow("invalid request");
  });

  // Fault detected (Greptile on #3300): a zero-byte file encodes to "", which the contract
  // rejected, so pasting it said "File upload failed. Try again." although herdr-core
  // writes empty files and a retry could never succeed.
  it("pastes an empty file", async () => {
    const { host, invoke } = setup();
    await expect(invoke("local-terminal:put", { id: "t1", name: "empty.txt", dataBase64: "" })).resolves.toEqual({ ok: true, path: "/tmp/hc/t1/shot.png" });
    expect(host.put).toHaveBeenCalledWith("t1", "empty.txt", "");
  });

  it("reports a failed rename or put as a fixed outcome", async () => {
    const { host, invoke } = setup();
    host.rename.mockRejectedValueOnce(new Error("core said /private/path"));
    host.put.mockRejectedValueOnce(new Error("core said /private/path"));
    await expect(invoke("local-terminal:rename", { id: "t1", name: "review" })).resolves.toEqual({ ok: false });
    await expect(invoke("local-terminal:put", { id: "t1", name: "a.png", dataBase64: "aGk=" })).resolves.toEqual({ ok: false });
  });
});
