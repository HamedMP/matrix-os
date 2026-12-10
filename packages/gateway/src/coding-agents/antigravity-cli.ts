import { spawn } from "node:child_process";
import { ProviderModelProviderSchema } from "@matrix-os/contracts";
import {
  resolveTerminalNativeExecutable,
  terminalNativeSearchDirectories,
} from "../terminal/native-launch.js";

/**
 * One bounded `agy models` run is the only Antigravity readiness evidence.
 * Settings, Chat, and turn admission share it. Matrix never stats or reads
 * agy's own credential files (`~/.gemini/antigravity-cli/*`).
 */
export const ANTIGRAVITY_PROVIDER_ID = "antigravity";
const TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_MODELS = 64;
const READY_TTL_MS = 60_000;
const NOT_READY_TTL_MS = 15_000;
const MODEL_LINE = /^([a-z0-9][a-z0-9._-]{0,95})\t([^\x00-\x1f\x7f]{1,120})$/;
// CSI/OSC escape sequences that a CLI may emit even with NO_COLOR.
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

export interface AntigravityModel { id: string; displayName: string }
export type AntigravityProbeResult =
  | { state: "ready"; models: AntigravityModel[]; defaultModelId: string; checkedAt: string; staleAfter: string }
  | { state: "signed_out" }
  | { state: "missing" }
  | { state: "unavailable"; reason: "timeout" | "error" | "invalid_output" };
export type AntigravityRunResult =
  | { status: "exited"; code: number | null; stdout: string; stderr: string }
  | { status: "timeout" }
  | { status: "error" };
export type AntigravityRun = (executable: string, input: {
  cwd: string; env: Record<string, string>; timeoutMs: number; maxOutputBytes: number;
}) => Promise<AntigravityRunResult>;
export type AntigravityCliProbe = (options?: { refresh?: boolean; maxAgeMs?: number }) => Promise<AntigravityProbeResult>;

export function parseAntigravityModels(output: string): AntigravityModel[] {
  const models: AntigravityModel[] = [];
  for (const raw of output.replace(ANSI, "").split(/\r?\n/)) {
    if (/^Fetching available models/.test(raw)) continue;
    const match = MODEL_LINE.exec(raw);
    if (!match || match[1]!.includes("..")) continue;
    const id = `${ANTIGRAVITY_PROVIDER_ID}:${match[1]}`;
    const displayName = match[2]!.trim();
    if (models.some((model) => model.id === id) || !ProviderModelProviderSchema.safeParse({
      id: ANTIGRAVITY_PROVIDER_ID, displayName: "Antigravity", models: [{ id, displayName, enabled: true }],
    }).success) continue;
    models.push({ id, displayName });
    if (models.length >= MAX_MODELS) break;
  }
  return models;
}

/** Spawn without a shell or stdin; kill with SIGKILL at the deadline or on overflow. */
const defaultRun: AntigravityRun = (executable, input) => new Promise((resolve) => {
  let settled = false;
  let bytes = 0;
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const child = spawn(executable, ["models"], {
    cwd: input.cwd, env: input.env, shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  const finish = (result: AntigravityRunResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    resolve(result);
  };
  const timer = setTimeout(() => finish({ status: "timeout" }), input.timeoutMs);
  const collect = (target: Buffer[]) => (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > input.maxOutputBytes) { finish({ status: "error" }); return; }
    target.push(chunk);
  };
  child.stdout.on("data", collect(stdout));
  child.stderr.on("data", collect(stderr));
  child.on("error", (error) => {
    console.warn("[antigravity] Model probe failed to start:", error.name);
    finish({ status: "error" });
  });
  child.on("close", (code) => finish({
    status: "exited", code,
    stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"),
  }));
});

function verdict(run: AntigravityRunResult, now: Date): AntigravityProbeResult {
  if (run.status === "timeout") return { state: "unavailable", reason: "timeout" };
  if (run.status === "error") return { state: "unavailable", reason: "error" };
  // agy 1.5.x prints sign-in guidance, sometimes with exit 0.
  if (/Please sign in/i.test(run.stdout) || /Please sign in/i.test(run.stderr)) return { state: "signed_out" };
  // Only a clean exit proves the list is complete and the account works.
  if (run.code !== 0) return { state: "unavailable", reason: "error" };
  const models = parseAntigravityModels(run.stdout);
  if (models.length === 0) return { state: "unavailable", reason: "invalid_output" };
  return {
    state: "ready", models, defaultModelId: models[0]!.id, checkedAt: now.toISOString(),
    staleAfter: new Date(now.getTime() + READY_TTL_MS).toISOString(),
  };
}

export function createAntigravityCliProbe(options: {
  homePath: string;
  resolveExecutable?: () => Promise<string | undefined>;
  run?: AntigravityRun;
  now?: () => Date;
  /** Test seam; production uses the ten-second bound. */
  timeoutMs?: number;
}): AntigravityCliProbe {
  const { home, directories } = terminalNativeSearchDirectories({ homePath: options.homePath });
  const resolveExecutable = options.resolveExecutable
    ?? (() => resolveTerminalNativeExecutable("antigravity", directories));
  const run = options.run ?? defaultRun;
  const now = options.now ?? (() => new Date());
  const timeoutMs = Math.min(Math.max(1, options.timeoutMs ?? TIMEOUT_MS), TIMEOUT_MS);
  const env = {
    HOME: home, MATRIX_HOME: home, PATH: directories.join(":"),
    LANG: "C.UTF-8", NO_COLOR: "1", TERM: "dumb",
  };
  let cached: { at: number; expiresAt: number; value: AntigravityProbeResult } | null = null;
  let pending: Promise<AntigravityProbeResult> | null = null;

  async function probeOnce(): Promise<AntigravityProbeResult> {
    let executable: string | undefined;
    try {
      executable = await resolveExecutable();
    } catch (error) {
      console.warn("[antigravity] Executable check failed:", error instanceof Error ? error.name : "UnknownError");
      return { state: "unavailable", reason: "error" };
    }
    if (!executable) return { state: "missing" };
    return verdict(await run(executable, { cwd: home, env, timeoutMs, maxOutputBytes: MAX_OUTPUT_BYTES }), now());
  }

  return async ({ refresh = false, maxAgeMs } = {}) => {
    const current = now().getTime();
    if (!refresh && cached && cached.expiresAt > current
      && (maxAgeMs === undefined || current - cached.at <= maxAgeMs)) return cached.value;
    if (!pending) {
      const attempt = probeOnce().catch((error: unknown): AntigravityProbeResult => {
        console.warn("[antigravity] Model probe failed:", error instanceof Error ? error.name : "UnknownError");
        return { state: "unavailable", reason: "error" };
      }).then((value) => {
        // A ready verdict's staleAfter is exactly this cache entry's expiry.
        const at = value.state === "ready" ? Date.parse(value.checkedAt) : now().getTime();
        cached = { at, expiresAt: at + (value.state === "ready" ? READY_TTL_MS : NOT_READY_TTL_MS), value };
        return value;
      }).finally(() => { if (pending === attempt) pending = null; });
      pending = attempt;
    }
    return pending;
  };
}
