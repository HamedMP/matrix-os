// The SSH add flow (Figma 3a.2-3a.5) in main, where the person's keys are.
// Probe: DNS + TCP reach, the host key (shown before anything trusts it), then
// a sign-in that runs one read-only facts script. Install: herdr-core's own
// `machine add --install` through This Mac's private core, so the computer's
// terminals show up beside This Mac's. A password lives only for one probe.
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { StudioSshProbe, StudioSshProgress, StudioSshTarget } from "../../shared/host";
import { LOCAL_TERMINAL_VERSION } from "../../shared/local-terminals";
import type { MachineCoreResult } from "../local-terminals/machine-core";
import {
  authFailureSummary, expandHome, keyscanLines, knownHostsName, machineName, parseSshConfigHosts, parseSystemFacts,
  pickFingerprint, REMOTE_FACTS_SCRIPT,
} from "./parse";

const REACH_TIMEOUT_S = 10;
const SSH_TIMEOUT_MS = 25_000;
const MAX_OUTPUT = 64 * 1024;
const MAX_PROBED = 64;

interface RunResult { code: number | null; stdout: string; stderr: string }

/** Runs a program without a shell, bounded in time and output. */
export function runProgram(command: string, args: string[], options: { input?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(command, args, { env: options.env ?? process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(options.signal ? { signal: options.signal } : {}) });
    const finish = (code: number | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ code, stdout, stderr }); } };
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish(null); }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { if (stdout.length < MAX_OUTPUT) stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { if (stderr.length < MAX_OUTPUT) stderr += chunk.toString("utf8"); });
    child.on("error", (error: Error) => { console.warn("[ssh] program failed to run:", command, error.name); finish(null); });
    child.on("close", (code) => finish(code));
    child.stdin.on("error", (error: Error) => console.warn("[ssh] stdin closed early:", error.name));
    child.stdin.end(options.input ?? "");
  });
}

function reachTcp(address: string, port: number, signal?: AbortSignal): Promise<number | null> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = connect({ host: address, port, timeout: REACH_TIMEOUT_S * 1000 });
    const done = (ms: number | null) => { socket.destroy(); resolve(ms); };
    socket.once("data", (data: Buffer) => done(data.toString("latin1").startsWith("SSH-") ? Date.now() - started : null));
    socket.once("timeout", () => done(null));
    socket.once("error", () => done(null));
    signal?.addEventListener("abort", () => done(null), { once: true });
  });
}

export interface SshServiceDeps {
  /** This Mac's herdr-core machine install (local terminal host). */
  installMachine(input: { target: string; name: string; ssh?: { port?: number; identity?: string } }): Promise<MachineCoreResult>;
  home?: string;
  run?: typeof runProgram;
}

