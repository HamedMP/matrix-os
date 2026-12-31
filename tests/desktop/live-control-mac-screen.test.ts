import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createLiveControlHelper, LiveControlHelperError, type LiveControlHelper } from "../../desktop/src/main/live-control/helper-client";
import { registerLiveControlMacIpc } from "../../desktop/src/main/live-control/mac-screen";
import { liveControlHelperPath } from "../../desktop/src/main/live-control/register";
import { INVOKE_CHANNELS } from "../../desktop/src/shared/ipc-contract";
import { windowMayInvoke } from "../../desktop/src/shared/terminal-window";

// Outcome: the owner's Mac is read and driven only through the trusted core,
// only for the main window, and only with fixed codes coming back.
const MAIN = { sender: "main" };
function harness(replies: Record<string, unknown> | null, options: { throws?: Error } = {}) {
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  const requests: Record<string, unknown>[] = [];
  const helper: LiveControlHelper | null = replies === null ? null : {
    request: async (payload) => {
      requests.push(payload);
      if (options.throws) throw options.throws;
      return (replies[String(payload.op)] ?? { ok: false, error: "unknown_op" }) as Record<string, unknown>;
    },
    dispose: vi.fn(),
  };
  const openExternal = vi.fn(async () => undefined);
  const registered = registerLiveControlMacIpc({ handle: (channel, listener) => { handlers.set(channel, listener); } }, { helper, isTrustedSender: (event) => event === MAIN, openExternal });
  const call = (channel: string, payload: unknown, event: unknown = MAIN) => handlers.get(channel)!(event, payload);
  return { call, requests, helper, openExternal, registered, handlers };
}
const OBSERVED = {
  ok: true, reading: "r7", app: "Notes", title: "All iCloud", secureFieldVisible: false, window: [0, 0, 800, 600],
  elements: [
    { index: 0, role: "button", name: "New Note", frame: [10, 10, 40, 20] },
    { index: 1, role: "checkbox", name: "Done", state: "unchecked", frame: [10, 40, 20, 20] },
    { index: 2, role: "textbox", name: "Search", state: "weird", value: "private text", frame: [10, 70, 200, 20] },
  ],
};

