import { CoreHello, type SshTarget } from "@mos/contracts";

import { LineReader } from "../link/frames.ts";
import { classify, runSsh, spawnSsh, SshError, type SshOptions } from "./ssh.ts";

const posix = (script: string) => {
  if (script.includes("'")) throw new Error("remote script must not contain single quotes");
  return `sh -c '${script}'`;
};

const binDir = '"$HOME/.matrix/bin"';
const binaryName = /^[a-z][a-z-]{0,31}$/;

export const tunnelCommand = posix(
  'MATRIX_CORE_HOME="$HOME/.matrix/home" exec "$HOME/.matrix/bin/matrix-core" connect',
);

const sum = (file: string) =>
  `if [ -f "${file}" ]; then (sha256sum "${file}" 2>/dev/null || shasum -a 256 "${file}") | cut -d" " -f1; else echo none; fi`;

export type Probe = {
  readonly uname: string;
  readonly coreGeneration: number | null;
  readonly coreSum: string | null;
  readonly engineSum: string | null;
};

export const probe = async (ssh: SshOptions, host: SshTarget, engineName: string | null): Promise<Probe> => {
  if (engineName !== null && !binaryName.test(engineName)) throw new Error("invalid engine name");
  const core = "$HOME/.matrix/bin/matrix-core";
  const script = [
    "uname -sm",
    `if [ -x "${core}" ]; then "${core}" version 2>/dev/null | head -c 512; echo; else echo none; fi`,
    sum(core),
    engineName === null ? "echo none" : sum(`$HOME/.matrix/bin/${engineName}`),
  ].join("; ");
  const out = (await runSsh(ssh, host, posix(script), { timeoutMs: 20_000 })).split("\n").map((line) => line.trim());
  const [uname = "", version = "", coreSum = "", engineSum = ""] = out;
  const generation = (() => {
    try {
      const parsed: unknown = JSON.parse(version);
      const value = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "generation") : null;
      return typeof value === "number" ? value : null;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  })();
  const hex = (value: string) => (/^[0-9a-f]{64}$/.test(value) ? value : null);
  return { uname, coreGeneration: generation, coreSum: hex(coreSum), engineSum: hex(engineSum) };
};

export const upload = async (ssh: SshOptions, host: SshTarget, file: string, name: string) => {
  if (!binaryName.test(name)) throw new Error("invalid binary name");
  const script = [
    "set -e",
    'mkdir -p "$HOME/.matrix/bin"',
    'chmod 700 "$HOME/.matrix" "$HOME/.matrix/bin"',
    `t=${binDir}/.${name}.upload.$$`,
    'cat > "$t"',
    'chmod 700 "$t"',
    `mv -f "$t" ${binDir}/${name}`,
  ].join("; ");
  await runSsh(ssh, host, posix(script), { upload: file, timeoutMs: 180_000 });
};

export const handshake = (ssh: SshOptions, host: SshTarget) =>
  new Promise<CoreHello>((resolve, reject) => {
    const child = spawnSsh(ssh, host, tunnelCommand);
    const lines = new LineReader();
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null, hello?: CoreHello) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill("SIGTERM");
      if (hello) resolve(hello);
      else reject(error ?? new SshError("failed", "matrix-core did not answer"));
    };
    const timer = setTimeout(() => finish(new SshError("timeout", "matrix-core did not answer in time.")), 90_000);
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk;
    });
    child.stdout.on("data", (chunk: Buffer) => {
      const got = lines.push(chunk);
      if (!got) return;
      try {
        const reply: unknown = JSON.parse(got.line);
        const result = typeof reply === "object" && reply !== null ? Reflect.get(reply, "result") : null;
        const hello = CoreHello.safeParse(result);
        if (hello.success) finish(null, hello.data);
        else finish(new SshError("unsupported", "The matrix-core on this host speaks a different version."));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        finish(new SshError("failed", "matrix-core sent an unreadable reply."));
      }
    });
    child.on("error", (error) => finish(new SshError("failed", error.message)));
    child.on("close", (code) => finish(classify(stderr, code)));
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") console.error("computers: ssh input failed", error.message);
    });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { framed: true, generation: 1 } })}\n`,
    );
  });
