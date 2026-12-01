import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Kysely } from "kysely";
import type { TerminalRef } from "@matrix-os/contracts";
import type { FactoryRelayMessage, FactoryRelayMessageOf } from "@matrix-os/contracts/factory";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapFactoryDatabase, type FactoryDatabase } from "../../../../packages/gateway/src/factory/store/database.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { createFactoryDeliverDispatcher } from "../../../../packages/gateway/src/factory/relay/dispatch.js";
import { createInMemoryFactoryRelay } from "../../../../packages/gateway/src/factory/relay/in-memory.js";
import { createFactoryGit } from "../../../../packages/gateway/src/factory/runner/git.js";
import { createFactoryGithubApi, createFactoryGithubTokens } from "../../../../packages/gateway/src/factory/runner/github-api.js";
import {
  FACTORY_CALLER_PANE_HEADER, FACTORY_CALLER_SESSION_HEADER, FACTORY_STAGE_TOKEN_HEADER,
} from "../../../../packages/gateway/src/factory/runner/local-routes.js";
import { createFactoryRunner, type FactoryRunner, type FactoryRunnerOptions } from "../../../../packages/gateway/src/factory/runner/runner.js";
import type { FactoryTabStatus, FactoryTerminalPort, FactoryTerminalStartInput } from "../../../../packages/gateway/src/factory/runner/terminal-port.js";
import { createBareRemote } from "./git-fixture.js";
export const ROLE = `---
schema: matrix.role/v1
id: engineer
name: Engineer
workflow: repo_pr
harness: claude
output: commits
---
Build the change.
`;
/** What the fake agent does after its tab starts: cwd is the absolute worktree, stageDir the stage folder. */
export type FakeAgent = (ctx: { cwd: string; stageDir: string; done: () => Promise<{ accepted: boolean; problems: string[] }>; call: (path: string, body: unknown) => Promise<Response> }) => Promise<void>;
/** The zellij session every fake stage tab runs in; each tab's pane id is its start number. */
export const FAKE_SESSION = `matrix-w-${"0".repeat(32)}`;
export interface RunnerFixture {
  runner: FactoryRunner;
  coordinatorEvents: Array<FactoryRelayMessageOf<"stage.event">>;
  starts: Array<FactoryTerminalStartInput & { templateText: string }>; // the template as the tab read it (the stage then removes it)
  sent: Array<{ ref: TerminalRef; text: string }>;
  github: { calls: Array<{ method: string; url: string; body: unknown; signal: boolean }>; existingPull: { number: number; html_url: string } | null };
  remote: Awaited<ReturnType<typeof createBareRemote>>;
  store: FactoryRepository;
  liveTabs: Map<string, { ref: TerminalRef; status: FactoryTabStatus }>;
  setAgent(agent: FakeAgent): void;
  /** Runs inside the next tab start, before the tab exists (shutdown-during-start races). */
  beforeStart: (() => Promise<void>) | null;
  dispatch(message: FactoryRelayMessage): Promise<{ status: number; body?: unknown }>;
  events(stageRunId: string): Array<FactoryRelayMessageOf<"stage.event">["event"]>;
  restart(overrides?: Partial<FactoryRunnerOptions>): Promise<FactoryRunner>;
  destroy(): Promise<void>;
}
export async function createRunnerFixture(overrides: Partial<FactoryRunnerOptions> = {}): Promise<RunnerFixture> {
  const remote = await createBareRemote();
  const db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapFactoryDatabase(db);
  const store = new FactoryRepository(db);
  const relay = createInMemoryFactoryRelay();
  const coordinatorEvents: RunnerFixture["coordinatorEvents"] = [];
  relay.register("primary", createFactoryDeliverDispatcher({
    role: "coordinator",
    handlers: { "stage.event": async (message) => { coordinatorEvents.push(message); return { status: 202 }; } },
  }));
  const starts: RunnerFixture["starts"] = [];
  const sent: RunnerFixture["sent"] = [];
  const liveTabs = new Map<string, { ref: TerminalRef; status: FactoryTabStatus }>();
  let agent: FakeAgent = async () => undefined;
  let tick = 0;
  let runner!: FactoryRunner;
  const terminal: FactoryTerminalPort = {
    async start(input) {
      const hook = fixture.beforeStart; fixture.beforeStart = null; await hook?.();
      starts.push({ ...input, templateText: await readFile(join(remote.home, "agents", "templates", `${input.template}.md`), "utf8") });
      const ref = { workspaceId: "w_main", tabId: `t_${starts.length}` };
      const stageRunId = input.labels.factory_stage_run!;
      const tab = { ref, status: "working" as FactoryTabStatus };
      liveTabs.set(stageRunId, tab);
      const cwd = join(remote.home, input.cwd);
      const stageDir = join(cwd, ".matrix", "factory", stageRunId);
      const pane = String(starts.length);
      const call = async (path: string, body: unknown) => {
        const token = (await readFile(join(stageDir, ".token"), "utf8")).trim();
        return runner.localRoutes().request(`/api/factory/local/${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json", [FACTORY_STAGE_TOKEN_HEADER]: token,
            [FACTORY_CALLER_SESSION_HEADER]: FAKE_SESSION, [FACTORY_CALLER_PANE_HEADER]: pane,
          },
          body: JSON.stringify(body),
        });
      };
      const done = async () => (await call("done", { stageRunId })).json() as Promise<{ accepted: boolean; problems: string[] }>;
      void (async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        await agent({ cwd, stageDir, done, call });
        tab.status = "idle";
      })();
      return { ref, firstMessageSent: true };
    },
    async status(ref) {
      return [...liveTabs.values()].find((tab) => tab.ref.tabId === ref.tabId)?.status ?? "exited";
    },
    async screen() { tick += 1; return `screen ${tick}`; },
    async send(ref, text) { sent.push({ ref, text }); },
    async interrupt() { return undefined; },
    async terminate(ref) {
      for (const [id, tab] of liveTabs) if (tab.ref.tabId === ref.tabId) liveTabs.delete(id);
    },
    async findStageTab(stageRunId) { return liveTabs.get(stageRunId)?.ref; },
    async callerStageRun(caller) {
      if (caller.sessionName !== FAKE_SESSION) return null;
      for (const [stageRunId, tab] of liveTabs) if (tab.ref.tabId === `t_${caller.paneId}`) return stageRunId;
      return null;
    },
  };
  const github: RunnerFixture["github"] = { calls: [], existingPull: null };
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    github.calls.push({ method: init?.method ?? "GET", url: href, body, signal: init?.signal instanceof AbortSignal });
    if (href.includes("/pulls?")) return Response.json(github.existingPull ? [github.existingPull] : []);
    if (href.endsWith("/pulls")) return Response.json({ number: 7, html_url: "https://github.com/acme/demo/pull/7" }, { status: 201 });
    if (href.includes("/comments")) return Response.json({ id: 1 }, { status: 201 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const build = (extra: Partial<FactoryRunnerOptions> = {}) => createFactoryRunner({
    homePath: remote.home, slot: "ada", store, relay: relay.relay("ada"), terminal,
    git: createFactoryGit({ homePath: remote.home, remoteUrl: remote.remoteUrl }),
    github: createFactoryGithubApi({ fetchImpl, apiBase: "https://api.github.test" }),
    tokens: createFactoryGithubTokens({ source: { kind: "dev", token: "ghp_dev" } }),
    usage: null, localMode: true, supportedHarnesses: ["claude", "codex"],
    monitorOptions: { pollMs: 10 }, flushMs: 50,
    ...overrides, ...extra,
  });
  runner = build();
  let unregister = relay.register("ada", createFactoryDeliverDispatcher({ role: "runner", handlers: runner.handlers() }));
  const fixture = {
    beforeStart: null as (() => Promise<void>) | null,
    get runner() { return runner; },
    coordinatorEvents, starts, sent, github, remote, store, liveTabs,
    setAgent(next) { agent = next; },
    dispatch: (message) => relay.relay("primary").send("ada", message),
    events: (stageRunId) => coordinatorEvents.filter((event) => event.stageRunId === stageRunId).sort((a, b) => a.seq - b.seq).map((event) => event.event),
    async restart(extra) {
      await runner.close();
      unregister();
      runner = build(extra);
      unregister = relay.register("ada", createFactoryDeliverDispatcher({ role: "runner", handlers: runner.handlers() }));
      return runner;
    },
    async destroy() {
      await runner.close();
      await db.destroy();
      await remote.destroy();
    },
  } as RunnerFixture;
  return fixture;
}
export function dispatchMessage(overrides: Partial<FactoryRelayMessageOf<"stage.dispatch">> = {}): FactoryRelayMessageOf<"stage.dispatch"> {
  return {
    type: "stage.dispatch",
    stageRunId: "stg_implement001",
    runId: "run_abcdef123456",
    threadId: "thr_abcdef123456",
    employeeId: "emp_abcdef123456",
    factoryId: "matrix-os",
    factoryVersion: 1,
    stageId: "implement",
    stageKind: "implement",
    attempt: 1,
    role: { id: "engineer", version: 1, content: ROLE },
    harness: "claude",
    model: "default",
    accessSource: "own_login",
    repo: "acme/demo",
    baseRef: "main",
    branch: null,
    prNumber: null,
    card: {
      taskId: "task_abc123", key: "MOS-41", title: "Add the settings toggle", description: "Use the toggle.",
      url: null, linearIdentifier: "ENG-600", linearUrl: "https://linear.app/x/issue/ENG-600",
    },
    threadDigest: "",
    prior: null,
    budgets: { maxStageMinutes: 30, maxCostUsd: 10, maxTurns: 2, stallMinutes: 15 },
    options: { pr: { title: "{type}({scope}): {summary}", body: "## Summary\n{summary}\n\nLinear: {linear_url}\nRun: {run_url}", limits: { maxFiles: 50, maxAdditions: 3000 } }, runUrl: "https://app.matrix-os.com/factory/runs/run_abcdef123456" },
    ...overrides,
  };
}
export async function writeResult(stageDir: string, value: unknown): Promise<void> {
  await writeFile(join(stageDir, "result.json"), JSON.stringify(value));
}
export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("waitFor timed out");
}
