/**
 * In-page helpers for Playwright perf lanes. `PERF_INIT_SCRIPT` is passed to `page.addInitScript` and
 * collects Event Timing, layout-shift and long-task entries; `readPerf` reads them back.
 */
export const PERF_INIT_SCRIPT = `
(() => {
  const store = { events: [], shifts: 0, longTasks: [], marks: {} };
  window.__matrixPerf = store;
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) store.events.push({ name: e.name, duration: e.duration }); })
      .observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch (error) { store.unsupported = String(error && error.name); }
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) store.shifts += e.value; })
      .observe({ type: "layout-shift", buffered: true });
  } catch (error) { store.unsupported = String(error && error.name); }
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) store.longTasks.push(e.duration); })
      .observe({ type: "longtask", buffered: true });
  } catch (error) { store.unsupported = String(error && error.name); }
  /** Marks input → painted (double rAF after the app sets the done mark). */
  window.__matrixPerfMeasure = (label, run) => new Promise((resolve) => {
    const start = performance.now();
    run();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const ms = performance.now() - start;
      (store.marks[label] = store.marks[label] || []).push(ms);
      resolve(ms);
    }));
  });
})();
`;

export interface PagePerf {
  events: Array<{ name: string; duration: number }>;
  shifts: number;
  longTasks: number[];
  marks: Record<string, number[]>;
  unsupported?: string;
}

export const READ_PERF_SCRIPT = "window.__matrixPerf";
