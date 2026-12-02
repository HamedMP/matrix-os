/**
 * Two-gateway end to end (spec 2730 Testing 7, task I3), through the
 * integrator's wiring in local test mode: the coordinator and two local
 * employees on one gateway, joined by the in-memory relay, with a fake
 * harness behind the terminal port, a local bare git remote and a fake GitHub.
 *
 * Journey: owner hires two local employees through the owner route → a card
 * assigned to the factory → implement → PR → review round with one finding →
 * fix → clean review → checks → CI → ship gate (card In review) → a member
 * message starts a respond step that asks for rework → implement → review →
 * checks → ship gate → merge → card Done, run `merged_clean`.
 *
 * Faults this detects: a wiring gap between coordinator, relay, runner pool,
 * thread service and GitHub reader (any stage that never advances), runner
 * events sent as the wrong slot (403 from the coordinator), the respond step's
 * action not reaching the engine, and the outcome misread from commit authors.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TerminalRef } from "@matrix-os/contracts";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../../packages/gateway/src/project-tasks/repository.js";
import { UsageHistoryRepository } from "../../../../packages/gateway/src/ai-usage/history-repository.js";
import { bootstrapFactoryDatabase, type FactoryDatabase } from "../../../../packages/gateway/src/factory/store/database.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { createFactoryGit } from "../../../../packages/gateway/src/factory/runner/git.js";
import { createFactoryGithubApi, createFactoryGithubTokens } from "../../../../packages/gateway/src/factory/runner/github-api.js";
import {
  FACTORY_CALLER_PANE_HEADER, FACTORY_CALLER_SESSION_HEADER, FACTORY_STAGE_TOKEN_HEADER,
} from "../../../../packages/gateway/src/factory/runner/local-routes.js";
import type { FactoryTabStatus, FactoryTerminalPort } from "../../../../packages/gateway/src/factory/runner/terminal-port.js";
import { createFactoryWiring, type FactoryRunningServices, type FactoryWiring } from "../../../../packages/gateway/src/server/factory-services.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../../packages/gateway/src/request-principal.js";
import { agentCommit, createBareRemote } from "../runner/git-fixture.js";
const OWNER = "user_owner";
const PROJECT_ID = "proj_demo";
const SCOPE = { ownerId: OWNER, projectId: PROJECT_ID };
const ROOT = join(import.meta.dirname, "../../../..");
const FINDING = `# Review\n\n## Findings\n\n### Finding F1\nSeverity: high\nFile: src/toggle.ts\nLine: 1\nSummary: Missing test for the toggle\nDetails: Add a unit test.\n`;
const CLEAN = "# Review\n\n## Findings\n\nNone.\n";
async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}
interface Harness {
  terminal: FactoryTerminalPort;
  starts: Array<{ kind: string; cwd: string }>;
}
/** A fake harness: it reads the stage folder, does the stage's work, writes result.json and calls `matrix-factory done`. */
function createFakeHarness(remoteHome: string, routes: () => Hono): Harness {
  const tabs = new Map<string, { ref: TerminalRef; status: FactoryTabStatus }>();
  const starts: Harness["starts"] = [];
  let reviews = 0;
  let implements_ = 0;
  const session = `matrix-w-${"0".repeat(32)}`;
  async function work(cwd: string, stageDir: string, stageRunId: string, pane: string): Promise<void> {
    const call = async (path: string, body: unknown) => {
      const token = (await readFile(join(stageDir, ".token"), "utf8")).trim();
      return routes().request(`/api/factory/local/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json", [FACTORY_STAGE_TOKEN_HEADER]: token,
          [FACTORY_CALLER_SESSION_HEADER]: session, [FACTORY_CALLER_PANE_HEADER]: pane,
        },
        body: JSON.stringify(body),
      });
    };
    const contract = await readFile(join(stageDir, "contract.md"), "utf8");
    if (contract.includes("Read the new messages in `thread.md`")) {
      starts.push({ kind: "respond", cwd });
      const thread = await readFile(join(stageDir, "thread.md"), "utf8");
      expect(thread).toContain("Please rename the toggle");
      await writeFile(join(stageDir, "result.json"), JSON.stringify({ reply: "Renaming it now.", action: "rework" }));
    } else if (contract.includes("Review the branch's changes")) {
      reviews += 1;
      starts.push({ kind: "review", cwd });
      const round = /\.matrix\/review-round-(\d+)\.md/.exec(contract)?.[1] ?? "1";
      await mkdir(join(cwd, ".matrix"), { recursive: true });
      await writeFile(join(cwd, ".matrix", `review-round-${round}.md`), reviews === 1 ? FINDING : CLEAN);
      await writeFile(join(stageDir, "result.json"), JSON.stringify({ summary: reviews === 1 ? "One blocking finding" : "Clean" }));
    } else {
      implements_ += 1;
      starts.push({ kind: "implement", cwd });
      await agentCommit(cwd, "src/toggle.ts", `export const on = ${implements_};\n`, `feat(settings): toggle ${implements_}`);
      await writeFile(join(stageDir, "result.json"), JSON.stringify({ summary: "Added the settings toggle", type: "feat", scope: "settings" }));
    }
    const done = await (await call("done", { stageRunId })).json() as { accepted: boolean; problems: string[] };
    expect(done).toEqual({ accepted: true, problems: [] });
  }
  const terminal: FactoryTerminalPort = {
    async start(input) {
      const stageRunId = input.labels.factory_stage_run!;
      const ref = { workspaceId: "w_main", tabId: `t_${tabs.size + 1}` };
      const tab = { ref, status: "working" as FactoryTabStatus };
      tabs.set(stageRunId, tab);
      const cwd = join(remoteHome, input.cwd);
      const stageDir = join(cwd, ".matrix", "factory", stageRunId);
      void (async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        await work(cwd, stageDir, stageRunId, ref.tabId.slice(2));
        tab.status = "idle";
      })();
      return { ref, firstMessageSent: true };
    },
    async status(ref) { return [...tabs.values()].find((tab) => tab.ref.tabId === ref.tabId)?.status ?? "exited"; },
    async screen() { return `screen ${Date.now()}`; },
    async send() { return undefined; },
    async interrupt() { return undefined; },
    async terminate(ref) { for (const [id, tab] of tabs) if (tab.ref.tabId === ref.tabId) tabs.delete(id); },
    async findStageTab(stageRunId) { return tabs.get(stageRunId)?.ref; },
    async callerStageRun(caller) {
      if (caller.sessionName !== session) return null;
      for (const [stageRunId, tab] of tabs) if (tab.ref.tabId === `t_${caller.paneId}`) return stageRunId;
      return null;
    },
  };
  return { terminal, starts };
}
/** GitHub for both sides: the runner opens the PR and comments; the coordinator reads state, checks and commits. */
function createFakeGithub() {
  const state = { merged: false, pulls: 0 };
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    if (href.endsWith("/user")) return Response.json({ login: "matrix-dev" });
    if (method === "GET" && href.includes("/pulls?")) return Response.json(state.pulls ? [{ number: 7, html_url: "https://github.com/acme/demo/pull/7" }] : []);
    if (method === "POST" && href.endsWith("/pulls")) {
      state.pulls += 1;
      return Response.json({ number: 7, html_url: "https://github.com/acme/demo/pull/7" }, { status: 201 });
    }
    if (href.includes("/comments")) return Response.json({ id: 1 }, { status: 201 });
    if (href.endsWith("/pulls/7")) {
      return Response.json({ state: state.merged ? "closed" : "open", draft: false, merged_at: state.merged ? "2026-11-29T12:00:00Z" : null, head: { sha: "a".repeat(40) } });
    }
    if (href.includes("/check-runs")) return Response.json({ check_runs: [{ name: "ci", status: "completed", conclusion: "success" }] });
    if (href.includes("/pulls/7/commits")) {
      return Response.json([{ author: { login: "matrix-dev" }, commit: { committer: { date: "2099-01-01T00:00:00Z" } } }]);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { state, fetchImpl };
}
describe("software factory end to end (local test mode wiring)", () => {
  let db: Kysely<FactoryDatabase>;
  let remote: Awaited<ReturnType<typeof createBareRemote>>;
  let wiring: FactoryWiring;
  let app: Hono;
  let running: FactoryRunningServices;
  let tasks: ProjectTaskRepository;
  let store: FactoryRepository;
  let github: ReturnType<typeof createFakeGithub>;
  let harness: Harness;
  beforeEach(async () => {
    db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapProjectTaskDatabase(db as unknown as Kysely<ProjectTaskDatabase>);
    await bootstrapFactoryDatabase(db);
    // The owner database also holds AI usage history (stage usage reads it by window).
    await new UsageHistoryRepository(db as never).bootstrap();
    tasks = new ProjectTaskRepository(db as unknown as Kysely<ProjectTaskDatabase>);
    await tasks.ensureBoard(SCOPE, "MOS");
    store = new FactoryRepository(db);
    remote = await createBareRemote();
    github = createFakeGithub();
    const template = await readFile(join(ROOT, "home/agents/factories/_template.yaml"), "utf8");
    await mkdir(join(remote.home, "agents", "factories"), { recursive: true });
    await writeFile(join(remote.home, "agents", "factories", "matrix-os.yaml"), template
      .replace("repo: HamedMP/matrix-os", "repo: acme/demo")
      .replace('command: "pnpm exec vitest run --changed origin/main"', 'command: "true"'));
    app = new Hono();
    app.use("*", async (c, next) => {
      markAuthContextReady(c);
      setPlatformVerifiedPrincipal(c, c.req.header("x-test-user") ?? OWNER);
      await next();
    });
    harness = createFakeHarness(remote.home, () => app);
    wiring = createFactoryWiring();
    running = await wiring.start({
      app, homePath: remote.home,
      env: { NODE_ENV: "test", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1", MATRIX_FACTORY_DEV_GITHUB_TOKEN: "ghp_dev_token" },
      ownerId: OWNER, store, db, projectTasks: tasks,
      projects: { async getProject(slug) { return slug === "matrix-os" ? { ok: true as const, project: { id: PROJECT_ID, slug } } : { ok: false as const, status: 404, error: { code: "not_found" } }; } },
      taskService: null, chatRepository: null, terminalAgents: null,
      terminalRuntime: { listWorkspaces: async () => [], terminateTab: async () => undefined },
      testing: {
        terminal: harness.terminal,
        git: createFactoryGit({ homePath: remote.home, remoteUrl: remote.remoteUrl }),
        githubApi: createFactoryGithubApi({ fetchImpl: github.fetchImpl, apiBase: "https://api.github.test" }),
        tokens: createFactoryGithubTokens({ source: { kind: "dev", token: "ghp_dev_token" } }),
        githubFetch: github.fetchImpl, githubApiBase: "https://api.github.test",
        runnerOverrides: { supportedHarnesses: ["claude"], monitorOptions: { pollMs: 10 }, flushMs: 20 },
      },
    });
  });
  afterEach(async () => {
    await wiring.close();
    await db.destroy();
    await remote.destroy();
  });
  async function hire(name: string, roleId: string): Promise<string> {
    const response = await app.request("/api/factory/employees", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientRequestId: `hire-${name}-0001`, name, local: true, accessSource: "own_login", roles: [{ roleId }] }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { employee: { id: string } }).employee.id;
  }
  async function run(taskId: string) {
    return store.findActiveRunForTask(taskId);
  }
  it("takes a card from assignment through review, checks, ship-gate rework and merge to merged_clean", async () => {
    expect(running.env.role).toBe("coordinator");
    expect(running.localEmployees).not.toBeNull();
    const coordinator = running.coordinator!.coordinator;
    await hire("Ada", "engineer");
    await hire("Rex", "reviewer");
    await tasks.createTask(SCOPE, {
      id: "task_card41", title: "Add the settings toggle", description: "Use the toggle component.", status: "todo",
      priority: "normal", assignee: "factory:matrix-os" as never, clientRequestId: "req_card41", payloadHash: "a".repeat(64),
    }, "user:user_owner");
    // Fault: local stages were charged the whole computer's usage (the owner's own chats, other employees' stages), inflating costs into budget_exceeded.
    const usageDb = db as unknown as Kysely<any>, own = (i: number) => ({ id: `own${i}`, session: "owner-chat", agent: "claude", model: "claude-opus-5", timestamp: new Date(Date.now() + i * 50).toISOString(), input: 1000, cachedInput: 0, cacheWrite: 0, output: 1000 });
    await usageDb.insertInto("ai_usage_sources").values({ owner_id: OWNER, source_id: "own", machine: "Matrix computer", checkpoint: "{}", status: "ok" }).execute();
    await usageDb.insertInto("ai_usage_observations").values(Array.from({ length: 600 }, (_, i) => ({ owner_id: OWNER, source_id: "own", event_id: `own${i}`, event: JSON.stringify(own(i)) }))).execute();
    await coordinator.tick();
    const started = await run("task_card41");
    expect(started).toBeDefined();
    const runId = started!.id;
    // implement → PR → review (one finding) → fix → review (clean) → checks → CI → ship gate.
    await waitFor(async () => {
      const current = await store.getRun(runId);
      if (current?.status === "waiting_ci") await coordinator.onPrEvent({ repo: "acme/demo", prNumber: 7, action: "checks_completed" });
      return current?.current_stage === "ship";
    }, "the ship gate");
    expect(harness.starts.map((start) => start.kind)).toEqual(["implement", "review", "implement", "review"]);
    const atGate = (await store.getRun(runId))!;
    expect(atGate.pr_number).toBe(7);
    expect((await tasks.getTask(SCOPE, "task_card41"))!.status).toBe("in_review");
    // A member message at the ship gate starts a respond step on an idle employee; its `rework` loops the run back.
    const posted = await app.request(`/api/factory/runs/${runId}/messages`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientMessageId: "msg-client-rename-1", body: "Please rename the toggle to SettingsToggle" }),
    });
    expect(posted.status).toBeLessThan(300);
    await waitFor(async () => harness.starts.some((start) => start.kind === "respond"), "the respond step");
    await waitFor(async () => {
      const current = await store.getRun(runId);
      if (current?.status === "waiting_ci") await coordinator.onPrEvent({ repo: "acme/demo", prNumber: 7, action: "checks_completed" });
      return harness.starts.filter((start) => start.kind === "implement").length === 3 && current?.current_stage === "ship";
    }, "the rework to reach the ship gate again");
    // A person merges: the GitHub event ends the run with its outcome and moves the card to Done.
    github.state.merged = true;
    await coordinator.onPrEvent({ repo: "acme/demo", prNumber: 7, action: "merged" });
    await waitFor(async () => (await store.getRun(runId))?.status === "done", "the merge to end the run");
    const finished = (await store.getRun(runId))!;
    expect([finished.outcome, finished.cost_basis, Number(finished.cost_usd)]).toEqual(["merged_clean", "unknown", 0]);
    expect(Number(finished.interventions)).toBeGreaterThanOrEqual(1);
    expect((await tasks.getTask(SCOPE, "task_card41"))!.status).toBe("done");
    await running.localEmployees!.idle();
  }, 60_000);
  it("refuses to start production with local test mode, and refuses local hires without it", async () => {
    const refused = createFactoryWiring();
    const other = new Hono();
    other.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, OWNER); await next(); });
    const startInput = {
      app: other, homePath: remote.home, ownerId: OWNER, store, db, projectTasks: tasks,
      projects: { async getProject() { return { ok: false as const, status: 404, error: { code: "not_found" } }; } },
      taskService: null, chatRepository: null, terminalAgents: null,
      terminalRuntime: { listWorkspaces: async () => [], terminateTab: async () => undefined },
    };
    await expect(createFactoryWiring().start({ ...startInput, env: { NODE_ENV: "production", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" } }))
      .rejects.toThrow(/MATRIX_FACTORY_LOCAL_EMPLOYEES/);
    const services = await refused.start({ ...startInput, env: { NODE_ENV: "production" } });
    try {
      expect(services.env).toMatchObject({ role: "coordinator", localEmployees: null });
      const response = await other.request("/api/factory/employees", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientRequestId: "hire-local-refused", name: "Ada", local: true, accessSource: "own_login", roles: [{ roleId: "engineer" }] }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: { code: "local_mode_refused" } });
    } finally {
      await refused.close();
    }
  });
});
describe("factory env", () => {
  it("refuses local employees on a customer computer and off-slot computers take no part", async () => {
    const { resolveFactoryEnv } = await import("../../../../packages/gateway/src/server/factory-env.js");
    const quiet = () => undefined;
    expect(() => resolveFactoryEnv({ NODE_ENV: "development", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1", MATRIX_HANDLE: "hamed" }, quiet))
      .toThrow(/MATRIX_FACTORY_LOCAL_EMPLOYEES/);
    expect(resolveFactoryEnv({ MATRIX_RUNTIME_SLOT: "laptop-2" }, quiet)).toEqual({ role: "off", reason: "not_primary" });
    expect(resolveFactoryEnv({ MATRIX_PROVISIONING_CLASS: "factory" }, quiet)).toEqual({ role: "off", reason: "runner_unconfigured" });
    expect(resolveFactoryEnv({
      MATRIX_PROVISIONING_CLASS: "factory", MATRIX_RUNTIME_SLOT: "factory-ada-1a2b3c", MATRIX_MACHINE_ID: "m_ada", PLATFORM_INTERNAL_URL: "https://p.test",
      MATRIX_FACTORY_RUNTIME_TOKEN: "t".repeat(32), MATRIX_FACTORY_RELAY_SECRET: "s".repeat(32),
    }, quiet)).toMatchObject({ role: "runner", slot: "factory-ada-1a2b3c" });
  });
});
