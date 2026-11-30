/**
 * Integrator seams (spec 2730 I1/I2) that the end-to-end loop does not reach:
 * - `matrix factory done|ask|reply|evidence` inside a terminal must pass gateway
 *   auth with the local terminal token, and nothing else under /api/factory may.
 * - The coordinator's GitHub reader: merged vs closed vs open, combined checks,
 *   a deadline on every call, and provider failures mapped to `github_unavailable`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { describe, expect, it } from "vitest";
import { FactoryError } from "@matrix-os/contracts/factory";
import { isLocalTerminalAgentRoute } from "../../../../packages/gateway/src/terminal-agent/local-token.js";
import { createFactoryGithubReader } from "../../../../packages/gateway/src/server/factory-github-reader.js";
import type { FactoryGithubTokens } from "../../../../packages/gateway/src/factory/runner/github-api.js";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../../packages/gateway/src/project-tasks/repository.js";
import { bootstrapFactoryDatabase, type FactoryDatabase } from "../../../../packages/gateway/src/factory/store/database.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { createFactoryWiring } from "../../../../packages/gateway/src/server/factory-services.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../../packages/gateway/src/request-principal.js";

const SHA = "b".repeat(40);
const tokens: FactoryGithubTokens = {
  get: async () => ({ token: "ghs_read", expiresAt: Date.now() + 3_600_000, botLogin: "matrix-factory[bot]" }),
  clear: () => undefined,
};

function github(routes: Record<string, unknown>, calls: Array<{ url: string; signal: boolean }> = []) {
  return (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, signal: init?.signal instanceof AbortSignal });
    for (const [suffix, body] of Object.entries(routes)) {
      if (href.includes(suffix)) return body instanceof Response ? body : Response.json(body);
    }
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
}

describe("factory local CLI routes and the local terminal token", () => {
  // Fault: the agent's `matrix factory done` is refused by gateway auth, so no stage can finish.
  it("admits only the four factory CLI verbs", () => {
    for (const verb of ["done", "ask", "reply", "evidence"]) {
      expect(isLocalTerminalAgentRoute("POST", `/api/factory/local/${verb}`)).toBe(true);
    }
    expect(isLocalTerminalAgentRoute("GET", "/api/factory/local/done")).toBe(false);
    expect(isLocalTerminalAgentRoute("POST", "/api/factory/local/../employees")).toBe(false);
    expect(isLocalTerminalAgentRoute("POST", "/api/factory/employees")).toBe(false);
    expect(isLocalTerminalAgentRoute("POST", "/api/factory/runs/run_abc/commands")).toBe(false);
  });
});

describe("coordinator GitHub reader", () => {
  // Fault: a closed-unmerged PR read as merged (or the reverse) records the wrong outcome.
  it("reads merged, closed and open state and combines the head checks", async () => {
    const calls: Array<{ url: string; signal: boolean }> = [];
    const reader = createFactoryGithubReader({
      tokens, apiBase: "https://api.github.test", log: () => undefined,
      fetchImpl: github({
        "/pulls/1": { state: "closed", merged_at: "2026-11-29T12:00:00Z", head: { sha: SHA } },
        "/pulls/2": { state: "closed", merged_at: null, head: { sha: SHA } },
        "/pulls/3": { state: "open", draft: false, merged_at: null, head: { sha: SHA } },
        "/check-runs": { check_runs: [{ name: "unit", status: "completed", conclusion: "success" }, { name: "lint", status: "completed", conclusion: "failure" }] },
      }, calls),
    });
    expect(await reader.pullRequest("acme/demo", 1)).toMatchObject({ state: "merged", mergedAt: "2026-11-29T12:00:00Z" });
    expect(await reader.pullRequest("acme/demo", 2)).toMatchObject({ state: "closed", mergedAt: null });
    expect(await reader.pullRequest("acme/demo", 3)).toMatchObject({ state: "open", checks: "failure", checksSummary: "Failing checks: lint" });
    expect(await reader.pullRequest("acme/demo", 9)).toBeNull();
    expect(calls.every((call) => call.signal)).toBe(true);
    expect(reader.appLogins).toEqual(["matrix-factory[bot]"]);
  });
  // Faults: the factory login set grew without bound, or once full it ignored a new bot login so that bot's commits counted as rework.
  it("caps factory logins and evicts the oldest learned bot login", async () => {
    let n = 0; const reader = createFactoryGithubReader({ tokens: { get: async () => ({ token: "ghs_read", expiresAt: Date.now() + 3_600_000, botLogin: `bot-${n++}[bot]` }), clear: () => undefined },
      appLogins: Array.from({ length: 20 }, (_, i) => `App-${i}`), apiBase: "https://api.github.test", log: () => undefined, fetchImpl: github({}) });
    for (let i = 0; i < 10; i += 1) await reader.pullRequest("acme/demo", 9);
    expect(reader.appLogins).toEqual([...Array.from({ length: 8 }, (_, i) => `app-${i}`), ...Array.from({ length: 8 }, (_, i) => `bot-${i + 2}[bot]`)]);
  });
  it("reports pending until every check completes, and none without checks", async () => {
    const read = (check_runs: unknown[]) => createFactoryGithubReader({ tokens, apiBase: "https://api.github.test", log: () => undefined,
      fetchImpl: github({ "/pulls/3": { state: "open", merged_at: null, head: { sha: SHA } }, "/check-runs": { check_runs } }) }).pullRequest("acme/demo", 3);
    expect(await read([{ name: "unit", status: "in_progress", conclusion: null }])).toMatchObject({ checks: "pending" });
    expect(await read([])).toMatchObject({ checks: "none" });
  });
  // Faults: CI that reports through commit statuses read as `none`; an unreadable check-runs page plus a green status released as success.
  it("combines commit statuses with check runs", async () => {
    const read = (statuses: unknown[], check_runs: unknown[] = []) => createFactoryGithubReader({ tokens, apiBase: "https://api.github.test", log: () => undefined,
      fetchImpl: github({ "/pulls/3": { state: "open", merged_at: null, head: { sha: SHA } }, "/check-runs": { check_runs }, [`${SHA}/status`]: { statuses } }) }).pullRequest("acme/demo", 3);
    expect(await read([{ context: "ci/build", state: "success" }])).toMatchObject({ checks: "success" });
    expect(await read([{ context: "ci/build", state: "pending" }], [{ name: "unit", status: "completed", conclusion: "success" }])).toMatchObject({ checks: "pending" });
    expect(await read([{ context: "ci/build", state: "error" }, { context: "ci/lint", state: "failure" }])).toMatchObject({ checks: "failure", checksSummary: "Failing checks: ci/build, ci/lint" });
    expect(await read([])).toMatchObject({ checks: "none" });
    expect(await read([{ context: "ci/build", state: "success" }], [{ name: "x".repeat(201), status: "completed", conclusion: "failure" }])).toMatchObject({ checks: "pending" });
  });
  // Fault: a provider 5xx or an invalid repo leaks out as a raw error instead of the stable code.
  it("maps provider failures to github_unavailable and refuses invalid repos", async () => {
    const reader = createFactoryGithubReader({ tokens, apiBase: "https://api.github.test", log: () => undefined, fetchImpl: github({ "/pulls/4": new Response("boom", { status: 502 }) }) });
    await expect(reader.pullRequest("acme/demo", 4)).rejects.toMatchObject({ code: "github_unavailable" });
    await expect(reader.pullRequest("../etc", 4)).rejects.toThrow();
    const error = await reader.pullRequest("acme/demo", 4).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FactoryError);
  });

  // Fault: after the owner saved a different development token, its commits still counted as rework.
  it("re-reads the development token's login when the token changes", async () => {
    let token = "ghp_one";
    const reader = createFactoryGithubReader({
      tokens: { get: async () => ({ token, expiresAt: Date.now() + 3_600_000, botLogin: "dev" }), clear: () => undefined },
      resolveTokenLogin: true, apiBase: "https://api.github.test", log: () => undefined,
      fetchImpl: (async (url: string | URL) => new Response(JSON.stringify(String(url).endsWith("/user") ? { login: `${token}-dev` } : []), { status: 200 })) as typeof fetch,
    });
    await reader.commits("acme/demo", 5);
    expect(reader.appLogins).toEqual(["ghp_one-dev"]);
    token = "ghp_two";
    await reader.commits("acme/demo", 5);
    expect(reader.appLogins).toEqual(["ghp_two-dev"]);
  });

  // Fault: only the first 100 check runs were read, so a red check on page 2 let waiting_ci release as success.
  it("reads every page of checks and never reports success on an incomplete read", async () => {
    const run = (name: string, conclusion = "success") => ({ name, status: "completed", conclusion }), runs = (n: number) => Array.from({ length: n }, (_, i) => run(`u${i}`));
    const read = (total: number, pages: unknown[][]) => createFactoryGithubReader({ tokens, apiBase: "https://api.github.test", log: () => undefined, fetchImpl: (async (url: string | URL) => {
      const href = new URL(String(url)), page = Number(href.searchParams.get("page"));
      return Response.json(href.pathname.endsWith("/pulls/3") ? { state: "open", head: { sha: SHA } } : href.pathname.endsWith("/check-runs") ? { total_count: total, check_runs: pages[page - 1] ?? [] } : { statuses: [] });
    }) as typeof fetch }).pullRequest("acme/demo", 3);
    expect(await read(101, [runs(100), [run("e2e", "failure")]])).toMatchObject({ checks: "failure", checksSummary: "Failing checks: e2e" });
    expect(await read(101, [runs(100), [run("e2e")]])).toMatchObject({ checks: "success" });
    expect(await read(600, Array.from({ length: 5 }, () => runs(100)))).toMatchObject({ checks: "pending" });
  });
  // Faults: only the first page of commits was read, so a person's fixes after commit 100 saved `merged_clean` (an unreadable list read as none);
  // in local test mode the dev token's commits counted as rework, so every run read `merged_rework`.
  it("reads every page of a pull request's commits, refuses an unreadable list, and counts the dev token's login as the factory", async () => {
    const commit = (login: string) => ({ author: { login }, commit: { committer: { date: "2026-11-29T10:00:00Z" } } });
    const reader = (pages: unknown[]) => createFactoryGithubReader({ tokens: { get: async () => ({ token: "ghp_dev", expiresAt: Date.now() + 3_600_000, botLogin: "dev" }), clear: () => undefined },
      resolveTokenLogin: true, apiBase: "https://api.github.test", log: () => undefined, fetchImpl: (async (url: string | URL) => { const href = new URL(String(url));
        return Response.json(href.pathname === "/user" ? { login: "Hamed-Dev" } : pages[Number(href.searchParams.get("page")) - 1] ?? []); }) as typeof fetch });
    const paged = reader([Array.from({ length: 100 }, () => commit("matrix-factory[bot]")), [commit("hamed-dev")]]);
    expect((await paged.commits("acme/demo", 5)).slice(99)).toEqual([{ authorLogin: "matrix-factory[bot]", committedAt: "2026-11-29T10:00:00Z" }, { authorLogin: "hamed-dev", committedAt: "2026-11-29T10:00:00Z" }]);
    expect(paged.appLogins).toEqual(["hamed-dev"]);
    await expect(reader([{ message: "rate limited" }]).commits("acme/demo", 5)).rejects.toMatchObject({ code: "github_unavailable" });
  });
});

describe("coordinator status without platform access", () => {
  // Fault: a main computer that could not fetch its factory secrets reports the factory as available without asking the platform.
  it("answers factory_unavailable outside local test mode when platform access is missing", async () => {
    const db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapProjectTaskDatabase(db as unknown as Kysely<ProjectTaskDatabase>);
    await bootstrapFactoryDatabase(db);
    const home = await mkdtemp(join(tmpdir(), "factory-no-platform-"));
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "user_owner"); await next(); });
    const wiring = createFactoryWiring();
    try {
      await wiring.start({
        app, homePath: home, env: { NODE_ENV: "production" }, ownerId: "user_owner", store: new FactoryRepository(db), db,
        projectTasks: new ProjectTaskRepository(db as unknown as Kysely<ProjectTaskDatabase>),
        projects: { async getProject(slug) { return { ok: true as const, project: { id: slug, slug } }; } },
        taskService: null, chatRepository: null, terminalAgents: null,
        terminalRuntime: { listWorkspaces: async () => [], terminateTab: async () => undefined },
      });
      const status = await app.request("/api/factory/status");
      expect(await status.json()).toMatchObject({ available: false, code: "factory_unavailable", role: "owner" });
    } finally {
      await wiring.close();
      await db.destroy();
      await rm(home, { recursive: true, force: true });
    }
  });
});