describe("Live Control's Mac screen in the trusted core", () => {
  it("is callable by the main window only, and is part of the shared contract", async () => {
    const h = harness({ status: { ok: true, accessibility: true } });
    for (const channel of h.handlers.keys()) {
      expect(INVOKE_CHANNELS).toHaveProperty(channel);
      expect(windowMayInvoke("terminal", channel)).toBe(false);
    }
    await expect(h.call("live-control:mac-status", {}, { sender: "app-view" })).rejects.toThrow("Invalid request");
    await expect(h.call("live-control:mac-observe", { appId: 12 }, { sender: "app-view" })).rejects.toThrow("Invalid request");
    expect(h.requests).toEqual([]);
  });

  it("reports the Mac screen unsupported where there is no helper or it cannot run", async () => {
    expect(await harness(null).call("live-control:mac-status", {})).toEqual({ supported: false, accessibility: false });
    expect(await harness({}, { throws: new LiveControlHelperError("unavailable") }).call("live-control:mac-status", {})).toEqual({ supported: false, accessibility: false });
    expect(await harness(null).call("live-control:mac-observe", { appId: 12 })).toEqual({ ok: false, code: "unavailable" });
    expect(await harness({ status: { ok: true, accessibility: false } }).call("live-control:mac-status", {})).toEqual({ supported: true, accessibility: false });
  });

  it("lists apps the owner may pick, leaving out the ones Live Control refuses", async () => {
    const h = harness({ apps: { ok: true, apps: [{ pid: 41, name: "Notes", bundleId: "com.apple.Notes", refused: false }, { pid: 42, name: "Passwords", refused: true }, { pid: -1, name: "Bad" }, { pid: 43, name: "" }] } });
    expect(await h.call("live-control:mac-apps", {})).toEqual({ apps: [{ id: 41, name: "Notes" }] });
  });

  it("returns a reading with names, roles and tick state, and nothing a field contains", async () => {
    const h = harness({ observe: OBSERVED });
    const result = await h.call("live-control:mac-observe", { appId: 41 }) as { ok: true; reading: { elements: Array<Record<string, unknown>> } };
    expect(result).toEqual({ ok: true, reading: { id: "r7", title: "Notes: All iCloud", elements: [
      { index: 0, role: "button", name: "New Note" }, { index: 1, role: "checkbox", name: "Done", state: "unchecked" }, { index: 2, role: "textbox", name: "Search" },
    ] } });
    expect(JSON.stringify(result)).not.toContain("private text");
    expect(h.requests).toEqual([{ op: "observe", pid: 41 }]);
  });

  it.each([
    ["needs_accessibility", "needs_permission"], ["refused_app", "refused"], ["no_window", "unavailable"], ["/Users/someone/secret EACCES", "unavailable"],
  ])("turns the helper's %s into the fixed code %s", async (error, code) => {
    expect(await harness({ observe: { ok: false, error } }).call("live-control:mac-observe", { appId: 41 })).toEqual({ ok: false, code });
  });

  it("passes one command to the helper for the reading it was planned on", async () => {
    const h = harness({ act: { ok: true } });
    expect(await h.call("live-control:mac-execute", { appId: 41, readingId: "r7", command: { kind: "click", element: 0 }, element: { index: 0, role: "button", name: "New Note" } })).toEqual({ ok: true });
    expect(await h.call("live-control:mac-execute", { appId: 41, readingId: "r7", command: { kind: "press", keys: ["meta", "shift", "n"] } })).toEqual({ ok: true });
    expect(await h.call("live-control:mac-execute", { appId: 41, readingId: "r7", command: { kind: "type", text: "Buy milk" } })).toEqual({ ok: true });
    expect(h.requests).toEqual([
      { op: "act", pid: 41, reading: "r7", action: "click", element: 0 },
      { op: "act", pid: 41, reading: "r7", action: "press", key: "n", modifiers: ["meta", "shift"] },
      { op: "act", pid: 41, reading: "r7", action: "type", text: "Buy milk" },
    ]);
  });

  it("reports a changed screen, a refused shortcut and a command the Mac cannot run, without running anything else", async () => {
    expect(await harness({ act: { ok: false, error: "stale" } }).call("live-control:mac-execute", { appId: 41, readingId: "r7", command: { kind: "click", element: 0 }, element: { index: 0, role: "button", name: "New Note" } })).toEqual({ ok: false, code: "screen_changed" });
    expect(await harness({ act: { ok: false, error: "refused_chord" } }).call("live-control:mac-execute", { appId: 41, readingId: "r7", command: { kind: "press", keys: ["meta", "q"] } })).toEqual({ ok: false, code: "refused" });
    const h = harness({ act: { ok: true } });
    expect(await h.call("live-control:mac-execute", { appId: 41, readingId: "r7", command: { kind: "open", target: "Mail" } })).toEqual({ ok: false, code: "unsupported" });
    expect(await h.call("live-control:mac-execute", { appId: 41, readingId: "r7", command: { kind: "click", element: 0 } })).toEqual({ ok: false, code: "unsupported" });
    expect(h.requests).toEqual([]);
    await expect(h.call("live-control:mac-execute", { appId: 41, readingId: "../r7", command: { kind: "click", element: 0 } })).rejects.toThrow();
  });

  it("opens only the Accessibility settings page, and stops the helper on quit", async () => {
    const h = harness({});
    expect(await h.call("live-control:mac-open-settings", {})).toEqual({ ok: true });
    expect(h.openExternal).toHaveBeenCalledWith("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
    h.registered.dispose();
    expect(h.helper!.dispose).toHaveBeenCalled();
  });

  it("looks for the helper only on a Mac", () => {
    const base = { resourcesPath: "/Applications/Matrix OS.app/Contents/Resources", appPath: "/repo/desktop" };
    expect(liveControlHelperPath({ ...base, platform: "darwin", isPackaged: true })).toBe("/Applications/Matrix OS.app/Contents/Resources/live-control/live-control-helper");
    expect(liveControlHelperPath({ ...base, platform: "darwin", isPackaged: false })).toBe("/repo/desktop/build/live-control/live-control-helper");
    expect(liveControlHelperPath({ ...base, platform: "linux", isPackaged: true })).toBeNull();
    expect(liveControlHelperPath({ ...base, platform: "win32", isPackaged: true })).toBeNull();
  });
});

describe("the helper process client", () => {
  function fakeChild() {
    const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; killed: boolean; kill(): void };
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.killed = false;
    child.kill = () => { child.killed = true; };
    const lines: Array<Record<string, unknown>> = [];
    child.stdin.on("data", (chunk: Buffer) => { for (const line of chunk.toString().split("\n").filter(Boolean)) lines.push(JSON.parse(line)); });
    return { child, lines };
  }

  it("starts the helper on first use and matches each reply to its request", async () => {
    const { child, lines } = fakeChild();
    const spawn = vi.fn(() => child as never);
    const helper = createLiveControlHelper({ path: "/helper", spawn });
    expect(spawn).not.toHaveBeenCalled();
    const first = helper.request({ op: "status" });
    const second = helper.request({ op: "apps" });
    await vi.waitFor(() => expect(lines).toHaveLength(2));
    child.stdout.write(`${JSON.stringify({ id: lines[1]!.id, ok: true, apps: [] })}\nnot json\n${JSON.stringify({ id: 999, ok: true })}\n`);
    child.stdout.write(`${JSON.stringify({ id: lines[0]!.id, ok: true, accessibility: true })}\n`);
    await expect(first).resolves.toMatchObject({ accessibility: true });
    await expect(second).resolves.toMatchObject({ apps: [] });
    expect(spawn).toHaveBeenCalledTimes(1);
    helper.dispose();
    expect(child.killed).toBe(true);
  });

  it("fails waiting requests when the helper exits or stays silent, and starts it again next time", async () => {
    const children = [fakeChild(), fakeChild()];
    let next = 0;
    const helper = createLiveControlHelper({ path: "/helper", spawn: () => children[next++]!.child as never });
    const lost = helper.request({ op: "observe", pid: 1 });
    children[0]!.child.emit("exit", 1);
    await expect(lost).rejects.toMatchObject({ code: "unavailable" });
    await expect(helper.request({ op: "status" }, 20)).rejects.toMatchObject({ code: "timeout" });
    expect(next).toBe(2);
    helper.dispose();
    await expect(helper.request({ op: "status" })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("does not start a helper that is missing, or queue without limit", async () => {
    const helper = createLiveControlHelper({ path: "/missing", spawn: () => { throw new Error("ENOENT"); } });
    await expect(helper.request({ op: "status" })).rejects.toMatchObject({ code: "unavailable" });
    const { child } = fakeChild();
    const busy = createLiveControlHelper({ path: "/helper", spawn: () => child as never });
    const waiting = Promise.allSettled(Array.from({ length: 8 }, () => busy.request({ op: "status" }, 5000)));
    await expect(busy.request({ op: "status" })).rejects.toMatchObject({ code: "busy" });
    busy.dispose();
    // Disposing fails every request still waiting, so none is left hanging.
    expect((await waiting).map((result) => result.status)).toEqual(Array.from({ length: 8 }, () => "rejected"));
  });
});
