// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveControlClientFrameSchema, DEFAULT_LIVE_CONTROL_SETTINGS, type LiveControlServerFrame } from "../../packages/contracts/src/live-control.js";
import { LiveControl } from "../../packages/ui/src/live-control/LiveControl.js";
import { LiveControlSettingsPanel } from "../../packages/ui/src/live-control/LiveControlSettingsPanel.js";
import { LiveControlTargetPicker } from "../../packages/ui/src/live-control/LiveControlTargetPicker.js";
import { LiveControlSettingsConflict } from "../../packages/ui/src/live-control/settings-client.js";

// Outcome: from any host, the owner can start Live Control, see what it does,
// answer a review, and stop it; and the bar is absent whenever it could not work.
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

class FakeSocket {
  readyState = 1;
  sent: unknown[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  // Every frame the client sends must be one the gateway contract accepts.
  send(data: string) { this.sent.push(LiveControlClientFrameSchema.parse(JSON.parse(data))); }
  close() { this.readyState = 3; this.onclose?.(); }
  emit(frame: LiveControlServerFrame) { act(() => { this.onmessage?.({ data: JSON.stringify(frame) }); }); }
}
const READY = { status: "ready", screens: ["matrix_browser"] };

function mount(options: { capabilities?: unknown; flag?: boolean; runShellAction?: (kind: string, target: string) => boolean } = {}) {
  const socket = new FakeSocket();
  const onSessionStart = vi.fn();
  const featureFlags = options.flag === undefined ? undefined : { subscribe: (_key: string, listener: (value: boolean) => void) => { listener(options.flag!); return () => {}; } };
  render(<LiveControl zIndex={670} featureFlags={featureFlags} loadCapabilities={async () => options.capabilities ?? READY}
    ports={{ openSocket: async () => socket as unknown as WebSocket, onSessionStart, runShellAction: options.runShellAction }} />);
  return { socket, onSessionStart };
}
async function started(options: Parameters<typeof mount>[0] = {}) {
  const mounted = mount(options);
  fireEvent.click(await screen.findByRole("button", { name: "Start Live Control" }));
  await waitFor(() => expect(mounted.socket.sent).toEqual([{ type: "start", screen: "matrix_browser" }]));
  mounted.socket.emit({ type: "ready", sessionId: "s1" });
  mounted.socket.emit({ type: "state", phase: "idle", revision: 1 });
  return mounted;
}

describe("Live Control bar", () => {
  it("is absent when the computer says it is unavailable, or the flag is off", async () => {
    mount({ capabilities: { status: "unavailable", reason: "disabled", screens: [] } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button", { name: "Start Live Control" })).toBeNull();
    cleanup();
    mount({ flag: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button", { name: "Start Live Control" })).toBeNull();
    cleanup();
    mount({ flag: true });
    expect(await screen.findByRole("button", { name: "Start Live Control" })).toBeTruthy();
  });

  it("offers its own desktop and app names when the host has them, and answers reads of that desktop", async () => {
    const socket = new FakeSocket();
    const desktop = { label: "Matrix", observe: vi.fn(async () => ({ ok: true as const, reading: { id: "d1", title: "Matrix desktop", elements: [{ index: 0, role: "button", name: "Chat" }] } })), execute: vi.fn(async () => ({ ok: true as const })) };
    render(<LiveControl zIndex={670} loadCapabilities={async () => READY}
      ports={{ openSocket: async () => socket as unknown as WebSocket, desktop, appNames: () => ["Chat", " Files ", "Chat", ""] }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Start Live Control" }));
    await waitFor(() => expect(socket.sent).toEqual([{ type: "start", screen: "matrix_browser", desktop: true, apps: ["Chat", "Files"] }]));
    socket.emit({ type: "ready", sessionId: "s1" });
    socket.emit({ type: "screen.observe", requestId: "sr_1" });
    await waitFor(() => expect(socket.sent.at(-1)).toEqual({ type: "screen.reading", requestId: "sr_1", reading: { id: "d1", title: "Matrix desktop", elements: [{ index: 0, role: "button", name: "Chat" }] } }));
    socket.emit({ type: "screen.execute", requestId: "sr_2", readingId: "d1", command: { kind: "click", element: 0 }, element: { index: 0, role: "button", name: "Chat" } });
    await waitFor(() => expect(socket.sent.at(-1)).toEqual({ type: "screen.result", requestId: "sr_2", ok: true }));
    expect(desktop.execute).toHaveBeenCalledWith({ readingId: "d1", command: { kind: "click", element: 0 }, element: { index: 0, role: "button", name: "Chat" } });
  });

  it("sends what the owner types and shows what Matrix does with it", async () => {
    const { socket, onSessionStart } = await started();
    expect(onSessionStart).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe("Ready");
    fireEvent.change(screen.getByLabelText("Tell Matrix what to do"), { target: { value: "add buy milk" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(socket.sent.at(-1)).toEqual({ type: "text", text: "add buy milk" });
    expect((screen.getByLabelText("Tell Matrix what to do") as HTMLInputElement).value).toBe("");
    socket.emit({ type: "state", phase: "acting", revision: 2 });
    socket.emit({ type: "command", command: { kind: "click", element: 1 }, element: { index: 1, role: "button", name: "Add" } });
    expect(screen.getByText("add buy milk")).toBeTruthy();
    expect(screen.getByText("Click “Add”")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Working…");
  });

  it("asks before a send and reports the owner's answer", async () => {
    const { socket } = await started();
    socket.emit({ type: "state", phase: "reviewing", revision: 2 });
    socket.emit({ type: "review.request", reviewId: "rv_1", action: "send", element: { index: 3, role: "button", name: "Send report" }, expiresInMs: 30_000 });
    const card = screen.getByRole("group", { name: "Matrix needs your OK" });
    expect(card.textContent).toContain("about to send this");
    expect(card.textContent).toContain("Send report");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(socket.sent.at(-1)).toEqual({ type: "review.answer", reviewId: "rv_1", allow: false });
    socket.emit({ type: "review.closed", reviewId: "rv_1", outcome: "denied" });
    expect(screen.queryByRole("group", { name: "Matrix needs your OK" })).toBeNull();
    expect(screen.getByText("Not done.")).toBeTruthy();
  });

  it("stops on the Stop button and on Esc pressed twice, but not once", async () => {
    const { socket } = await started();
    socket.emit({ type: "state", phase: "acting", revision: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(socket.sent.at(-1)).toEqual({ type: "stop" });
    const before = socket.sent.length;
    fireEvent.keyDown(window, { key: "Escape" });
    expect(socket.sent).toHaveLength(before);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(socket.sent).toHaveLength(before + 1);
    expect(socket.sent.at(-1)).toEqual({ type: "stop" });
  });

  it("opens a Matrix app when asked and reports whether it could", async () => {
    const runShellAction = vi.fn((_kind: string, target: string) => target === "Terminal");
    const { socket } = await started({ runShellAction });
    socket.emit({ type: "shell.action", actionId: "sa_1", kind: "open", target: "Terminal" });
    await waitFor(() => expect(socket.sent.at(-1)).toEqual({ type: "shell.result", actionId: "sa_1", ok: true }));
    socket.emit({ type: "shell.action", actionId: "sa_2", kind: "open", target: "Nope" });
    await waitFor(() => expect(socket.sent.at(-1)).toEqual({ type: "shell.result", actionId: "sa_2", ok: false }));
    expect(runShellAction).toHaveBeenCalledWith("open", "Terminal");
  });

  it("ends the session when the owner closes the bar, and says so when the server ends it", async () => {
    const { socket } = await started();
    socket.emit({ type: "ended", reason: "idle" });
    expect(screen.getByText("Live Control ended after a quiet spell.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start again" })).toBeTruthy();
    cleanup();
    const second = await started();
    fireEvent.click(screen.getByRole("button", { name: "End Live Control" }));
    expect(second.socket.sent.at(-1)).toEqual({ type: "end" });
    expect(second.socket.readyState).toBe(3);
    expect(await screen.findByRole("button", { name: "Start Live Control" })).toBeTruthy();
  });
});

describe("Live Control on a screen the client runs", () => {
  const READING = { id: "r7", title: "Notes", elements: [{ index: 0, role: "button", name: "New Note" }] };
  function mountMac(screenPort: { observe: ReturnType<typeof vi.fn>; execute: ReturnType<typeof vi.fn> }) {
    const socket = new FakeSocket();
    const onSessionStart = vi.fn();
    render(<LiveControl zIndex={670} loadCapabilities={async () => ({ status: "ready", screens: ["matrix_browser", "mac"] })}
      launcherExtra={<span>pick a target</span>}
      ports={{ openSocket: async () => socket as unknown as WebSocket, onSessionStart, screen: { label: "Notes", ...screenPort } }} />);
    return { socket, onSessionStart };
  }

  it("starts a session on the owner's Mac, says which app it drives, and answers the computer's reads and commands", async () => {
    const observe = vi.fn(async () => ({ ok: true as const, reading: READING }));
    const execute = vi.fn(async () => ({ ok: true as const }));
    const { socket, onSessionStart } = mountMac({ observe, execute });
    expect(await screen.findByText("pick a target")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Start Live Control" }));
    await waitFor(() => expect(socket.sent).toEqual([{ type: "start", screen: "mac" }]));
    // The Matrix Browser is not brought forward for a session that drives something else.
    expect(onSessionStart).not.toHaveBeenCalled();
    socket.emit({ type: "ready", sessionId: "s1" });
    socket.emit({ type: "state", phase: "idle", revision: 1 });
    expect(screen.getByText("Notes").closest("p")?.textContent).toBe("Controlling Notes on this Mac");

    socket.emit({ type: "screen.observe", requestId: "sr_1" });
    await waitFor(() => expect(socket.sent).toContainEqual({ type: "screen.reading", requestId: "sr_1", reading: READING }));
    socket.emit({ type: "screen.execute", requestId: "sr_2", readingId: "r7", command: { kind: "click", element: 0 }, element: READING.elements[0]! });
    await waitFor(() => expect(socket.sent).toContainEqual({ type: "screen.result", requestId: "sr_2", ok: true }));
    expect(execute).toHaveBeenCalledWith({ readingId: "r7", command: { kind: "click", element: 0 }, element: READING.elements[0] });
  });

  it("tells the computer when the Mac could not do it, with a fixed code and never the error itself", async () => {
    const observe = vi.fn(async () => ({ ok: false as const, code: "needs_permission" as const }));
    const execute = vi.fn(async () => { throw new Error("/Users/someone/private path"); });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { socket } = mountMac({ observe, execute });
    fireEvent.click(await screen.findByRole("button", { name: "Start Live Control" }));
    await waitFor(() => expect(socket.sent).toHaveLength(1));
    socket.emit({ type: "screen.observe", requestId: "sr_1" });
    await waitFor(() => expect(socket.sent).toContainEqual({ type: "screen.failed", requestId: "sr_1", code: "needs_permission" }));
    socket.emit({ type: "screen.execute", requestId: "sr_2", readingId: "r7", command: { kind: "click", element: 0 } });
    await waitFor(() => expect(socket.sent).toContainEqual({ type: "screen.failed", requestId: "sr_2", code: "unavailable" }));
    expect(JSON.stringify(socket.sent)).not.toContain("private path");
  });

  it("refuses a screen request in a session that drives the Matrix Browser", async () => {
    const { socket } = await started();
    socket.emit({ type: "screen.observe", requestId: "sr_1" });
    await waitFor(() => expect(socket.sent).toContainEqual({ type: "screen.failed", requestId: "sr_1", code: "unavailable" }));
  });
});

describe("Live Control target picker", () => {
  it("shows what is chosen and, when the Mac needs permission first, how to give it", async () => {
    const onAction = vi.fn();
    render(<LiveControlTargetPicker value="app:41" onChange={() => {}} targets={[{ value: "matrix_browser", label: "Matrix Browser" }, { value: "app:41", label: "Notes on this Mac" }]}
      notice={{ text: "Allow Matrix OS under Accessibility.", action: "Open System Settings", onAction }} />);
    expect(screen.getByRole("combobox", { name: "What Live Control drives" }).textContent).toContain("Notes on this Mac");
    expect(screen.getByRole("status").textContent).toContain("Allow Matrix OS under Accessibility.");
    fireEvent.click(screen.getByRole("button", { name: "Open System Settings" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

describe("Live Control settings panel", () => {
  it("loads the owner's settings, saves a change, and keeps the draft when another window got there first", async () => {
    let stored = { ...DEFAULT_LIVE_CONTROL_SETTINGS };
    const save = vi.fn(async (next: typeof stored) => { stored = { ...next, revision: stored.revision + 1 }; return stored; });
    render(<LiveControlSettingsPanel client={{ load: async () => stored, save }} />);
    const instructions = await screen.findByPlaceholderText("For example: use Apple Mail for email.") as HTMLTextAreaElement;
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Deliberate/ }));
    fireEvent.change(instructions, { target: { value: "Use Apple Mail for email." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByText("Saved.")).toBeTruthy());
    expect(save.mock.calls[0]![0]).toMatchObject({ revision: 0, actionSpeed: "deliberate", instructions: "Use Apple Mail for email." });

    save.mockRejectedValueOnce(new LiveControlSettingsConflict());
    fireEvent.change(instructions, { target: { value: "Something I just typed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByText(/changed in another window/)).toBeTruthy());
    expect(instructions.value).toBe("Something I just typed");
  });

  it("says so and offers a retry when the settings cannot be loaded", async () => {
    render(<LiveControlSettingsPanel client={{ load: async () => { throw new Error("offline"); }, save: async () => ({}) }} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Live Control settings could not be loaded.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
