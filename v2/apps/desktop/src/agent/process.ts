import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type HostCommand = {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
};

type Options = HostCommand & {
  readonly onLine: (line: string) => void;
  readonly onDown: (restarting: boolean) => void;
  readonly onRestarted: () => void;
};

const backoff = [500, 1000, 2000, 5000, 10_000, 30_000];
const stableMs = 60_000;
const maxLine = 20 * 1024 * 1024;

export type AgentProcess = {
  readonly send: (message: object) => boolean;
  readonly stop: () => void;
};

export const superviseAgentProcess = (options: Options): AgentProcess => {
  let child: ChildProcessWithoutNullStreams | null = null;
  let attempts = 0;
  let restartTimer: NodeJS.Timeout | null = null;
  let stopped = false;
  let crashed = false;

  const start = () => {
    const startedAt = Date.now();
    const next = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child = next;
    let buffer = "";
    next.stdout.setEncoding("utf8");
    next.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > maxLine && !buffer.includes("\n")) buffer = "";
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) options.onLine(line);
        newline = buffer.indexOf("\n");
      }
    });
    next.stderr.setEncoding("utf8");
    next.stderr.on("data", (chunk: string) => console.error("agent host:", chunk.trimEnd().slice(0, 2000)));
    next.stdin.on("error", (error) => console.error("agent host: stdin", error.message));
    next.on("error", (error) => console.error("agent host: failed to start", error.message));
    next.on("exit", (code, signal) => {
      if (child === next) child = null;
      if (Date.now() - startedAt > stableMs) attempts = 0;
      const idleExit = code === 0 && signal === null;
      if (stopped || idleExit) {
        options.onDown(false);
        return;
      }
      crashed = true;
      options.onDown(true);
      const delay = backoff[Math.min(attempts, backoff.length - 1)] ?? 30_000;
      attempts++;
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (stopped) return;
        crashed = false;
        start();
        options.onRestarted();
      }, delay);
    });
  };

  return {
    send: (message) => {
      if (stopped || crashed) return false;
      if (!child) start();
      return child?.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n") !== undefined;
    },
    stop: () => {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      child?.kill("SIGTERM");
    },
  };
};
