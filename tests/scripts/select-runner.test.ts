import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { HOSTED_LABEL, POOL_LABEL, heartbeatReadAt, selectPoolRunner, unitShards } from "../../scripts/ci/select-runner.mjs";

const now = 1_800_000_000;
const fresh = (idle: number, age = 30) => `${now - age} ${idle}`;
const select = (overrides: Partial<Parameters<typeof selectPoolRunner>[0]> = {}) =>
  selectPoolRunner({
    heartbeat: fresh(4), now, eventName: "pull_request", headRepository: "HamedMP/matrix-os", repository: "HamedMP/matrix-os",
    ...overrides,
  });

describe("source runner selection", () => {
  // Requiring all four slots idle let the pool take one run at a time while the hosted queue grew.
  it("admits trusted source while any slot is idle and allows seven jobs to queue", () => {
    expect(select()).toBe(POOL_LABEL);
    expect(select({ heartbeat: fresh(1) })).toBe(POOL_LABEL);
    expect(select({ heartbeat: fresh(6) })).toBe(POOL_LABEL);
    expect(select({ eventName: "push", headRepository: "" })).toBe(POOL_LABEL);
    expect(select({ eventName: "merge_group", headRepository: "" })).toBe(POOL_LABEL);
  });

  it.each([
    ["a fork PR", { headRepository: "someone/matrix-os" }],
    ["a PR without repository identity", { headRepository: "", repository: "" }],
    // Exact-source refresh dispatches run on main but can check out a fork PR's merge.
    ["a manual dispatch", { eventName: "workflow_dispatch", headRepository: "" }],
    ["an unknown event", { eventName: undefined }],
    ["a missing heartbeat", { heartbeat: undefined }],
    ["a malformed heartbeat", { heartbeat: "online" }],
    ["a heartbeat without an idle count", { heartbeat: String(now) }],
    ["a stale heartbeat", { heartbeat: fresh(4, 181) }],
    ["a heartbeat from the future", { heartbeat: fresh(4, -61) }],
    ["no idle slot", { heartbeat: fresh(0) }],
  ])("stays on hosted runners for %s", (_, overrides) => {
    expect(select(overrides)).toBe(HOSTED_LABEL);
  });

  // GitHub resolves `vars` when the run attempt starts, so the heartbeat's age is
  // measured from then. A changes job that queued 20 minutes for a hosted runner
  // still saw a fresh heartbeat; judging it by the selector's clock sent every
  // busy-hour run hosted while the pool sat idle.
  it("judges heartbeat age at the run attempt start, not after the changes job queued", async () => {
    const attemptStart = now - 1_200;
    const calls: string[] = [];
    const fetchAttempt = async (url: string, init: RequestInit) => {
      calls.push(url);
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer token");
      return new Response(JSON.stringify({ run_started_at: new Date(attemptStart * 1000).toISOString() }));
    };
    const readAt = await heartbeatReadAt({
      now, token: "token", apiUrl: "https://api.github.com", repository: "HamedMP/matrix-os", runId: "42", runAttempt: "2", fetchImpl: fetchAttempt,
    });
    expect(calls).toEqual(["https://api.github.com/repos/HamedMP/matrix-os/actions/runs/42/attempts/2"]);
    expect(readAt).toBe(attemptStart);
    expect(select({ heartbeat: `${attemptStart - 30} 4`, now: readAt })).toBe(POOL_LABEL);
    expect(select({ heartbeat: `${attemptStart - 30} 4` })).toBe(HOSTED_LABEL);
  });

  it.each([
    ["no token", { token: "" }, async () => new Response("{}")],
    ["an API error", {}, async () => new Response("{}", { status: 500 })],
    ["a network failure", {}, async () => { throw new TypeError("fetch failed"); }],
    ["an unparseable start time", {}, async () => new Response(JSON.stringify({ run_started_at: "soon" }))],
    ["a start time after now", {}, async () => new Response(JSON.stringify({ run_started_at: new Date((now + 120) * 1000).toISOString() }))],
  ])("falls back to the selector clock on %s", async (_, overrides, fetchImpl) => {
    const readAt = await heartbeatReadAt({
      now, token: "token", apiUrl: "https://api.github.com", repository: "HamedMP/matrix-os", runId: "42", runAttempt: "1", fetchImpl, ...overrides,
    });
    expect(readAt).toBe(now);
  });

  // The pool has four slots, so more shards would only queue there. Hosted jobs run side by side.
  it("splits unit tests to fit the runner that was selected", () => {
    expect(unitShards(POOL_LABEL)).toEqual([1, 2, 3, 4]);
    expect(unitShards(HOSTED_LABEL)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const workflow = parse(readFileSync(resolve(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8"));
    expect(workflow.jobs.changes.outputs.unit_shards).toBe("${{ steps.runner.outputs.unit_shards || '[1,2,3,4]' }}");
    expect(workflow.jobs.unit.strategy.matrix.shard).toBe("${{ fromJSON(needs.changes.outputs.unit_shards || '[1,2,3,4]') }}");
    const test = workflow.jobs.unit.steps.find((s: { run?: string }) => s.run?.includes("bun run test -- --shard="));
    expect(test.run).toContain("--shard=${{ matrix.shard }}/$UNIT_SHARD_TOTAL ");
    expect(test.env.UNIT_SHARD_TOTAL).toBe("${{ strategy.job-total }}");
  });

  it("routes unit, pattern and browser jobs through the same trusted-source decision", () => {
    const workflow = parse(readFileSync(resolve(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8"));
    // Mobile Tests calls mobile-tests.yml, which runs on hosted ubuntu-latest, so it has no runs-on here.
    const routed = Object.entries(workflow.jobs as Record<string, { "runs-on"?: string; uses?: string }>)
      .filter(([, job]) => !job.uses && job["runs-on"] !== "ubuntu-latest" && !String(job["runs-on"]).startsWith("ubuntu-"))
      .map(([id]) => id);
    expect(routed).toEqual(["patterns", "unit", "e2e", "mobile-root-tests"]);
    expect(workflow.jobs["mobile-root-tests"]["runs-on"]).toBe("${{ needs.changes.outputs.source_runner }}");
    expect(workflow.jobs.patterns["runs-on"]).toBe("${{ needs.changes.outputs.source_runner }}");
    expect(workflow.jobs.e2e["runs-on"]).toBe("${{ needs.changes.outputs.browser_runner }}");
    expect(workflow.jobs.changes.outputs.browser_runner).toBe("${{ steps.runner.outputs.browser_runner || 'ubuntu-24.04' }}");
    expect(workflow.jobs.unit["runs-on"]).toBe("${{ needs.changes.outputs.source_runner }}");
    expect(workflow.jobs.unit.needs).toBe("changes");
    expect(workflow.jobs.changes.outputs.source_runner).toBe("${{ steps.runner.outputs.source_runner || 'ubuntu-latest' }}");
    const step = workflow.jobs.changes.steps.find((s: { id?: string }) => s.id === "runner");
    expect(step.env.EVENT_NAME).toBe("${{ github.event_name }}");
    expect(step.env.HEAD_REPOSITORY).toBe("${{ github.event.pull_request.head.repo.full_name }}");
    expect(step.env.REPOSITORY).toBe("${{ github.repository }}");
    // One worker per two CPUs; more starves the gateway build inside customer-vps-runtime-loader.
    const test = workflow.jobs.unit.steps.find((s: { run?: string }) => s.run?.includes("bun run test -- --shard="));
    expect(test.env.MATRIX_TEST_WORKERS).toBe("${{ runner.environment == 'self-hosted' && '4' || '2' }}");
    expect(step.env.POOL_HEARTBEAT).toBe("${{ vars.MATRIX_CI_POOL_HEARTBEAT }}");
    expect(step.env.GITHUB_TOKEN).toBe("${{ github.token }}");
    expect(workflow.permissions.actions).toBe("read");
  });
});

// Execute the actual workflow commands with stand-in executables: the regression
// is an apt dependency install before any assertions, not browser test behavior.
const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
function runStep(command: string, environment: string, extra: Record<string, string> = {}, failing = "") {
  const path = mkdtempSync(join(tmpdir(), "ci-system-deps-"));
  temporary.push(path);
  const log = join(path, "calls");
  for (const name of ["rg", "sudo", "pnpm"]) {
    const executable = join(path, name);
    writeFileSync(executable, `#!/bin/bash\nprintf '%s\\n' '${name}'" $*" >> "$CI_COMMAND_LOG"\n${name === failing ? "exit 1\n" : ""}`);
    chmodSync(executable, 0o755);
  }
  const result = spawnSync("bash", ["-e", "-c", command], {
    env: { ...process.env, PATH: `${path}:${process.env.PATH}`, CI_COMMAND_LOG: log, RUNNER_ENVIRONMENT: environment, ...extra },
    encoding: "utf8", timeout: 10_000,
  });
  expect(result.status, result.stderr).toBe(0);
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

describe("prepared CI image dependency setup", () => {
  const workflow = parse(readFileSync(resolve(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8"));
  it("selects installed Chromium for suites that otherwise require host Google Chrome", () => {
    expect(workflow.jobs.e2e.env.PLAYWRIGHT_CHROMIUM_CHANNEL).toBe("chromium");
  });
  it.each([
    ["pull_request", "source_runner=matrix-ci\nbrowser_runner=matrix-ci\nunit_shards=[1,2,3,4]\n"],
    ["workflow_dispatch", "source_runner=ubuntu-latest\nbrowser_runner=ubuntu-24.04\nunit_shards=[1,2,3,4,5,6,7,8]\n"],
  ])("emits the workflow's actual runner outputs for %s", (event, expected) => {
    const path = mkdtempSync(join(tmpdir(), "ci-runner-output-"));
    temporary.push(path);
    const output = join(path, "output");
    const result = spawnSync(process.execPath, [resolve(import.meta.dirname, "../../scripts/ci/select-runner.mjs")], {
      env: { ...process.env, GITHUB_OUTPUT: output, EVENT_NAME: event,
        POOL_HEARTBEAT: `${Math.floor(Date.now() / 1000)} 4`,
        HEAD_REPOSITORY: "HamedMP/matrix-os", REPOSITORY: "HamedMP/matrix-os" },
      encoding: "utf8", timeout: 10_000,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toBe(expected);
  });
  it.each(["patterns", "unit"])("%s uses installed ripgrep without contacting apt", job => {
    const step = workflow.jobs[job].steps.find((s: { name?: string }) => s.name?.startsWith("Install ripgrep"));
    expect(runStep(step.run, "self-hosted")).toEqual(["rg --version"]);
  });
  // Unit suites on the native fixture run about five times faster than on PGlite.
  it.each([
    { environment: "github-hosted", failing: "", native: true },
    { environment: "github-hosted", failing: "sudo", native: false },
    { environment: "self-hosted", failing: "", native: false },
  ])("points unit fixtures at PostgreSQL only when it started ($environment, failing: '$failing')", ({ environment, failing, native }) => {
    const steps = workflow.jobs.unit.steps as { name?: string; run?: string }[];
    const start = steps.findIndex(s => s.name === "Start PostgreSQL for platform fixtures");
    expect(start).toBeLessThan(steps.findIndex(s => s.run?.includes("bun run test -- --shard=")));
    const path = mkdtempSync(join(tmpdir(), "ci-native-postgres-"));
    temporary.push(path);
    const githubEnv = join(path, "env");
    writeFileSync(githubEnv, "");
    const calls = runStep(steps[start].run!, environment, { GITHUB_ENV: githubEnv }, failing);
    expect(calls.length > 0).toBe(environment === "github-hosted");
    expect(readFileSync(githubEnv, "utf8")).toBe(native
      ? "MATRIX_PLATFORM_FIXTURE_POSTGRES_URL=postgresql://matrix_ci_fixture:matrix_fixture@127.0.0.1:5432/matrix_ci_platform_fixture_admin\n" : "");
  });
  it.each(["self-hosted", "github-hosted"])("installs both Chromium revisions on %s with the right dependency boundary", environment => {
    const commands = workflow.jobs.e2e.steps.filter((s: { run?: string }) => s.run?.includes("playwright install"));
    const calls = commands.flatMap((s: { run: string }) => runStep(s.run, environment));
    const dependencies = environment === "self-hosted" ? "" : " --with-deps";
    expect(calls).toEqual([
      `pnpm --filter @matrix-os/mcp-browser exec playwright install${dependencies} chromium`,
      `pnpm --filter shell exec playwright install${dependencies} chromium`,
    ]);
  });
});
