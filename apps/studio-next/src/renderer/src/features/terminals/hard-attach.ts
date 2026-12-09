import { TerminalTabServerFrameSchema } from "@matrix-os/contracts";
import { joinGatewayPath } from "@/platform/gateway-path";

/**
 * A Studio pane sizes its own terminal (Herdr UX). The App OS `terminal.tab.attach`
 * operation only takes soft resizes, so a pane would show whatever grid another client
 * last set (42 columns in an 1100 px pane). The gateway's `/ws/terminal/tab` gives hard
 * sizing to a sized `cli` writer (spec 107 FR-007), which is what a pane is: it declares
 * its grid on attach and sends `resize` with `mode: "hard"` when its box changes.
 * Without an exclusive lease it stays a normal co-writer, so it never revokes another
 * window. Requested backend follow-up: a first-party `client=studio` kind with the same
 * sizing (requests/studio-next-gaps.md).
 */

export interface GridSize { cols: number; rows: number }
export interface HardTarget { workspaceId: string; tabId: string }

/** What the pane hears, in the App OS frame shape XtermView already renders. */
export type HardEvent =
  | { type: "attached"; canonicalSize: GridSize; ownership?: "writer" | "observer" }
  | { type: "snapshot"; canonicalSize: GridSize; ansi: string }
  | { type: "output"; data: string }
  | { type: "canonical-size"; canonicalSize: GridSize }
  | { type: "lease-revoked" }
  | { type: "exit"; exitCode: number | null }
  | { type: "error"; code: string };

export interface HardConnection {
  input(data: string): void;
  resize(size: GridSize): void;
  close(): void;
}

const PING_MS = 20_000;
const OPEN_TIMEOUT_MS = 15_000;
const MAX_FRAME_CHARS = 6 * 1024 * 1024;
const MAX_BUFFERED_BYTES = 1024 * 1024;

export const clampGrid = (size: GridSize): GridSize => ({
  cols: Math.min(500, Math.max(20, Math.floor(size.cols))),
  rows: Math.min(200, Math.max(5, Math.floor(size.rows))),
});

/** Same-origin path (the primary) or the computer's gatewayPath, joined without breaking `?runtime=`. */
export function hardAttachUrl(base: string, target: HardTarget, size: GridSize, token: string, origin: string, exclusive = false): string {
  const grid = clampGrid(size);
  const params = new URLSearchParams({
    workspaceId: target.workspaceId,
    tabId: target.tabId,
    client: "cli",
    cols: String(grid.cols),
    rows: String(grid.rows),
    // Only "Take over" claims the lease; a normal open never revokes another window.
    ...(exclusive ? { lease: "exclusive" } : {}),
  });
  const path = `/ws/terminal/tab?${params}`;
  const url = new URL(base ? joinGatewayPath(base, path) : path, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("token", token);
  return url.toString();
}

/** One server frame to the pane's event shape, or null for frames the pane ignores. Invalid frames throw. */
export function toHardEvent(raw: unknown): HardEvent | null {
  const frame = TerminalTabServerFrameSchema.parse(raw);
  switch (frame.type) {
    case "attached": return { type: "attached", canonicalSize: frame.canonicalSize, ...(frame.ownership ? { ownership: frame.ownership } : {}) };
    case "snapshot": return { type: "snapshot", canonicalSize: frame.canonicalSize, ansi: frame.ansi };
    case "output": return { type: "output", data: frame.data };
    case "canonical-size": return { type: "canonical-size", canonicalSize: frame.canonicalSize };
    case "lease-revoked": return { type: "lease-revoked" };
    case "exit": return { type: "exit", exitCode: frame.exitCode };
    case "error": return { type: "error", code: frame.code };
    case "safe-error": return { type: "error", code: "unavailable" };
    default: return null;
  }
}

export function openHardAttach(options: {
  url: string;
  target: HardTarget;
  onEvent(event: HardEvent): void;
  onClose(reason: "closed" | "error"): void;
  WebSocket?: typeof WebSocket;
}): Promise<HardConnection> {
  const Socket = options.WebSocket ?? globalThis.WebSocket;
  const terminalRef = { workspaceId: options.target.workspaceId, tabId: options.target.tabId };
  return new Promise((resolve, reject) => {
    let opened = false;
    let closed = false;
    let ping: ReturnType<typeof setInterval> | null = null;
    const socket = new Socket(options.url);
    const timer = setTimeout(() => finish("error"), OPEN_TIMEOUT_MS);

    function finish(reason: "closed" | "error") {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      if (ping) clearInterval(ping);
      if (socket.readyState < Socket.CLOSING) socket.close();
      if (!opened) reject(new Error("terminal attach failed"));
      else options.onClose(reason);
    }

    function send(frame: object) {
      if (closed || socket.readyState !== Socket.OPEN) return;
      const text = JSON.stringify(frame);
      if (socket.bufferedAmount + text.length > MAX_BUFFERED_BYTES) { finish("error"); return; }
      socket.send(text);
    }

    const connection: HardConnection = {
      input(data) { if (data) send({ type: "input", terminalRef, data: data.slice(0, 64 * 1024) }); },
      resize(size) { send({ type: "resize", terminalRef, size: clampGrid(size), mode: "hard" }); },
      close() { send({ type: "detach", terminalRef }); finish("closed"); },
    };

    socket.addEventListener("message", ({ data }: MessageEvent) => {
      if (closed) return;
      let event: HardEvent | null;
      try {
        if (typeof data !== "string" || data.length > MAX_FRAME_CHARS) throw new Error("frame too large");
        event = toHardEvent(JSON.parse(data));
      } catch (error: unknown) {
        console.warn("[studio] terminal frame rejected", error instanceof Error ? error.name : "unknown");
        return;
      }
      if (!event) return;
      if (!opened && event.type === "error") { finish("error"); return; }
      if (event.type === "attached" && !opened) {
        opened = true;
        clearTimeout(timer);
        ping = setInterval(() => send({ type: "ping", terminalRef }), PING_MS);
        resolve(connection);
      }
      try { options.onEvent(event); }
      catch (error: unknown) { console.warn("[studio] terminal event handler failed", error instanceof Error ? error.name : "unknown"); }
    });
    socket.addEventListener("close", () => finish("error"));
    socket.addEventListener("error", () => finish("error"));
  });
}
