// Talks to the bundled Live Control helper (desktop/native/live-control-helper)
// over its stdin and stdout, one JSON object per line. The helper is started on
// first use and stopped when Live Control is disposed.
import { spawn as spawnProcess, type ChildProcessWithoutNullStreams } from "node:child_process";

const MAX_LINE_BYTES = 512 * 1024;
const MAX_PENDING = 8;
const DEFAULT_TIMEOUT_MS = 4000;

export class LiveControlHelperError extends Error {
  constructor(readonly code: "unavailable" | "timeout" | "busy") { super(`Live Control helper ${code}`); this.name = "LiveControlHelperError"; }
}

export interface LiveControlHelper {
  request(payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  dispose(): void;
}

export function createLiveControlHelper(options: { path: string; spawn?: (path: string) => ChildProcessWithoutNullStreams }): LiveControlHelper {
  let child: ChildProcessWithoutNullStreams | null = null;
  let buffer = "";
  let nextId = 1;
  let disposed = false;
  /** At most MAX_PENDING; every entry leaves on its reply, its timeout or the helper's exit. */
  const pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();

  function failAll(code: "unavailable") {
    for (const [id, entry] of pending) { clearTimeout(entry.timer); pending.delete(id); entry.reject(new LiveControlHelperError(code)); }
  }
  function stop() {
    const running = child;
    child = null;
    buffer = "";
    if (running && !running.killed) running.kill();
    failAll("unavailable");
  }
  function onLine(line: string) {
    let reply: unknown;
    try { reply = JSON.parse(line); } catch (error: unknown) {
      console.warn("[live-control] helper sent an unreadable line", error instanceof Error ? error.name : "UnknownError");
      return;
    }
    if (!reply || typeof reply !== "object" || Array.isArray(reply)) return;
    const id = (reply as { id?: unknown }).id;
    const entry = typeof id === "number" ? pending.get(id) : undefined;
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(id as number);
    entry.resolve(reply as Record<string, unknown>);
  }
  function start(): ChildProcessWithoutNullStreams {
    const started = (options.spawn ?? ((path) => spawnProcess(path, [], { stdio: ["pipe", "pipe", "pipe"] })))(options.path);
    started.stdout.setEncoding("utf8");
    started.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      // A helper that floods without a newline is broken; stop it instead of buffering.
      if (buffer.length > MAX_LINE_BYTES) { console.warn("[live-control] helper output too large"); stop(); return; }
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) onLine(line);
      }
    });
    // A helper that died mid-write must not take the app down with an unhandled stream error.
    started.stdin.on("error", (error) => { console.warn("[live-control] helper input closed", error.name); });
    started.stderr.on("data", () => { /* The helper's stderr may name apps or windows; it is never logged. */ });
    started.on("error", (error) => { console.warn("[live-control] helper failed", error.name); if (child === started) stop(); });
    started.on("exit", () => { if (child === started) stop(); });
    return started;
  }

  return {
    request(payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
      if (disposed) return Promise.reject(new LiveControlHelperError("unavailable"));
      if (pending.size >= MAX_PENDING) return Promise.reject(new LiveControlHelperError("busy"));
      try { child ??= start(); } catch (error: unknown) {
        console.warn("[live-control] helper could not start", error instanceof Error ? error.name : "UnknownError");
        return Promise.reject(new LiveControlHelperError("unavailable"));
      }
      const id = nextId++;
      const running = child;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new LiveControlHelperError("timeout")); }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        running.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, (error) => {
          if (!error || !pending.has(id)) return;
          clearTimeout(timer);
          pending.delete(id);
          reject(new LiveControlHelperError("unavailable"));
        });
      });
    },
    dispose() { disposed = true; stop(); },
  };
}
