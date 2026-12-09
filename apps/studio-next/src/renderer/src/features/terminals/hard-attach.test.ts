import { describe, expect, it, vi } from "vitest";
import { hardAttachUrl, openHardAttach, toHardEvent } from "./hard-attach";

const target = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
const terminalRef = target;

class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  static last: FakeSocket | null = null;
  readyState = FakeSocket.OPEN;
  bufferedAmount = 0;
  sent: string[] = [];
  listeners: Record<string, ((event: { data?: unknown }) => void)[]> = {};
  constructor(readonly url: string) { FakeSocket.last = this; }
  addEventListener(type: string, listener: (event: { data?: unknown }) => void) { (this.listeners[type] ??= []).push(listener); }
  send(text: string) { this.sent.push(text); }
  close() { this.readyState = FakeSocket.CLOSED; }
  emit(frame: object) { for (const listener of this.listeners.message ?? []) listener({ data: JSON.stringify(frame) }); }
}

describe("hard-sized terminal attach", () => {
  it("declares the pane's grid as a sized cli writer, on the primary and on a second computer", () => {
    const primary = new URL(hardAttachUrl("", target, { cols: 132, rows: 40 }, "tok", "http://127.0.0.1:5300/"));
    expect(primary.protocol).toBe("ws:");
    expect(primary.pathname).toBe("/ws/terminal/tab");
    expect(Object.fromEntries(primary.searchParams)).toMatchObject({ client: "cli", cols: "132", rows: "40", token: "tok", ...target });
    expect(primary.searchParams.has("lease")).toBe(false);

    const second = new URL(hardAttachUrl("/vm/studio-qa?runtime=owned-9a7e0001", target, { cols: 9999, rows: 1 }, "tok", "https://app.example/", true));
    expect(second.protocol).toBe("wss:");
    expect(second.pathname).toBe("/vm/studio-qa/ws/terminal/tab");
    expect(second.searchParams.get("runtime")).toBe("owned-9a7e0001");
    expect(second.searchParams.get("cols")).toBe("500");
    expect(second.searchParams.get("rows")).toBe("5");
    expect(second.searchParams.get("lease")).toBe("exclusive");
  });

  it("refuses a gateway path that could route elsewhere", () => {
    expect(() => hardAttachUrl("https://evil.example", target, { cols: 80, rows: 24 }, "tok", "http://localhost/")).toThrow();
  });

  it("maps gateway frames to pane events and rejects malformed ones", () => {
    expect(toHardEvent({ type: "attached", terminalRef, revision: 1, canonicalSize: { cols: 120, rows: 30 }, nextSeq: 0, ownership: "writer" }))
      .toEqual({ type: "attached", canonicalSize: { cols: 120, rows: 30 }, ownership: "writer" });
    expect(toHardEvent({ type: "output", terminalRef, revision: 1, seq: 3, data: "hi" })).toEqual({ type: "output", data: "hi" });
    expect(toHardEvent({ type: "pong", terminalRef, revision: 1 })).toBeNull();
    expect(() => toHardEvent({ type: "output", data: 7 })).toThrow();
  });

  it("resolves on attached, sends input and hard resizes, and detaches on close", async () => {
    const events: string[] = [];
    const onClose = vi.fn();
    const pending = openHardAttach({ url: "ws://x/ws/terminal/tab", target, onEvent: (event) => events.push(event.type), onClose, WebSocket: FakeSocket as unknown as typeof WebSocket });
    const socket = FakeSocket.last!;
    socket.emit({ type: "attached", terminalRef, revision: 1, canonicalSize: { cols: 42, rows: 20 }, nextSeq: 0 });
    const connection = await pending;
    connection.input("ls\r");
    connection.resize({ cols: 140, rows: 48 });
    expect(socket.sent.map((text) => JSON.parse(text))).toEqual([
      { type: "input", terminalRef, data: "ls\r" },
      { type: "resize", terminalRef, size: { cols: 140, rows: 48 }, mode: "hard" },
    ]);
    connection.close();
    expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ type: "detach", terminalRef });
    expect(onClose).toHaveBeenCalledWith("closed");
    expect(events).toEqual(["attached"]);
  });

  it("rejects when the gateway refuses before attaching", async () => {
    const pending = openHardAttach({ url: "ws://x", target, onEvent: () => undefined, onClose: () => undefined, WebSocket: FakeSocket as unknown as typeof WebSocket });
    FakeSocket.last!.emit({ type: "error", code: "invalid_request", message: "Invalid request" });
    await expect(pending).rejects.toThrow();
  });
});
