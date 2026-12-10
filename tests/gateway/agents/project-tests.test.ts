import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectCiSchema, ProjectTestRunSchema, RerunFailedCiResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { parseTestReport } from "../../../packages/gateway/src/agents/project-tests/report.js";
import { detectTestCommand, failedOnlyCommand } from "../../../packages/gateway/src/agents/project-tests/command.js";
import { failedRunIds, mapCiChecks } from "../../../packages/gateway/src/agents/project-tests/ci.js";
import { createProjectTestsService, type ProjectTestsService } from "../../../packages/gateway/src/agents/project-tests/service.js";
import { AgentsError } from "../../../packages/gateway/src/agents/errors.js";

const fixture = (name: string) => readFile(join(__dirname, "../../fixtures/agents/test-output", name), "utf8");

describe("test reports: who failed, where, and why (83.8)", () => {
  it("vitest: failures with file, line and a generic message; passed files with counts", async () => {
    const report = parseTestReport(await fixture("vitest-failures.txt"));
    expect(report).toMatchObject({ framework: "vitest", passed: 26, failed: 2, moreFailures: 0 });
    expect(report.failures).toEqual([
      { file: "tests/attach.test.ts", name: "attach > resumes after close", message: "Test failed.", line: 42 },
      { file: "tests/events.test.ts", name: "events > replays missed events", message: "Test failed.", line: 17 },
    ]);
    expect(report.passedFiles).toEqual([{ file: "tests/reconnect.test.ts", tests: 18, durationMs: 812 }]);
  });

  it("keeps import diagnostics in server logs and out of the report", () => {
    const diagnostic = "Error: provider refused import from /srv/gateway/private/module.ts";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const report = parseTestReport(`FAIL  tests/bootstrap.test.ts [ tests/bootstrap.test.ts ]
${diagnostic}
Tests  1 passed (1)
`);
      expect(report.failures).toEqual([{ file: "tests/bootstrap.test.ts", name: "(file failed to load)", message: "Test file could not be loaded.", line: null }]);
      expect(warn.mock.calls.flat().join(" ")).toContain(diagnostic);
    } finally {
      warn.mockRestore();
    }
  });

  it("jest, bun test and pytest failures", async () => {
    expect(parseTestReport(await fixture("jest-failures.txt"))).toMatchObject({
      framework: "jest", passed: 12, failed: 1,
      failures: [{ file: "src/attach.test.js", name: "attach › resumes after close", message: "Test failed.", line: 42 }],
    });
    expect(parseTestReport(await fixture("bun-failures.txt"))).toMatchObject({
      framework: "bun", passed: 1, failed: 1,
      failures: [{ file: "tests/attach.test.ts", name: "attach > resumes after close", message: "Test failed.", line: 42 }],
    });
    expect(parseTestReport(await fixture("pytest.txt"))).toMatchObject({
      framework: "pytest", passed: 14, failed: 1,
      failures: [{ file: "tests/test_sidebar.py", name: "test_virtual", message: "Test failed.", line: null }],
    });
  });

  it("unknown output has no counts (never '0 failed'), and failures are capped with a remainder", () => {
    expect(parseTestReport("All good!\n")).toEqual({ framework: null, passed: null, failed: null, failures: [], moreFailures: 0, passedFiles: [] });
    const many = Array.from({ length: 60 }, (_, index) => `FAILED tests/test_x.py::test_${index} - boom`).join("\n");
    const report = parseTestReport(`${many}\n===== 60 failed, 1 passed in 1.0s =====\n`);
    expect(report.failures).toHaveLength(50);
    expect(report.moreFailures).toBe(10);
    expect(report.failed).toBe(60);
  });
});