export function createSshService(deps: SshServiceDeps) {
  const home = deps.home ?? homedir();
  const run = deps.run ?? runProgram;
  // The fingerprint each target showed in its probe; install trusts only that key.
  const probed = new Map<string, string>();
  const remember = (key: string, fingerprint: string) => {
    probed.delete(key);
    if (probed.size >= MAX_PROBED) probed.delete(probed.keys().next().value!);
    probed.set(key, fingerprint);
  };

  async function scan(host: string, port: number, signal?: AbortSignal): Promise<{ lines: string[]; fingerprint: string | null }> {
    const scanned = await run("ssh-keyscan", ["-T", "5", "-p", String(port), "--", host], { timeoutMs: 10_000, ...(signal ? { signal } : {}) });
    const lines = keyscanLines(scanned.stdout);
    if (lines.length === 0) return { lines, fingerprint: null };
    const printed = await run("ssh-keygen", ["-lf", "-"], { input: `${lines.join("\n")}\n`, timeoutMs: 5_000 });
    return { lines, fingerprint: pickFingerprint(printed.stdout)?.fingerprint ?? null };
  }

  async function isKnown(host: string, port: number): Promise<boolean> {
    const found = await run("ssh-keygen", ["-F", knownHostsName(host, port)], { timeoutMs: 5_000 });
    return found.code === 0;
  }

  async function agentKeys(): Promise<{ count: number; type: string }> {
    const listed = await run("ssh-add", ["-l"], { timeoutMs: 5_000 });
    const lines = listed.code === 0 ? listed.stdout.split(/\r?\n/).filter((line) => line.trim()) : [];
    return { count: lines.length, type: (/\((\w+)\)\s*$/.exec(lines[0] ?? "")?.[1] ?? "unknown").toLowerCase() };
  }

  async function keyFileType(keyPath: string): Promise<string> {
    const printed = await run("ssh-keygen", ["-lf", keyPath], { timeoutMs: 5_000 });
    return pickFingerprint(printed.stdout)?.type ?? "unknown";
  }

  /** A private scratch directory for one probe's known_hosts and askpass helper; removed after. */
  async function scratch<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "studio-ssh-"));
    try {
      await chmod(dir, 0o700);
      return await work(dir);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((error: unknown) => console.warn("[ssh] scratch cleanup failed:", error instanceof Error ? error.name : "unknown"));
    }
  }

  async function probe(target: StudioSshTarget, signal?: AbortSignal): Promise<StudioSshProbe> {
    let address: string | null = null;
    try { address = (await lookup(target.host.replace(/^\[|\]$/g, ""))).address; }
    catch (error: unknown) { console.warn("[ssh] lookup failed:", error instanceof Error ? error.name : "unknown"); }
    const ms = address ? await reachTcp(address, target.port, signal) : null;
    if (ms === null) return { reach: { ok: false, address, timeoutS: REACH_TIMEOUT_S } };

    const [{ lines, fingerprint }, known] = await Promise.all([scan(target.host, target.port, signal), isKnown(target.host, target.port)]);
    const key = `${target.host}:${target.port}`;
    if (fingerprint) remember(key, fingerprint);
    const reach = { ok: true as const, ms, hostKey: fingerprint ?? "unknown", tofu: !known };

    return scratch(async (dir) => {
      const args = ["-o", "ConnectTimeout=10", "-o", "LogLevel=ERROR", "-o", "StrictHostKeyChecking=yes", "-p", String(target.port)];
      // A host seen before is checked against the person's own known_hosts; a new one only
      // against the key the dialog shows (written here, nowhere else, until Install).
      if (!known) {
        const file = join(dir, "known_hosts");
        await writeFile(file, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
        args.push("-o", `UserKnownHostsFile=${file}`, "-o", "GlobalKnownHostsFile=/dev/null");
      }
      const env: NodeJS.ProcessEnv = { ...process.env };
      if (target.signIn === "password") {
        const askpass = join(dir, "askpass");
        await writeFile(askpass, '#!/bin/sh\nprintf \'%s\\n\' "$MATRIX_SSH_SECRET"\n', { mode: 0o700, flag: "wx" });
        Object.assign(env, { SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force", DISPLAY: env.DISPLAY ?? ":0", MATRIX_SSH_SECRET: target.password ?? "" });
        args.push("-o", "BatchMode=no", "-o", "PreferredAuthentications=password,keyboard-interactive", "-o", "NumberOfPasswordPrompts=1", "-o", "PubkeyAuthentication=no");
      } else {
        args.push("-o", "BatchMode=yes");
        if (target.signIn === "key" && target.keyPath) args.push("-i", expandHome(target.keyPath, home), "-o", "IdentitiesOnly=yes");
      }
      args.push("-l", target.user, "--", target.host, "sh", "-s");
      const [result, agent] = await Promise.all([
        run("ssh", args, { input: REMOTE_FACTS_SCRIPT, env, timeoutMs: SSH_TIMEOUT_MS, ...(signal ? { signal } : {}) }),
        target.signIn === "agent" ? agentKeys() : Promise.resolve({ count: 0, type: "unknown" }),
      ]);
      if (result.code !== 0) return { reach, auth: { ok: false, tried: authFailureSummary(result.stderr, target.signIn, agent.count) } };
      const keyType = target.signIn === "agent" ? agent.type : target.signIn === "key" && target.keyPath ? await keyFileType(expandHome(target.keyPath, home)) : "password";
      const method = target.signIn === "agent" ? "ssh-agent" : target.signIn === "key" ? "key file" : "password";
      return { reach, auth: { ok: true, method, keyType }, system: parseSystemFacts(result.stdout) };
    });
  }

  async function trustProbedKey(target: StudioSshTarget): Promise<void> {
    if (await isKnown(target.host, target.port)) return;
    const shown = probed.get(`${target.host}:${target.port}`);
    const { lines, fingerprint } = await scan(target.host, target.port);
    if (!shown || !fingerprint || fingerprint !== shown) throw new SshInstallError("The host key changed since the check. Check again.");
    const sshDir = join(home, ".ssh");
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await appendFile(join(sshDir, "known_hosts"), `${lines.join("\n")}\n`, { mode: 0o600 });
  }

  async function install(target: StudioSshTarget, onProgress: (progress: StudioSshProgress) => void, signal?: AbortSignal): Promise<void> {
    if (target.signIn === "password") throw new SshInstallError("Password sign-in can't stay connected. Use the SSH agent or a key file.");
    const name = machineName(target.name);
    if (!name) throw new SshInstallError("Use letters, numbers, dot or dash for the name.");
    const sshTarget = `${target.user}@${target.host}`;
    const log = [`$ ssh ${sshTarget}${target.port === 22 ? "" : ` -p ${target.port}`}`];
    onProgress({ pct: 10, label: "Checking host key", log: [...log] });
    await trustProbedKey(target);
    if (signal?.aborted) throw new SshInstallError("Cancelled.");
    log.push(`$ hc machine add --install --name ${name} -- ${sshTarget}`);
    onProgress({ pct: 35, label: `Installing Matrix host agent ${LOCAL_TERMINAL_VERSION}`, log: [...log] });
    const ssh = {
      ...(target.port === 22 ? {} : { port: target.port }),
      ...(target.signIn === "key" && target.keyPath ? { identity: target.keyPath } : {}),
    };
    const result = await deps.installMachine({ target: sshTarget, name, ...(Object.keys(ssh).length > 0 ? { ssh } : {}) });
    if (!result.ok) {
      log.push(`install ${result.reason}`);
      onProgress({ pct: 35, label: "Install failed", log: [...log] });
      throw new SshInstallError(INSTALL_FAILURES[result.reason]);
    }
    log.push(`connected as ${name}`);
    onProgress({ pct: 100, label: "Installed", log: [...log] });
  }

  async function configHosts(): Promise<Array<{ name: string; address: string }>> {
    try {
      const text = await readFile(join(home, ".ssh", "config"), "utf8");
      return parseSshConfigHosts(text.slice(0, 256 * 1024));
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  return { probe, install, configHosts };
}

const INSTALL_FAILURES: Record<Extract<MachineCoreResult, { ok: false }>["reason"], string> = {
  failed: "Install failed. Copy diagnostics and check the host.",
  busy: "Another install for this computer is running.",
  unavailable: "This Mac's terminal runtime isn't installed.",
  changed: "That name now belongs to another machine.",
  unsupported: "This connection can't be updated in place.",
};

/** A failure whose message is safe to show as is. */
export class SshInstallError extends Error {
  constructor(message: string) { super(message); this.name = "SshInstallError"; }
}

export type SshService = ReturnType<typeof createSshService>;
