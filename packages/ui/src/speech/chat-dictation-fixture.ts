import { createListenerSet } from "../matrix-agent/listeners.js";

type Failure = "denied" | "unavailable" | "error";
export type ChatDictationAction = "open-settings" | "retry";
export type ChatDictationView =
  | { state: "idle" }
  | { state: "opening" }
  | { state: "listening"; elapsedMs: number; level: number; confirmed: string; partial: string; releaseHint?: string }
  | { state: "finishing"; confirmed: string; partial: string; ready?: true }
  | { state: Failure | "no_speech"; action?: ChatDictationAction };

const IDLE = { state: "idle" } as const;
const START = "Add a retry helper";
const CONFIRMED = START + " to the reconnect test";
const PARTIAL = "and run it twenty times";
const transcript = [
  { confirmed: "", partial: START }, { confirmed: "", partial: START },
  { confirmed: START, partial: "to the reconnect test" }, { confirmed: START, partial: "to the reconnect test" },
  { confirmed: CONFIRMED, partial: "" }, { confirmed: CONFIRMED, partial: PARTIAL },
] as const;

/** In-memory fixture for 18.2. The caller owns the draft and receives text only on release. */
export function createChatDictationFixture(script: "happy" | Failure = "happy") {
  const listeners = createListenerSet();
  let current: ChatDictationView = IDLE;
  let timer: ReturnType<typeof setInterval> | undefined;
  const update = (next: ChatDictationView) => { current = next; listeners.notify(); };
  const cancel = () => {
    clearInterval(timer);
    timer = undefined;
    if (current !== IDLE) update(IDLE);
  };
  return {
    view: () => current,
    subscribe: listeners.add,
    start() {
      if (current.state === "listening") return;
      if (script !== "happy") {
        update({ state: script, action: script === "denied" ? "open-settings" : "retry" });
        return;
      }
      const start = Date.now();
      const tick = () => {
        const elapsedMs = Date.now() - start;
        const seconds = Math.floor(elapsedMs / 1000);
        const words = transcript[Math.min(seconds, transcript.length - 1)] ?? transcript[0];
        update({ state: "listening", elapsedMs, level: [0.7, 0.9, 0.55][seconds % 3] ?? 0.7, ...words });
      };
      tick();
      timer = setInterval(tick, 1000);
    },
    release() {
      if (current.state !== "listening") return null;
      const text = [current.confirmed, current.partial].filter(Boolean).join(" ");
      cancel();
      return text;
    },
    cancel,
    dispose: cancel,
  };
}
