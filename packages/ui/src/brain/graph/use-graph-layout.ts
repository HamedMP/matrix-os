import { useEffect, useRef, useState } from "react";
import { layoutFrames, type LayoutInput } from "./layout.js";

export interface GraphLayoutState {
  positions: Float32Array | null;
  settled: boolean;
}

function createLayoutWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    return new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
  } catch (error: unknown) {
    console.warn("[brain] graph layout worker unavailable; laying out in slices:", error instanceof Error ? error.name : typeof error);
    return null;
  }
}

/**
 * Lays the graph out in a worker (no main-thread long task), streaming intermediate frames so the
 * graph is drawn while it settles. Without workers it runs the same slices between frames.
 */
export function useGraphLayout(input: LayoutInput | null): GraphLayoutState {
  const [state, setState] = useState<GraphLayoutState>({ positions: null, settled: false });
  const workerRef = useRef<Worker | null>(null);
  const jobRef = useRef(0);

  useEffect(() => () => { workerRef.current?.terminate(); workerRef.current = null; }, []);

  useEffect(() => {
    if (!input) return;
    const job = ++jobRef.current;
    workerRef.current ??= createLayoutWorker();
    const worker = workerRef.current;
    if (worker) {
      const onMessage = (message: MessageEvent<{ job: number; positions: Float32Array; done: boolean }>) => {
        if (message.data.job !== jobRef.current) return;
        setState({ positions: message.data.positions, settled: message.data.done });
      };
      worker.addEventListener("message", onMessage);
      worker.postMessage({ job, input });
      return () => worker.removeEventListener("message", onMessage);
    }
    const frames = layoutFrames(input);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pump = () => {
      if (job !== jobRef.current) return;
      const next = frames.next();
      if (next.done) return;
      setState({ positions: next.value.positions, settled: next.value.done });
      if (!next.value.done) timer = setTimeout(pump, 0);
    };
    pump();
    return () => { if (timer) clearTimeout(timer); };
  }, [input]);

  return state;
}
