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
  const screen = useRef<HTMLImageElement>(null);
  /** The pointer's place on the agent's page (0..1), or null when it isn't over the screen. */
  const point = (event: MouseEvent<HTMLDivElement> | WheelEvent<HTMLDivElement>) => {
    const box = screen.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return null;
    const x = (event.clientX - box.left) / box.width, y = (event.clientY - box.top) / box.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x: clamp(x), y: clamp(y) };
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
    // The focusable application region takes the keys, taps and wheel; the screen image is only measured.
    <div role="application" aria-label="Agent browser, you have control" tabIndex={0} className="bu-owner-control" onKeyDown={onKeyDown}
      onClick={(event) => { const at = point(event); if (at) emit({ t: "tap", seq: ++seq.current, ...at }); }}
      onWheel={(event) => {
        const at = point(event);
        if (at) emit({ t: "scroll", seq: ++seq.current, ...at, dx: Math.max(-2000, Math.min(2000, event.deltaX)), dy: Math.max(-2000, Math.min(2000, event.deltaY)) });
      }}>
      {frameUrl ? <img ref={screen} className="bu-frame" src={frameUrl} alt="" />
        : <span className="bu-live-tile-empty">Connecting to the agent's browser…</span>}
    </div>
  );
}
