import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

type Exit = { code: number | null };
type Running = { child: ChildProcess; exited: Promise<Exit>; path: string };

export function createMatrixNodeSupervisor(
  env: NodeJS.ProcessEnv,
  { startupMs = 700, shutdownMs = 3000 } = {},
) {
  let running: Running | undefined;
  let starting: Promise<string | null> | undefined;
  let stopping: Promise<void> | undefined;

  async function launch(path: string) {
    const child = spawn(path, ["run"], {
      env: { ...env, MATRIX_NODE_SUPERVISED: String(process.pid), MATRIX_NODE_DESKTOP: "1" },
      stdio: "ignore",
    });
    const exited = new Promise<Exit>(resolve => {
      child.once("error", () => resolve({ code: null }));
      child.once("close", code => resolve({ code }));
    });
    const current = { child, exited, path };
    running = current;
    void exited.then(() => {
      if (running === current) running = undefined;
    });
    return Promise.race([exited, delay(startupMs, null, { ref: false })]);
  }

  return {
    start(path: string, previous?: string): Promise<string | null> {
      if (stopping) return Promise.resolve(null);
      if (starting) return starting;
      if (running) return Promise.resolve(running.path);
      starting = (async () => {
        const exit = await launch(path);
        if (!exit && !stopping) return path;
        if (!previous || previous === path || exit?.code === 3 || stopping) return null;
        return await launch(previous) || stopping ? null : previous;
      })().finally(() => { starting = undefined; });
      return starting;
    },
    stop(): Promise<void> {
      if (stopping) return stopping;
      const current = running;
      if (!current) return Promise.resolve();
      const startup = starting;
      stopping = (async () => {
        current.child.kill("SIGTERM");
        const exited = await Promise.race([current.exited, delay(shutdownMs, null, { ref: false })]);
        if (!exited) {
          current.child.kill("SIGKILL");
          await current.exited;
        }
        await startup;
      })().finally(() => { stopping = undefined; });
      return stopping;
    },
  };
}

export type MatrixNodeSupervisor = ReturnType<typeof createMatrixNodeSupervisor>;
