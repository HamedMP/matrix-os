import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { ChatHostHello, type ComputerId } from "@mos/contracts";

export type HostCommand = {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
};

type Options = {
  readonly computerId: ComputerId;
  readonly launch: () => Promise<HostCommand>;
  readonly onLine: (line: string) => void;
  readonly onDown: (message: string) => void;
  readonly onRestarted: () => void;
};

const backoff = [500, 1000, 2000, 5000, 10_000, 30_000];
const maxLine = 32 * 1024 * 1024;
const nodeRequired = "Install Node.js 24 or later to run chats.";
const unavailable = "Could not connect to the chat engine. Try again.";

export type AgentProcess = {
  readonly send: (message: object) => boolean;
  readonly stop: () => void;
};

export const superviseAgentProcess = (options: Options): AgentProcess => {
  let child: ChildProcessWithoutNullStreams | null = null;
  let attempts = 0;
  let restartTimer: NodeJS.Timeout | null = null;
  let stopped = false;
  let connecting = false;
  let ready = false;
  let reconnect = false;
  const queue: string[] = [];
  let queued = 0;
  let queueTimeout: NodeJS.Timeout | undefined;
  const clearQueue = () => {
    clearTimeout(queueTimeout);
    queueTimeout = undefined;
    queued = 0;
    queue.length = 0;
  };

  const lost = (message: string) => {
    child = null;
    ready = false;
    connecting = false;
    clearQueue();
    if (stopped) return;
    reconnect = true;
    options.onDown(message);
    const delay = backoff[Math.min(attempts++, backoff.length - 1)] ?? 30_000;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void start();
    }, delay);
  };

  const start = async () => {
    if (stopped || connecting || child) return;
    connecting = true;
    let command: HostCommand;
    try {
      command = await options.launch();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      console.error("chat: launch failed", error.message);
      return lost(unavailable);
    }
    if (stopped) return;
    const next = spawn(command.command, [...command.args], {
      cwd: command.cwd,
      env: command.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child = next;
    const timer = setTimeout(() => next.kill(), 75000);
    let buffer = "";
    let problem = unavailable;
    next.stdout.setEncoding("utf8");
    next.stdout.on("data", (chunk: string) => {
      if (stopped) return;
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        if (newline > maxLine) return next.kill();
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!ready) {
          try {
            const hello = ChatHostHello.safeParse(JSON.parse(line));
            if (!hello.success || hello.data.computerId !== options.computerId) return next.kill();
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            return next.kill();
          }
          clearTimeout(timer);
          ready = true;
          connecting = false;
          attempts = 0;
          for (const pending of queue) next.stdin.write(pending);
          clearQueue();
          if (reconnect) options.onRestarted();
          reconnect = false;
        } else if (line.trim()) options.onLine(line);
        newline = buffer.indexOf("\n");
      }
      if (buffer.length > (ready ? maxLine : 1024)) next.kill();
    });
    next.stderr.setEncoding("utf8");
    next.stderr.on("data", (chunk: string) => console.error("agent host:", chunk.trimEnd().slice(0, 1000)));
    next.stdin.on("error", () => next.kill());
    next.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && options.computerId === "cmp_this") problem = nodeRequired;
      console.error("agent host: failed to start", error.message);
    });
    next.on("close", (code) => {
      clearTimeout(timer);
      lost(code === 78 ? nodeRequired : problem);
    });
  };

  return {
    send: (message) => {
      if (stopped) return false;
      const line = JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n";
      if (ready && child) {
        if (child.stdin.destroyed || child.stdin.writableLength + line.length > maxLine) return false;
        child.stdin.write(line);
        return true;
      }
      if (queue.length >= 128 || queued + line.length > maxLine) return false;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      // Expire queued writes before the renderer times out and offers Retry.
      queueTimeout ??= setTimeout(() => {
        clearQueue();
        reconnect = true;
        options.onDown(unavailable);
      }, 25000);
      queued += line.length;
      queue.push(line);
      void start();
      return true;
    },
    stop: () => {
      stopped = true;
      clearQueue();
      if (restartTimer) clearTimeout(restartTimer);
      child?.kill("SIGTERM");
    },
  };
};
