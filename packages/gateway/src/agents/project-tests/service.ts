import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ProjectCi, ProjectTestFailure, ProjectTestRun, ProjectTestsState, RerunFailedCiResponse, RunProjectTestsRequest } from "@matrix-os/contracts/agents-orchestration";
import { resolveWithinHome } from "../../path-security.js";
import { AgentsError } from "../errors.js";
import { fenceAgentsError } from "../terminal-errors.js";
import { runTests } from "../race/test-runner.js";
import { failedRunIds, readPrView, rerunFailure, type GhResult } from "./ci.js";
import { detectTestCommand, failedOnlyCommand } from "./command.js";
import { MAX_REMEMBERED_FAILURES, parseTestRun, type TestFramework } from "./report.js";

/** At most this many projects are remembered; the oldest finished one goes first. */
const MAX_PROJECTS = 32;
/** Test runs across all projects at once (each may be heavy). */
const MAX_CONCURRENT_RUNS = 2;
const CI_TTL_MS = 30_000;
const GH_TIMEOUT_MS = 10_000;
const GH_MAX_BUFFER = 1024 * 1024;

export type ProjectTestsRunner = (input: { argv: readonly string[]; cwd: string; home: string; signal: AbortSignal }) => Promise<{ exitCode: number | null; output: string; timedOut: boolean }>;
export type GhRunner = (argv: string[], cwd: string) => Promise<GhResult>;

export interface ProjectTestsService {
  state(projectPath: string): Promise<ProjectTestsState>;
  run(input: { projectPath: string; failedOnly: boolean } | RunProjectTestsRequest): Promise<ProjectTestRun>;
  ci(projectPath: string): Promise<ProjectCi>;
  /** 3h.3 "Rerun failed": `gh run rerun <id> --failed` for each failed Actions run of the PR's checks. */
  rerunFailedCi(projectPath: string): Promise<RerunFailedCiResponse>;
  close(): Promise<void>;
}

interface Entry {
  latest: ProjectTestRun;
  /** Every failure still open (the run shows at most 50) for "Re-run failed". */
  allFailures: ProjectTestFailure[];
  framework: TestFramework | null;
  abort: AbortController | null;
  settled: Promise<void>;
}

/** gh with the owner's own login (HOME / GH_CONFIG_DIR) and nothing else from the gateway's environment. */
const defaultGh: GhRunner = (argv, cwd) => new Promise((resolve, reject) => {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  for (const key of ["HOME", "GH_CONFIG_DIR", "XDG_CONFIG_HOME"]) if (process.env[key]) env[key] = process.env[key]!;
  execFile("gh", argv, { cwd, env, timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER }, (error, stdout, stderr) => {
    if (!error) return resolve({ exitCode: 0, stdout, stderr });
    const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
    if (typeof code === "number") return resolve({ exitCode: code, stdout, stderr });
    reject(error);
  });
});

