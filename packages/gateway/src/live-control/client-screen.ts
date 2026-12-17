import { randomUUID } from "node:crypto";
import { LIVE_CONTROL_LIMITS, type LiveControlClientFrame, type LiveControlServerFrame } from "@matrix-os/contracts/live-control";
import { LiveScreenError, type LiveScreen, type ScreenReading } from "./screen.js";

type Pending = { finish(frame: LiveControlClientFrame | null): void };
const FAILURE_CODES = { screen_changed: "screen_changed", unsupported: "unsupported", unavailable: "unavailable", needs_permission: "unavailable", refused: "unsupported" } as const;

/**
 * A screen the owner's own client runs: their Mac, read and driven by Electron
 * Desktop, or the Matrix desktop a client shows. The brain asks over the session socket and waits a bounded time for
 * the answer. The client is the owner's, but its answers are still data: the
 * same grammar, element re-finding and safety rules apply as on any screen.
 */
export function createClientScreen(options: { send(frame: LiveControlServerFrame): void; timeoutMs?: number }): LiveScreen & { receive(frame: LiveControlClientFrame): void } {
  const timeoutMs = options.timeoutMs ?? LIVE_CONTROL_LIMITS.clientScreenTimeoutMs;
  /** One read or command at a time per session, so this never holds more than a couple of entries. */
  const pending = new Map<string, Pending>();
  let closed = false;

  function ask(build: (requestId: string) => LiveControlServerFrame, signal: AbortSignal): Promise<LiveControlClientFrame> {
    if (closed || pending.size >= 4) return Promise.reject(new LiveScreenError("unavailable"));
    const requestId = `sr_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    return new Promise<LiveControlClientFrame>((resolve, reject) => {
      const onAbort = () => finish(null);
      const timer = setTimeout(() => finish(null), timeoutMs);
      const finish = (frame: LiveControlClientFrame | null) => {
        if (!pending.delete(requestId)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (frame) resolve(frame); else reject(new LiveScreenError("unavailable"));
      };
      pending.set(requestId, { finish });
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      options.send(build(requestId));
    });
  }

  return {
    async observe(signal): Promise<ScreenReading> {
      const answer = await ask((requestId) => ({ type: "screen.observe", requestId }), signal);
      if (answer.type === "screen.failed") throw new LiveScreenError(FAILURE_CODES[answer.code]);
      if (answer.type !== "screen.reading") throw new LiveScreenError("unavailable");
      return { id: answer.reading.id, ...(answer.reading.title ? { title: answer.reading.title } : {}), ...(answer.reading.text ? { text: answer.reading.text } : {}), ...(answer.reading.near ? { near: answer.reading.near } : {}), elements: answer.reading.elements };
    },
    async execute(command, target, signal) {
      const answer = await ask((requestId) => ({ type: "screen.execute", requestId, readingId: target.readingId, command, ...(target.element ? { element: target.element } : {}) }), signal);
      if (answer.type === "screen.failed") throw new LiveScreenError(FAILURE_CODES[answer.code]);
      if (answer.type !== "screen.result") throw new LiveScreenError("unavailable");
    },
    phase: () => "ready",
    receive(frame) {
      if (frame.type !== "screen.reading" && frame.type !== "screen.result" && frame.type !== "screen.failed") return;
      // An answer nobody is waiting for (late, repeated or invented) is dropped.
      pending.get(frame.requestId)?.finish(frame);
    },
    async close() {
      closed = true;
      for (const entry of [...pending.values()]) entry.finish(null);
    },
  };
}
