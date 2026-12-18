import { afterEach, describe, expect, it, vi } from "vitest";
import { AppOsTerminalFrameSchema } from "@matrix-os/contracts/app-os";
import { ATTACH, CHAT_REF, HERDR_REF, OWNERSHIP_KEY, REF, appOsHarness, cleanupHarness, output, settle, snapshot } from "./stream-harness.js";

afterEach(cleanupHarness);

describe("terminal.tab.attach", () => {
  it("opens once attached, and adds the fixed terminal ref to what the app sends", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t", { ...ATTACH, fromSeq: 12 });
    expect(h.attachments[0]!.input).toMatchObject({ mode: "soft", fromSeq: 12, viewerId: expect.stringMatching(/^app:/) });
    expect(peer.received.t).toEqual([{ type: "attached", canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0, ownership: "observer" }]);
    peer.type("t", "ls\r");
    peer.send({ type: "data", id: "t", frame: { type: "resize", size: { cols: 90, rows: 30 } } });
    await vi.waitFor(() => expect(h.attachments[0]!.sent).toEqual([
      { type: "input", data: "ls\r", terminalRef: REF },
      { type: "resize", size: { cols: 90, rows: 30 }, mode: "soft", terminalRef: REF },
    ]));
  });

  it("opens on the attached frame, not on one before it", async () => {
    const h = await appOsHarness();
    let emit = (_frame: Record<string, unknown>) => {};
    h.runtime.attach.mockImplementationOnce(((input: { onFrame(frame: unknown): void }) => {
      emit = (frame) => input.onFrame({ terminalRef: REF, revision: 1, ...frame });
      return { send: () => {}, close: () => {} };
    }) as never);
    const peer = await h.connect();
    peer.open("t");
    await vi.waitFor(() => expect(h.runtime.attach).toHaveBeenCalled());
    emit(output(1, "early"));
    expect(peer.of("t")).toEqual([]);
    emit({ type: "attached", canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0 });
    expect(peer.of("t").map((frame) => frame.type)).toEqual(["opened", "event"]);
    expect(peer.received.t!.map((event) => event.type)).toEqual(["attached"]);
  });

  it("projects runtime frames: own fields only, no scroll state or pong", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    const { emit } = h.attachments[0]!;
    emit({ type: "scroll-state", state: null });
    emit({ type: "pong" });
    emit(output(3, "hi"));
    emit({ type: "lease-revoked", epoch: 4 });
    expect(peer.received.t!.slice(1)).toEqual([output(3, "hi"), { type: "lease-revoked" }]);
  });

  it.each([
    [{ type: "error", code: "runtime_unavailable", message: "spawn /opt/matrix/zellij ENOENT" }, "unavailable"],
    [{ type: "error", code: "not_found", message: "no tab at /home/matrix" }, "not_found"],
    [{ type: "safe-error", error: { code: "conflict", safeMessage: "zellij conflict", retryable: false } }, "busy"],
    [{ type: "safe-error", error: { code: "toString", safeMessage: "anthropic failed", retryable: false } }, "unavailable"],
  ])("maps the runtime error %j to %s with its fixed message", async (frame, code) => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    h.attachments[0]!.emit(frame);
    const event = AppOsTerminalFrameSchema.parse(peer.received.t!.at(-1));
    expect(event).toMatchObject({ type: "error", code });
    expect(JSON.stringify(event)).not.toMatch(/matrix|zellij|anthropic/i);
  });

  it("observes without taking the lease, and cannot type or disturb the writer", async () => {
    const h = await appOsHarness();
    const onRevoked = vi.fn();
    h.ownership.attach({ key: OWNERSHIP_KEY, viewerId: "person", exclusive: true, onRevoked });
    const peer = await h.connect();
    await peer.opened("t", { ...ATTACH, mode: "observe" });
    expect(peer.received.t![0]).toMatchObject({ type: "attached", ownership: "observer" });
    peer.type("t", "rm -rf ~\r");
    await vi.waitFor(() => expect(peer.received.t!.at(-1)).toMatchObject({ type: "error", code: "denied" }));
    expect(h.attachments[0]!.sent.filter((frame) => frame.type === "input")).toEqual([]);
    expect(onRevoked).not.toHaveBeenCalled();
  });

  it("observes only, even when nobody else holds the tab", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t", { ...ATTACH, mode: "observe" });
    peer.type("t", "whoami\r");
    await vi.waitFor(() => expect(peer.received.t!.at(-1)).toMatchObject({ type: "error", code: "denied" }));
    expect(h.attachments[0]!.sent.filter((frame) => frame.type === "input")).toEqual([]);
  });

  it("takes the exclusive lease for control, and reports losing it", async () => {
    const h = await appOsHarness();
    const onRevoked = vi.fn();
    h.ownership.attach({ key: OWNERSHIP_KEY, viewerId: "person", exclusive: true, onRevoked });
    const peer = await h.connect();
    await peer.opened("t");
    expect(onRevoked).toHaveBeenCalledOnce();
    h.ownership.claim(OWNERSHIP_KEY, "person");
    expect(peer.received.t!.at(-1)).toEqual({ type: "lease-revoked" });
    peer.type("t", "late\r");
    await vi.waitFor(() => expect(peer.received.t!.at(-1)).toMatchObject({ type: "error", code: "busy" }));
    expect(h.attachments[0]!.sent.filter((frame) => frame.type === "input")).toEqual([]);
  });

  it("refuses Herdr, missing and Chat-bound tabs without attaching", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    peer.open("herdr", { ...ATTACH, ref: HERDR_REF });
    peer.open("missing", { ...ATTACH, ref: { ...REF, tabId: `tt_${"e".repeat(32)}` } });
    peer.open("chat", { ...ATTACH, ref: CHAT_REF });
    await vi.waitFor(() => expect([peer.refusedWith("herdr"), peer.refusedWith("missing"), peer.refusedWith("chat")])
      .toEqual([["not_found"], ["not_found"], ["denied"]]));
    expect(h.attachments).toEqual([]);
  });

  it.each([
    ["a chat id", { chatId: "chat_1" }], ["an attachment token", { attachmentToken: "a".repeat(48) }],
    ["a size out of range", { cols: 1 }], ["an unknown mode", { mode: "owner" }],
  ])("refuses input with %s before asking for authorization", async (_name, extra) => {
    const h = await appOsHarness();
    const peer = await h.connect();
    peer.open("t", { ...ATTACH, ...extra });
    await vi.waitFor(() => expect(peer.refusedWith("t")).toEqual(["invalid_request"]));
    expect(h.authorize).not.toHaveBeenCalled();
    expect(h.attachments).toEqual([]);
  });

  it("answers unavailable when the runtime cannot be reached", async () => {
    const h = await appOsHarness();
    h.listWorkspaces.mockRejectedValue(new Error("connect ENOENT /run/matrix/terminal.sock"));
    const peer = await h.connect();
    peer.open("t");
    await vi.waitFor(() => expect(peer.refusedWith("t")).toEqual(["unavailable"]));
    expect(JSON.stringify(peer.frames)).not.toContain("/run/matrix");
  });

  it("reports a frame it cannot send as an error event and keeps the stream", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    peer.send({ type: "data", id: "t", frame: { type: "resize", size: { cols: 90, rows: 30 }, mode: "hard" } });
    peer.send({ type: "data", id: "t", frame: { type: "input", data: "x", terminalRef: CHAT_REF } });
    await settle();
    expect(peer.received.t!.slice(1).map((event) => event.code)).toEqual(["invalid_request", "invalid_request"]);
    expect(h.attachments[0]!.sent).toEqual([]);
    expect(peer.closedWith("t")).toEqual([]);
  });

  it("ends after the exit event, and is unavailable when the runtime drops", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("a");
    await peer.opened("b");
    h.attachments[0]!.emit({ type: "exit", exitCode: 0 });
    h.attachments[0]!.input.onClose();
    h.attachments[1]!.input.onClose();
    expect(peer.received.a!.at(-1)).toEqual({ type: "exit", exitCode: 0 });
    expect([peer.closedWith("a"), peer.closedWith("b")]).toEqual([["ended"], ["unavailable"]]);
    expect(h.attachments.every((attachment) => attachment.closed)).toBe(true);
  });

  it("delivers a full 5 MiB snapshot with multi-byte text exactly", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    const ansi = "\u001b[1m界😀é".repeat(5 * 1024 * 1024 / 8 - 1);
    h.attachments[0]!.emit(snapshot(ansi));
    expect(peer.received.t!.at(-1)).toEqual(snapshot(ansi));
  });

  it("numbers each large event of a stream, so a host accepts every one", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    for (const letter of ["a", "b"]) h.attachments[0]!.emit(snapshot(letter.repeat(200_000)));
    expect(peer.received.t!.slice(1)).toEqual([snapshot("a".repeat(200_000)), snapshot("b".repeat(200_000))]);
  });

  it("keeps the viewer alive while its socket is, without the app sending anything", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const h = await appOsHarness();
      const peer = await h.connect();
      peer.open("t");
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(peer.has("opened", "t")).toBe(true));
      for (let elapsed = 0; elapsed < 100_000; elapsed += 20_000) {
        peer.send({ type: "ping" });
        await vi.advanceTimersByTimeAsync(20_000);
      }
      expect(h.attachments[0]!.sent.filter((frame) => frame.type === "ping").length).toBeGreaterThanOrEqual(3);
      expect(h.ownership.attachedViewerCount()).toBe(1);
    } finally { vi.useRealTimers(); }
  });
});