describe("test command detection", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ws4-ptests-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const pkg = (scripts: Record<string, string>) => writeFile(join(dir, "package.json"), JSON.stringify({ scripts }));

  it("uses the project's own test script with its package manager", async () => {
    await pkg({ test: "vitest run" });
    expect(await detectTestCommand(dir)).toEqual(["npm", "test"]);
    await writeFile(join(dir, "pnpm-lock.yaml"), "");
    expect(await detectTestCommand(dir)).toEqual(["pnpm", "test"]);
    await rm(join(dir, "pnpm-lock.yaml"));
    await writeFile(join(dir, "bun.lock"), "");
    expect(await detectTestCommand(dir)).toEqual(["bun", "run", "test"]);
    await rm(join(dir, "bun.lock"));
    await writeFile(join(dir, "yarn.lock"), "");
    expect(await detectTestCommand(dir)).toEqual(["yarn", "test"]);
  });

  it("pytest for Python projects; nothing for the npm placeholder script or no project", async () => {
    expect(await detectTestCommand(dir)).toBeNull();
    await pkg({ test: 'echo "Error: no test specified" && exit 1' });
    expect(await detectTestCommand(dir)).toBeNull();
    await rm(join(dir, "package.json"));
    await writeFile(join(dir, "pyproject.toml"), "[project]\n");
    expect(await detectTestCommand(dir)).toEqual(["pytest"]);
    await writeFile(join(dir, "package.json"), "{not json");
    expect(await detectTestCommand(dir)).toEqual(["pytest"]);
  });

  it("re-runs only the failed files (or pytest node ids), and nothing when none is known", () => {
    const failures = [
      { file: "tests/a.test.ts", name: "a", message: null, line: 1 },
      { file: "tests/a.test.ts", name: "b", message: null, line: 2 },
      { file: "tests/b.test.ts", name: "c", message: null, line: null },
    ];
    expect(failedOnlyCommand(["pnpm", "test"], "vitest", failures)).toEqual(["pnpm", "test", "--", "tests/a.test.ts", "tests/b.test.ts"]);
    expect(failedOnlyCommand(["bun", "run", "test"], "bun", failures)).toEqual(["bun", "run", "test", "tests/a.test.ts", "tests/b.test.ts"]);
    expect(failedOnlyCommand(["pytest"], "pytest", [{ file: "tests/test_x.py", name: "test_v", message: null, line: null }])).toEqual(["pytest", "tests/test_x.py::test_v"]);
    expect(failedOnlyCommand(["pnpm", "test"], "vitest", [{ file: null, name: "x", message: null, line: null }])).toBeNull();
    expect(failedOnlyCommand(["pnpm", "test"], "vitest", [{ file: "--reporter=../../x", name: "x", message: null, line: null }])).toBeNull();
  });
});

