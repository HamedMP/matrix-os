import { locateCore, type CoreLocation, type LocateOptions } from "./binary.ts";
import { startCore, stopCore } from "./launcher.ts";

type Target = {
  readonly connect: (socket: string) => void;
  readonly disconnect: () => void;
  readonly markUnavailable: () => void;
};

const restartWindowMs = 60_000;
const maxRestarts = 3;

export const superviseCore = (options: LocateOptions, target: Target) => {
  let location: CoreLocation | null = null;
  let restarts: number[] = [];
  let starting: Promise<void> | null = null;
  let stopping = false;

  const boot = (manual: boolean): Promise<void> => {
    if (stopping) return Promise.resolve();
    starting ??= (async () => {
      const now = Date.now();
      restarts = manual ? [] : restarts.filter((at) => now - at < restartWindowMs);
      if (restarts.length >= maxRestarts) return target.markUnavailable();
      restarts.push(now);
      try {
        location ??= await locateCore(options);
        if (!location) throw new Error("matrix-core binary not found");
        const info = await startCore(location);
        if (!stopping) target.connect(info.socket);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        console.error("terminals: matrix-core did not start", error.message);
        target.markUnavailable();
      }
    })().finally(() => {
      starting = null;
    });
    return starting;
  };

  const stop = async () => {
    stopping = true;
    await starting;
    target.disconnect();
    if (location) await stopCore(location);
  };

  return { boot, stop };
};
