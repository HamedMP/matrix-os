import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const webDir = path.join(root, "apps", "web");
const desktopDir = path.join(root, "apps", "desktop");
const isWindows = process.platform === "win32";
const vp = path.join(root, "node_modules", ".bin", isWindows ? "vp.cmd" : "vp");
const devUrl = process.env.MOS_DEV_URL ?? "http://127.0.0.1:5310";
const { hostname, port } = new URL(devUrl);

const children = new Set<ChildProcess>();
let shuttingDown = false;

const start = (label: string, command: string, args: string[], cwd: string, env = process.env) => {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: "inherit",
    detached: !isWindows,
    shell: isWindows,
  });
  children.add(child);
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (!shuttingDown) {
      console.log(`[dev-desktop] ${label} exited (${signal ?? code}), stopping`);
      shutdown(code ?? 1);
    }
  });
  return child;
};

const stop = (child: ChildProcess): void => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
};

const shutdown = (code: number): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) stop(child);
  process.exitCode = code;
  setTimeout(() => process.exit(code), 3000).unref();
};

process.on("SIGINT", () => shutdown(130));
process.on("SIGTERM", () => shutdown(143));

const waitForServer = async (url: string, timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) throw new Error("stopped while waiting for the web dev server");
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.status < 500) return;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`web dev server did not answer at ${url} within ${timeoutMs / 1000}s`);
};

const run = (label: string, args: string[], cwd: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(vp, args, { cwd, stdio: "inherit", detached: !isWindows, shell: isWindows });
    children.add(child);
    child.on("error", reject);
    child.on("exit", (code) => {
      children.delete(child);
      if (code === 0) resolve();
      else reject(new Error(`${label} failed (${code})`));
    });
  });

const buildCore = (): Promise<void> =>
  new Promise((resolve) => {
    const child = spawn("cargo", ["build", "-p", "matrix-core"], { cwd: root, stdio: "inherit", shell: isWindows });
    children.add(child);
    const done = (ok: boolean) => {
      children.delete(child);
      if (!ok) console.warn("[dev-desktop] matrix-core did not build; terminals will show as unavailable");
      resolve();
    };
    child.on("error", () => done(false));
    child.on("exit", (code) => done(code === 0));
  });

const main = async (): Promise<void> => {
  start("web", vp, ["dev", "--host", hostname, "--port", port || "5310", "--strictPort"], webDir);
  await Promise.all([run("desktop build", ["pack"], desktopDir), waitForServer(devUrl, 60_000), buildCore()]);
  if (shuttingDown) return;
  const electron = createRequire(path.join(desktopDir, "package.json"))("electron") as string;
  const env: NodeJS.ProcessEnv = { ...process.env, MOS_DEV_URL: devUrl };
  delete env.ELECTRON_RUN_AS_NODE;
  start("electron", electron, [".", ...process.argv.slice(2)], desktopDir, env);
};

main().catch((error: unknown) => {
  console.error(`[dev-desktop] ${error instanceof Error ? error.message : String(error)}`);
  shutdown(1);
});
