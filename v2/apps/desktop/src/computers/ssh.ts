import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createReadStream } from "node:fs";
import { access, constants } from "node:fs/promises";

import type { JoinProblem, SshTarget } from "@mos/contracts";

export type SshOptions = { readonly command: string; readonly env: NodeJS.ProcessEnv };

const systemSsh = ["/usr/bin/ssh", "/bin/ssh", "/usr/local/bin/ssh"];
const maxOutput = 64 * 1024;

const executable = async (file: string) => {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EACCES")) return false;
    throw error;
  }
};

export const findSsh = async (env: NodeJS.ProcessEnv, packaged: boolean): Promise<SshOptions | null> => {
  const injected = packaged ? undefined : env.MATRIX_SSH_COMMAND;
  const candidates = injected && injected.startsWith("/") ? [injected] : systemSsh;
  for (const command of candidates) if (await executable(command)) return { command, env };
  return null;
};

export const sshArgs = (host: SshTarget, remote: string, timeoutSeconds = 10) => [
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  `ConnectTimeout=${timeoutSeconds}`,
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=3",
  "--",
  host,
  remote,
];

export const spawnSsh = (ssh: SshOptions, host: SshTarget, remote: string): ChildProcessWithoutNullStreams =>
  spawn(ssh.command, sshArgs(host, remote), { env: ssh.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

export class SshError extends Error {
  constructor(
    readonly problem: JoinProblem,
    readonly detail: string,
  ) {
    super(detail);
  }
}

const lastLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.replace(/\p{Cc}/gu, "").trim())
    .filter(Boolean)
    .at(-1)
    ?.slice(0, 240) ?? "";

export const classify = (stderr: string, code: number | null): SshError => {
  const line = lastLine(stderr);
  if (/Permission denied|Too many authentication failures/i.test(stderr))
    return new SshError("denied", "The host did not accept your SSH key. Add the key to ssh-agent, then retry.");
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr))
    return new SshError(
      "host-key",
      "This host's key is not trusted yet. Connect once with ssh in a terminal, then retry.",
    );
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(stderr))
    return new SshError("unknown-host", "Matrix could not find this host. Check the name in ~/.ssh/config.");
  if (/timed out/i.test(stderr))
    return new SshError("timeout", "The host did not answer in time. Check that it is on.");
  if (/Connection refused|No route to host|Network is unreachable|Connection closed/i.test(stderr))
    return new SshError("unreachable", line || "The host refused the SSH connection.");
  return new SshError("failed", line || `ssh exited with code ${code ?? "unknown"}`);
};

export const runSsh = (
  ssh: SshOptions,
  host: SshTarget,
  remote: string,
  options: { readonly input?: string; readonly upload?: string; readonly timeoutMs: number },
) =>
  new Promise<string>((resolve, reject) => {
    const child = spawnSsh(ssh, host, remote);
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new SshError("timeout", "The host did not answer in time. Check that it is on."));
    }, options.timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length < maxOutput) stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < maxOutput) stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new SshError("failed", error.message));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(classify(stderr, code));
    });
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") console.error("computers: ssh input failed", error.message);
    });
    if (options.upload)
      createReadStream(options.upload)
        .on("error", (error) => {
          child.kill("SIGTERM");
          reject(new SshError("failed", error.message));
        })
        .pipe(child.stdin);
    else child.stdin.end(options.input ?? "");
  });