export function createProjectTestsService(options: {
  homePath: string;
  runner?: ProjectTestsRunner;
  gh?: GhRunner;
  now?: () => Date;
  onChange?: (projectDir: string) => void;
  /** Shutdown waits this long for runs to stop after their abort (runTests kills the process group at once). */
  closeTimeoutMs?: number;
  /**
   * The execution fence of the project that owns the folder (collaboration): a run starts inside
   * it and is refused when the project is fenced or shared. It covers the start, not the whole run.
   */
  admit?: <T>(projectDir: string, operation: () => Promise<T>) => Promise<T>;
}): ProjectTestsService {
  const admit = options.admit ?? (<T>(_projectDir: string, operation: () => Promise<T>) => operation());
  const now = options.now ?? (() => new Date());
  const runner: ProjectTestsRunner = options.runner ?? ((input) => runTests({ argv: input.argv, cwd: input.cwd, home: input.home, signal: input.signal }));
  const gh = options.gh ?? defaultGh;
  const entries = new Map<string, Entry>();
  const ciCache = new Map<string, { at: number; value: Promise<ProjectCi> }>();
  /** Runs whose command is still being detected, by project; bounded by MAX_CONCURRENT_RUNS. */
  const starting = new Map<string, Promise<ProjectTestRun>>();
  /** One CI rerun per project at a time: a second click joins the first. Bounded by MAX_PROJECTS. */
  const reruns = new Map<string, Promise<RerunFailedCiResponse>>();
  let closed = false;

  function readCi(dir: string): Promise<ProjectCi> {
    return gh(["pr", "view", "--json", "number,url,statusCheckRollup"], dir).then(readPrView, (error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { state: "unavailable", reason: "gh_missing" } as const;
      console.warn("[agents] gh pr view failed:", typeof code === "string" ? code : error instanceof Error ? error.name : "unknown_error");
      return { state: "unavailable", reason: "error" } as const;
    });
  }

  /** Fresh checks (not the 30 s cache), then each failed Actions run once, in order; stops at the first refusal. */
  async function rerunFailed(dir: string): Promise<RerunFailedCiResponse> {
    const ci = await readCi(dir);
    if (ci.state !== "ok") return ci;
    const ids = failedRunIds(ci.checks);
    if (ids.length === 0) return { state: "unavailable", reason: "no_failed" };
    for (const id of ids) {
      let result: GhResult;
      try {
        result = await gh(["run", "rerun", id, "--failed"], dir);
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return { state: "unavailable", reason: "gh_missing" };
        console.warn("[agents] gh run rerun failed:", typeof code === "string" ? code : error instanceof Error ? error.name : "unknown_error");
        return { state: "unavailable", reason: "error" };
      }
      if (result.exitCode !== 0) {
        console.warn("[agents] gh run rerun exited:", result.exitCode);
        return { state: "unavailable", reason: rerunFailure(result) };
      }
    }
    return { state: "ok", runs: ids.length };
  }

  function dirOf(projectPath: string): string {
    const dir = resolveWithinHome(options.homePath, projectPath);
    if (!dir) throw new AgentsError("invalid_request");
    return dir;
  }

  function remember(dir: string, entry: Entry): void {
    entries.delete(dir);
    entries.set(dir, entry);
    while (entries.size > MAX_PROJECTS) {
      const oldest = [...entries].find(([, value]) => value.latest.state !== "running");
      if (!oldest) break;
      entries.delete(oldest[0]);
    }
  }

  function running(): number {
    return [...entries.values()].filter((entry) => entry.latest.state === "running").length;
  }

  async function start(dir: string, failedOnly: boolean, previous: Entry | undefined): Promise<ProjectTestRun> {
    const command = await detectTestCommand(dir);
    // Shutdown may have passed while the command was being detected: start nothing after it.
    if (closed) throw new AgentsError("unavailable");
    if (!command) throw new AgentsError("conflict");
    const argv = failedOnly ? failedOnlyCommand(command, previous?.framework ?? null, previous?.allFailures ?? []) : command;
    if (!argv) throw new AgentsError("conflict");

    const abort = new AbortController();
    const run: ProjectTestRun = {
      id: randomUUID(), state: "running", failedOnly, command: argv, framework: previous?.framework ?? null,
      startedAt: now().toISOString(), finishedAt: null, exitCode: null, passed: null, failed: null,
      failures: [], moreFailures: 0, passedFiles: [],
    };
    const entry: Entry = { latest: run, allFailures: previous?.allFailures ?? [], framework: previous?.framework ?? null, abort, settled: Promise.resolve() };
    entry.settled = (async () => {
      let next: ProjectTestRun;
      try {
        const result = await runner({ argv, cwd: dir, home: options.homePath, signal: abort.signal });
        const { report, allFailures } = parseTestRun(result.output);
        const state = abort.signal.aborted ? "cancelled" : result.timedOut ? "timed_out" : result.exitCode === null ? "failed_to_start" : "done";
        next = {
          ...run, state, finishedAt: now().toISOString(), exitCode: result.exitCode, framework: report.framework ?? run.framework,
          passed: report.passed, failed: report.failed, failures: report.failures, moreFailures: report.moreFailures, passedFiles: report.passedFiles,
        };
        if (report.framework) {
          entry.framework = report.framework;
          // A full run replaces the list; a failed-only run replaces what it re-ran and keeps the rest.
          const reran = new Set(argv.slice(command.length));
          const untouched = failedOnly
            ? (previous?.allFailures ?? []).filter((failure) => !reran.has(failure.file ?? "") && !reran.has(`${failure.file}::${failure.name}`))
            : [];
          entry.allFailures = [...allFailures, ...untouched].slice(0, MAX_REMEMBERED_FAILURES);
        }
      } catch (error: unknown) {
        console.warn("[agents] project tests failed to run:", error instanceof Error ? error.name : "unknown_error");
        next = { ...run, state: "failed_to_start", finishedAt: now().toISOString() };
      }
      entry.latest = next;
      entry.abort = null;
      options.onChange?.(dir);
    })();
    remember(dir, entry);
    options.onChange?.(dir);
    return run;
  }

  return {
    async state(projectPath) {
      const dir = dirOf(projectPath);
      return { command: await detectTestCommand(dir), latest: entries.get(dir)?.latest ?? null };
    },

    async run(input) {
      if (closed) throw new AgentsError("unavailable");
      const dir = dirOf(input.projectPath);
      const previous = entries.get(dir);
      if (previous?.latest.state === "running") return previous.latest;
      // The slot is taken before anything async, so two requests at once share one run.
      const inFlight = starting.get(dir);
      if (inFlight) return inFlight;
      if (running() + starting.size >= MAX_CONCURRENT_RUNS) throw new AgentsError("rate_limited");
      const started = admit(dir, () => start(dir, input.failedOnly ?? false, previous))
        // A fenced project is a typed 409 like every other agents call, never a 503.
        .catch((error: unknown) => { throw fenceAgentsError(error); })
        .finally(() => starting.delete(dir));
      starting.set(dir, started);
      return started;
    },

    async ci(projectPath) {
      const dir = dirOf(projectPath);
      const cached = ciCache.get(dir);
      const at = now().getTime();
      if (cached && at - cached.at < CI_TTL_MS) return cached.value;
      const value = readCi(dir);
      ciCache.delete(dir);
      ciCache.set(dir, { at, value });
      while (ciCache.size > MAX_PROJECTS) ciCache.delete(ciCache.keys().next().value!);
      return value;
    },

    async rerunFailedCi(projectPath) {
      const dir = dirOf(projectPath);
      if (closed) throw new AgentsError("unavailable");
      const running = reruns.get(dir);
      if (running) return running;
      if (reruns.size >= MAX_PROJECTS) throw new AgentsError("rate_limited");
      const started = rerunFailed(dir).finally(() => {
        reruns.delete(dir);
        // The next CI read shows the rerun, not the cached failure.
        ciCache.delete(dir);
      });
      reruns.set(dir, started);
      return started;
    },

    async close() {
      closed = true;
      for (const entry of entries.values()) entry.abort?.abort();
      let timer: NodeJS.Timeout | undefined;
      const bound = new Promise<void>((resolve) => { timer = setTimeout(resolve, options.closeTimeoutMs ?? 5_000); });
      await Promise.race([Promise.all([...entries.values()].map((entry) => entry.settled)), bound]);
      clearTimeout(timer);
      entries.clear();
      ciCache.clear();
    },
  };
}