describe("terminal.events", () => {
  it("sends names and status, and never a Herdr terminal, folder or attention frame", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("e", {}, "terminal.events");
    await h.hub.tick();
    await vi.waitFor(() => expect(peer.received.e).toEqual([{
      type: "snapshot", seq: expect.any(Number), tabs: [{ ref: REF, name: "Main", state: "live" }],
    }]));
    h.listWorkspaces.mockResolvedValue([{ id: HERDR_REF.workspaceId, scope: "main", status: "running", tabs: [] }]);
    await h.hub.tick();
    expect(peer.received.e!.slice(1)).toEqual([{ type: "event", seq: expect.any(Number), event: { kind: "removed", ref: REF } }]);
    expect(peer.closedWith("e")).toEqual([]);
  });

  it("keeps an agent's status and drops when it was reported", async () => {
    const listed = { ref: REF, name: "Main", state: "live", agentStatus: "working" };
    const h = await appOsHarness({ terminalEvents: { subscribe: ({ send }: { send(frame: unknown): void }) => {
      queueMicrotask(() => send({ type: "snapshot", seq: 1, tabs: [{ ...listed, statusAt: "2026-12-02T10:00:00.000Z" }] }));
      return { touch() {}, close() {} };
    } } });
    const peer = await h.connect();
    await peer.opened("e", {}, "terminal.events");
    await vi.waitFor(() => expect(peer.received.e).toEqual([{ type: "snapshot", seq: 1, tabs: [listed] }]));
  });

  it("closes as unavailable when terminal events shut down", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("e", {}, "terminal.events");
    h.hub.shutdown();
    await vi.waitFor(() => expect(peer.closedWith("e")).toEqual(["unavailable"]));
    peer.open("late", {}, "terminal.events");
    await vi.waitFor(() => expect(peer.refusedWith("late")).toEqual(["unavailable"]));
  });

  it("is refused for a principal who does not own this computer's terminals", async () => {
    const h = await appOsHarness({ resolveOwner: () => ({ ok: true, principal: { userId: "user_other", source: "jwt" } }) });
    const peer = await h.connect();
    peer.open("e", {}, "terminal.events");
    peer.open("t");
    await vi.waitFor(() => expect([peer.refusedWith("e"), peer.refusedWith("t")]).toEqual([["not_found"], ["not_found"]]));
    expect(h.hub.size()).toBe(0);
    expect(h.attachments).toEqual([]);
  });
});
