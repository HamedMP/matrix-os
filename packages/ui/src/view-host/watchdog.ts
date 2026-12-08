/** Spec 2773 B5: a sandboxed view beats every 5 s; two missed beats or a crash unload it. */
export const VIEW_HEARTBEAT_MS = 5_000;
export const VIEW_MISSED_BEATS = 2;

export type ViewStopReason = "unresponsive" | "crashed";

export interface ViewWatchdog {
  /** The view's heartbeat arrived. */
  beat(): void;
  /** The view's frame reported an error or went away. */
  crash(): void;
  /** The host closed the view itself; nothing is reported. */
  dispose(): void;
}

/**
 * Watches one sandboxed view. `onStop` runs once: the host unloads the view,
 * opens the default view, reports the crash and shows a notice (see
 * `stopSandboxedView`). Timers are injectable for tests.
 */
export function createViewWatchdog(options: {
  onStop(reason: ViewStopReason): void;
  intervalMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): ViewWatchdog {
  const interval = options.intervalMs ?? VIEW_HEARTBEAT_MS;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let missed = 0;
  let stopped = false;
  let timer: unknown = null;

  const stop = (reason: ViewStopReason) => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) clearTimer(timer);
    options.onStop(reason);
  };
  const arm = () => {
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      missed += 1;
      if (missed >= VIEW_MISSED_BEATS) stop("unresponsive");
      else arm();
    }, interval);
  };
  arm();

  return {
    beat() { if (stopped) return; missed = 0; arm(); },
    crash() { stop("crashed"); },
    dispose() { stopped = true; if (timer !== null) clearTimer(timer); },
  };
}

/** What a host does when a sandboxed view stops: back to the default view, report it, tell the owner. */
export async function stopSandboxedView(input: {
  viewId: string;
  title: string;
  launchDefault(): void;
  report(viewId: string): Promise<{ crashed: boolean }>;
  notify(message: string): void;
}): Promise<void> {
  input.launchDefault();
  try {
    const { crashed } = await input.report(input.viewId);
    input.notify(crashed
      ? `${input.title} stopped 3 times in 10 minutes, so Matrix turned it off. Turn it on again in Settings → Views & plugins.`
      : `${input.title} stopped responding, so Matrix opened your default view.`);
  } catch (error: unknown) {
    console.warn("[view-host] crash report failed", error instanceof Error ? error.name : "UnknownError");
    input.notify(`${input.title} stopped responding, so Matrix opened your default view.`);
  }
}