describe("CI checks from gh", () => {
  it("maps check runs and status contexts to one state each", () => {
    const checks = mapCiChecks([
      { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-08T04:00:00Z", completedAt: "2026-12-08T04:01:12Z", detailsUrl: "https://github.com/o/r/actions/runs/1" },
      { __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "FAILURE", startedAt: null, completedAt: null, detailsUrl: "" },
      { __typename: "CheckRun", name: "e2e", status: "IN_PROGRESS", conclusion: "", startedAt: "2026-12-08T04:00:00Z", completedAt: "0001-01-01T00:00:00Z", detailsUrl: "javascript:alert(1)" },
      { __typename: "StatusContext", context: "greptile", state: "PENDING", targetUrl: null },
      { __typename: "CheckRun", name: "docs", status: "COMPLETED", conclusion: "SKIPPED" },
      { nonsense: true },
    ]);
    expect(checks.map((check) => [check.name, check.state])).toEqual([
      ["build", "passed"], ["unit", "failed"], ["e2e", "running"], ["greptile", "pending"], ["docs", "skipped"],
    ]);
    expect(checks[0]!.url).toBe("https://github.com/o/r/actions/runs/1");
    expect(checks[2]).toMatchObject({ url: null, completedAt: null });
    expect(checks[1]!.url).toBeNull();
  });
});

describe("project tests service", () => {
  let home: string;
  let project: string;
  let service: ProjectTestsService | null = null;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ws4-ptests-home-"));
    project = join(home, "projects", "app");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    await writeFile(join(project, "pnpm-lock.yaml"), "");
  });
  afterEach(async () => {
    await service?.close();
    service = null;
    await rm(home, { recursive: true, force: true });
  });

  it("runs the project's tests once at a time and keeps the result", async () => {
    let finish!: (output: string) => void;
    const runner = vi.fn((_input: { argv: readonly string[]; cwd: string }) => new Promise<{ exitCode: number | null; output: string; timedOut: boolean }>((resolve) => {
      finish = (output) => resolve({ exitCode: 1, output, timedOut: false });
    }));
    service = createProjectTestsService({ homePath: home, runner });
    expect(await service.state("projects/app")).toEqual({ command: ["pnpm", "test"], latest: null });
    const started = await service.run({ projectPath: "projects/app", failedOnly: false });
    expect(started.state).toBe("running");
    expect((await service.run({ projectPath: project, failedOnly: false })).id).toBe(started.id);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner.mock.calls[0]![0]).toMatchObject({ argv: ["pnpm", "test"], cwd: project });
    finish(await fixture("vitest-failures.txt"));
    await vi.waitFor(async () => expect((await service!.state("projects/app")).latest?.state).toBe("done"));
    const latest = (await service.state("projects/app")).latest!;
    expect(ProjectTestRunSchema.parse(latest)).toMatchObject({ exitCode: 1, passed: 26, failed: 2, framework: "vitest" });

    const rerun = await service.run({ projectPath: "projects/app", failedOnly: true });
    expect(rerun.failedOnly).toBe(true);
    expect(runner.mock.calls[1]![0].argv).toEqual(["pnpm", "test", "--", "tests/attach.test.ts", "tests/events.test.ts"]);
    finish("      Tests  2 passed (2)\n");
    await vi.waitFor(async () => expect((await service!.state("projects/app")).latest).toMatchObject({ state: "done", failedOnly: true, passed: 2, failed: 0 }));
  });

  it("close stops a run that ignores its abort signal within the shutdown bound", async () => {
    service = createProjectTestsService({ homePath: home, runner: () => new Promise(() => undefined), closeTimeoutMs: 50 });
    await service.run({ projectPath: "projects/app", failedOnly: false });
    await service.close();
    service = null;
  });

  it("refuses paths outside home, projects without a command, and 'failed only' with nothing failed", async () => {
    service = createProjectTestsService({ homePath: home, runner: vi.fn() });
    await expect(service.run({ projectPath: "../etc", failedOnly: false })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(service.state("/etc")).rejects.toBeInstanceOf(AgentsError);
    await mkdir(join(home, "empty"));
    await expect(service.run({ projectPath: "empty", failedOnly: false })).rejects.toMatchObject({ code: "conflict" });
    await expect(service.run({ projectPath: "projects/app", failedOnly: true })).rejects.toMatchObject({ code: "conflict" });
  });

  it("reads CI through gh once per 30 s and names why it is unavailable", async () => {
    const gh = vi.fn(async () => ({ exitCode: 0, stdout: JSON.stringify({ number: 3761, url: "https://github.com/o/r/pull/3761", statusCheckRollup: [{ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" }] }), stderr: "" }));
    let now = Date.parse("2026-12-08T05:00:00Z");
    service = createProjectTestsService({ homePath: home, runner: vi.fn(), gh, now: () => new Date(now) });
    const ci = ProjectCiSchema.parse(await service.ci("projects/app"));
    expect(ci).toMatchObject({ state: "ok", pr: { number: 3761 }, checks: [{ name: "build", state: "passed" }] });
    await service.ci("projects/app");
    expect(gh).toHaveBeenCalledTimes(1);
    expect(gh.mock.calls[0]).toEqual([["pr", "view", "--json", "number,url,statusCheckRollup"], project]);
    now += 31_000;
    await service.ci("projects/app");
    expect(gh).toHaveBeenCalledTimes(2);

    const cases: Array<[Parameters<typeof createProjectTestsService>[0]["gh"], string]> = [
      [async () => { throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }); }, "gh_missing"],
      [async () => ({ exitCode: 1, stdout: "", stderr: "no pull requests found for branch \"fix-ci\"" }), "no_pr"],
      [async () => ({ exitCode: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login" }), "gh_unauthenticated"],
      [async () => ({ exitCode: 0, stdout: "not json", stderr: "" }), "error"],
    ];
    for (const [fake, reason] of cases) {
      await service.close();
      service = createProjectTestsService({ homePath: home, runner: vi.fn(), gh: fake });
      expect(await service.ci("projects/app"), reason).toEqual({ state: "unavailable", reason });
    }
  });
});

describe("CI Rerun failed (3h.3)", () => {
  let home: string;
  let service: ProjectTestsService | undefined;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ci-rerun-"));
    await mkdir(join(home, "projects/app"), { recursive: true });
  });
  afterEach(async () => {
    await service?.close();
    service = undefined;
    await rm(home, { recursive: true, force: true });
  });
  const run = (id: number, name: string, conclusion: string) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion,
    detailsUrl: `https://github.com/o/r/actions/runs/${id}/job/${id * 10}` });
  const view = (rollup: unknown[]) => ({ exitCode: 0, stdout: JSON.stringify({ number: 41, url: "https://github.com/o/r/pull/41", statusCheckRollup: rollup }), stderr: "" });

  // Outcome: Rerun failed reruns exactly the GitHub Actions runs that failed on the PR's latest checks, once each.
  // Faults detected: rerunning passing runs, the same run twice, runs outside Actions, or unbounded fan-out.
  it("reruns each failed Actions run of the PR once, with --failed", async () => {
    const gh = vi.fn(async (argv: string[]) => argv[0] === "pr"
      ? view([run(11, "unit", "FAILURE"), run(11, "lint", "FAILURE"), run(12, "build", "SUCCESS"), run(13, "e2e", "TIMED_OUT"),
        { __typename: "StatusContext", context: "vercel", state: "FAILURE", targetUrl: "https://vercel.com/x" }])
      : { exitCode: 0, stdout: "", stderr: "" });
    service = createProjectTestsService({ homePath: home, runner: vi.fn(), gh });
    expect(RerunFailedCiResponseSchema.parse(await service.rerunFailedCi("projects/app"))).toEqual({ state: "ok", runs: 2 });
    const reruns = gh.mock.calls.filter(([argv]) => argv[0] === "run").map(([argv]) => argv);
    expect(reruns).toEqual([["run", "rerun", "11", "--failed"], ["run", "rerun", "13", "--failed"]]);
    expect(gh.mock.calls.every(([, cwd]) => cwd === join(home, "projects/app"))).toBe(true);
  });

  it("reads run ids only from github.com Actions URLs and caps them", () => {
    const failed = (url: string) => ({ name: "x", state: "failed" as const, startedAt: null, completedAt: null, url });
    expect(failedRunIds([failed("https://github.com/o/r/actions/runs/7/job/8"), failed("https://evil.example/o/r/actions/runs/9"),
      failed("https://github.com/o/r/actions/runs/7"), { ...failed("https://github.com/o/r/actions/runs/5"), state: "passed" }])).toEqual(["7"]);
    expect(failedRunIds(Array.from({ length: 40 }, (_, i) => failed(`https://github.com/o/r/actions/runs/${i + 1}`)))).toHaveLength(10);
  });

  it("says why it can't rerun, with generic reasons only", async () => {
    const cases: Array<[NonNullable<Parameters<typeof createProjectTestsService>[0]["gh"]>, string]> = [
      [async () => view([run(12, "build", "SUCCESS")]), "no_failed"],
      [async () => ({ exitCode: 1, stdout: "", stderr: "no pull requests found for branch \"x\"" }), "no_pr"],
      [async () => { throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }); }, "gh_missing"],
      [async (argv) => argv[0] === "pr" ? view([run(11, "unit", "FAILURE")]) : { exitCode: 1, stdout: "", stderr: "HTTP 403: Resource not accessible by integration (https://api.github.com/...)" }, "error"],
      [async (argv) => argv[0] === "pr" ? view([run(11, "unit", "FAILURE")]) : { exitCode: 4, stdout: "", stderr: "gh auth login" }, "gh_unauthenticated"],
    ];
    for (const [gh, reason] of cases) {
      await service?.close();
      service = createProjectTestsService({ homePath: home, runner: vi.fn(), gh });
      expect(await service.rerunFailedCi("projects/app"), reason).toEqual({ state: "unavailable", reason });
    }
    await expect(service!.rerunFailedCi("../etc")).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("runs one rerun per project at a time and reads fresh CI afterwards", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const gh = vi.fn(async (argv: string[]) => {
      if (argv[0] === "pr") return view([run(11, "unit", "FAILURE")]);
      await gate;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    service = createProjectTestsService({ homePath: home, runner: vi.fn(), gh });
    await service.ci("projects/app");
    const first = service.rerunFailedCi("projects/app");
    const second = service.rerunFailedCi("projects/app");
    release();
    expect(await first).toEqual({ state: "ok", runs: 1 });
    expect(await second).toEqual({ state: "ok", runs: 1 });
    expect(gh.mock.calls.filter(([argv]) => argv[0] === "run")).toHaveLength(1);
    const reads = gh.mock.calls.filter(([argv]) => argv[0] === "pr").length;
    await service.ci("projects/app");
    expect(gh.mock.calls.filter(([argv]) => argv[0] === "pr").length).toBe(reads + 1);
  });
});

describe("project tests routes", () => {
  it("owner only, validated at the boundary, generic errors", async () => {
    const { Hono } = await import("hono");
    const { createAgentsProjectTestsRoutes } = await import("../../../packages/gateway/src/agents/routes/project-tests.js");
    const { createAgentsRouteContext } = await import("../../../packages/gateway/src/agents/routes/context.js");
    const projectTests = {
      state: vi.fn(async () => ({ command: ["pnpm", "test"], latest: null })),
      run: vi.fn(async () => { throw new AgentsError("conflict"); }),
      ci: vi.fn(async () => ({ state: "unavailable", reason: "no_pr" })),
      rerunFailedCi: vi.fn(async () => ({ state: "ok", runs: 2 })),
      close: vi.fn(),
    };
    let user = "owner_agents";
    const app = new Hono();
    app.route("/api/agents", createAgentsProjectTestsRoutes(createAgentsRouteContext({
      enabled: true, services: async () => ({ projectTests, ownerId: "owner_agents" }) as never,
      getPrincipal: () => ({ userId: user, source: "jwt" }), ownerIds: ["owner_agents"],
    })));
    expect(await (await app.request("/api/agents/project-tests?projectPath=projects/app")).json()).toEqual({ command: ["pnpm", "test"], latest: null });
    expect((await app.request("/api/agents/project-tests")).status).toBe(400);
    expect((await app.request(`/api/agents/project-tests?projectPath=${"a".repeat(1100)}`)).status).toBe(400);
    expect(await (await app.request("/api/agents/project-tests/ci?projectPath=projects/app")).json()).toEqual({ state: "unavailable", reason: "no_pr" });
    const post = (body: string) => app.request("/api/agents/project-tests/run", { method: "POST", body, headers: { "content-type": "application/json" } });
    expect((await post("{")).status).toBe(400);
    expect((await post(JSON.stringify({ projectPath: "projects/app", extra: 1 }))).status).toBe(400);
    expect((await post(JSON.stringify({ projectPath: "projects/app" }))).status).toBe(409);
    expect((await post(JSON.stringify({ projectPath: "x".repeat(9000) }))).status).toBe(413);
    // CI Rerun failed (3h.3): POST, bounded body, exact shape.
    const rerun = (body: string) => app.request("/api/agents/project-tests/ci/rerun-failed", { method: "POST", body, headers: { "content-type": "application/json" } });
    expect(await (await rerun(JSON.stringify({ projectPath: "projects/app" }))).json()).toEqual({ state: "ok", runs: 2 });
    expect(projectTests.rerunFailedCi).toHaveBeenCalledWith("projects/app");
    expect((await rerun("{")).status).toBe(400);
    expect((await rerun(JSON.stringify({ projectPath: "projects/app", runId: 1 }))).status).toBe(400);
    expect((await rerun(JSON.stringify({ projectPath: "x".repeat(9000) }))).status).toBe(413);
    expect((await app.request("/api/agents/project-tests/ci/rerun-failed")).status).toBe(404);
    user = "someone_else";
    expect((await app.request("/api/agents/project-tests?projectPath=projects/app")).status).toBe(404);
    expect((await rerun(JSON.stringify({ projectPath: "projects/app" }))).status).toBe(404);
    expect(projectTests.rerunFailedCi).toHaveBeenCalledOnce();
  });
});
