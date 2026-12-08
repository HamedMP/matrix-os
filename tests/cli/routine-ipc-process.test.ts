import { afterEach, expect, it } from "vitest";
import { fork, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { resolve } from "node:path";
// Allow cold Node/tsx startup before the parser can read stdin or send its first IPC request.
const STARTUP_TIMEOUT_MS = 15_000;
const IPC_REPLY_TIMEOUT_MS = 5_000;
const IPC_TEST_TIMEOUT_MS = STARTUP_TIMEOUT_MS + IPC_REPLY_TIMEOUT_MS + 5_000;
const children: ChildProcess[] = [];
afterEach(async () => { for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await new Promise<void>(done => child.once("close", () => done())); } });
function launched(onRequest: (child: ChildProcess) => void, argv = ["list", "--json"]) {
  const child = fork(resolve("packages/sync-client/bin/matrix.mjs"), ["routines", ...argv], { execArgv: [], silent: true,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, MATRIX_NO_TELEMETRY: "1" } });
  children.push(child);
  let stdout = "", stderr = "";
  child.stdout!.on("data", chunk => { stdout += chunk; }); child.stderr!.on("data", chunk => { stderr += chunk; });
  let receivedRequest = false;
  const result = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((done, reject) => {
    function timeout() {
      reject(new Error(receivedRequest ? "Routine wrapper did not exit after IPC" : "Routine parser did not request IPC"));
      child.kill("SIGKILL");
    }
    let timer = setTimeout(timeout, STARTUP_TIMEOUT_MS);
    child.once("message", () => {
      receivedRequest = true;
      clearTimeout(timer);
      timer = setTimeout(timeout, IPC_REPLY_TIMEOUT_MS);
      onRequest(child);
    });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (!receivedRequest) reject(new Error(`Routine wrapper exited before requesting IPC (exit ${code}, signal ${signal})`));
      else done({ code, signal, stdout, stderr });
    });
  });
  child.stdin!.end();
  return { child, result };
}
it.each(["malformed", "oversized", "depth", "repeat", "disconnect", "cancel"])("actual published relay/parser closes safely for %s host protocol", async fault => {
  const p = launched(child => {
    if (fault === "disconnect") { child.disconnect(); return; }
    if (fault === "repeat") { for (let n = 0; n < 6; n++) child.send({ v: 1, type: "routine.cancel" }, () => undefined); return; }
    child.send(fault === "oversized" ? { padding: "x".repeat(32769) } : fault === "depth" ? { nested: Array.from({ length: 20 }).reduce(value => ({ nested: value }), {}) }
      : fault === "cancel" ? { v: 1, type: "routine.cancel" } : { v: 1, type: "routine.capability", endpoint: "http://untrusted.invalid/wrong", token: "private-malformed" }, () => undefined);
  });
  const result = await p.result; expect(result.code).not.toBe(0); expect(result.stdout + result.stderr).not.toContain("private-malformed");
  if (result.stdout.trim()) expect(JSON.parse(result.stdout)).toHaveProperty("error.code", "unavailable");
}, IPC_TEST_TIMEOUT_MS);
it("actual relay rejects and never forwards a native handle", async () => {
  const server = createServer(); await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const p = launched(child => child.send({ v: 1, type: "routine.cancel" }, server, () => undefined));
    const result = await p.result; expect(result.code).not.toBe(0); expect(result.stdout).not.toContain('"ok":true');
  } finally { await new Promise<void>(done => server.close(() => done())); }
}, IPC_TEST_TIMEOUT_MS);
it("open proposal stdin is time bounded by actual command", async () => {
  const child = fork(resolve("packages/sync-client/bin/matrix.mjs"), ["routines", "propose", "--input", "-", "--request-id", "de000000-0000-4000-8000-000000000100", "--json"], { execArgv: [], silent: true,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, MATRIX_NO_TELEMETRY: "1" } }); children.push(child);
  let stdout = "";
  child.stdout!.on("data", chunk => { stdout += chunk; });
  // Leave the pipe open. The command must report its five-second read deadline itself.
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Routine propose did not finish its bounded stdin read"));
      child.kill("SIGKILL");
    }, STARTUP_TIMEOUT_MS + 8_000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", (code, signal) => { clearTimeout(timer); done({ code, signal }); });
  });
  expect(exit).toEqual({ code: 2, signal: null });
  expect(JSON.parse(stdout)).toHaveProperty("error.code", "invalid_input");
}, STARTUP_TIMEOUT_MS + 10_000);

it("SIGKILL of the actual published wrapper drains its observed nested parser", async () => {
  const inspect = promisify(execFile);
  let parserPid: number | undefined;
  let reached!: () => void;
  const requested = new Promise<void>(done => { reached = done; });
  const p = launched(() => reached());
  const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "ESRCH") return false; throw error;
  } };
  try {
    await Promise.race([requested, p.result.then(() => { throw new Error("Routine wrapper exited before the parser was observed"); })]);
    const result = await inspect("ps", ["-axo", "pid=,ppid="], { timeout: 1000 });
    const pids = result.stdout.trim().split("\n").map(row => row.trim().split(/\s+/).map(Number))
      .filter(([, parentPid]) => parentPid === p.child.pid).map(([pid]) => pid);
    expect(pids).toHaveLength(1); parserPid = pids[0]; expect(parserPid).toBeGreaterThan(0);
    expect(running(parserPid!)).toBe(true);
    expect(p.child.kill("SIGKILL")).toBe(true);
    expect((await p.result).signal).toBe("SIGKILL");
    const deadline = Date.now() + 3000;
    while (running(parserPid!) && Date.now() < deadline) await new Promise(done => setTimeout(done, 25));
    expect(running(parserPid!)).toBe(false);
  } finally {
    if (parserPid && running(parserPid)) process.kill(parserPid, "SIGKILL");
  }
}, IPC_TEST_TIMEOUT_MS);
