/// <reference lib="webworker" />
import { layoutFrames, type LayoutInput } from "./layout.js";

/** Off-main-thread graph layout. One job at a time; a new job cancels the previous one. */
let job = 0;

self.onmessage = (message: MessageEvent<{ job: number; input: LayoutInput }>) => {
  job = message.data.job;
  const current = job;
  const frames = layoutFrames(message.data.input);
  const pump = () => {
    if (current !== job) return;
    const next = frames.next();
    if (next.done) return;
    const frame = next.value;
    (self as unknown as Worker).postMessage({ job: current, positions: frame.positions, done: frame.done, tick: frame.tick }, [frame.positions.buffer]);
    if (!frame.done) setTimeout(pump, 0);
  };
  pump();
};
