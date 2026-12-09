import { useRef, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import type { BrowserViewClientFrame } from "@matrix-os/contracts/browser-runs";
import { useLiveView, type BrowserViewConnector } from "./use-live-frame.js";

const NAMED_KEYS = new Set(["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The agent's page while the owner has control (spec 2787 browser-use, V3): its live screen takes taps,
 * scrolls and keys and sends them as view frames. The gateway applies them only while the owner has control
 * of this run, so a stale surface can't type into the agent's page.
 */
export function OwnerControlSurface({ runId, openStream, connect }: {
  runId: string;
  openStream: ((input: { runId: string }) => Promise<{ ticket: string }>) | undefined;
  connect: BrowserViewConnector | undefined;
}) {
  const { frameUrl, send } = useLiveView({ runId, live: true, openStream, connect });
  const seq = useRef(0);
  const point = (event: MouseEvent<HTMLImageElement> | WheelEvent<HTMLImageElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return null;
    return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
  };
  const emit = (frame: BrowserViewClientFrame) => send(frame);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (NAMED_KEYS.has(event.key)) {
      event.preventDefault();
      emit({ t: "key", key: event.key as Extract<BrowserViewClientFrame, { t: "key" }>["key"] });
    } else if (event.key.length === 1) {
      event.preventDefault();
      emit({ t: "text", text: event.key });
    }
  };

  return (
    <div role="application" aria-label="Agent browser, you have control" tabIndex={0} className="bu-owner-control" onKeyDown={onKeyDown}>
      {frameUrl ? (
        <img className="bu-frame" src={frameUrl} alt=""
          onClick={(event) => { const at = point(event); if (at) emit({ t: "tap", seq: ++seq.current, ...at }); }}
          onWheel={(event) => {
            const at = point(event);
            if (at) emit({ t: "scroll", seq: ++seq.current, ...at, dx: Math.max(-2000, Math.min(2000, event.deltaX)), dy: Math.max(-2000, Math.min(2000, event.deltaY)) });
          }} />
      ) : <span className="bu-live-tile-empty">Connecting to the agent's browser…</span>}
    </div>
  );
}
