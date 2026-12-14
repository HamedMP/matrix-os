// 3h.1 "Ask claude to write the message" (t14m, launch scope; WS-5 drafts, Source control builds the diff): POST
// /api/studio/source-control/commit-message. Faults detected: the draft sees files the commit would not take (or
// misses untracked ones), a diff from outside the project's own repo, a huge diff sent to a model instead of
// too_large, the owner or abort signal not reaching the drafter, and provider text leaking through errors.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioSourceControlCommitMessageResponseSchema, StudioSourceControlDraftAgentResponseSchema } from "@matrix-os/contracts/studio";
import { createStudioSourceControl } from "../../packages/gateway/src/studio-source-control/git-repo.js";
import { createProjectResolver, createStudioSourceControlRoutes, type CommitMessageDrafter } from "../../packages/gateway/src/studio-source-control/routes.js";

const OWNER = { type: "user" as const, id: "owner-1" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-scm-msg-")));
  roots.push(home);
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Owner\n\temail = owner@example.com\n[init]\n\tdefaultBranch = main\n");
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), LC_ALL: "C" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const project = join(home, "projects", "demo", "repo");
  mkdirSync(project, { recursive: true });
  const record = join(home, "system", "projects", "demo");
  mkdirSync(record, { recursive: true });
  writeFileSync(join(record, "config.json"), JSON.stringify({
    id: "proj_demo", name: "demo", slug: "demo", kind: "scratch", localPath: project,
    addedAt: "2026-12-10T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z", ownerScope: OWNER,
  }));
  git(project, "init", "-q", "-b", "main");
  writeFileSync(join(project, "a.ts"), "one\n");
  writeFileSync(join(project, "b.ts"), "two\n");
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "seed");
  return { home, project, git };
}

function app(s: ReturnType<typeof setup>, drafter?: CommitMessageDrafter) {
  const hono = new Hono();
  hono.route("/", createStudioSourceControlRoutes({
    principal: () => ({ userId: "owner-1" }) as never,
    isOwner: () => true,
    flagOn: async () => true,
    resolveProject: createProjectResolver({ homePath: s.home }),
    sourceControl: createStudioSourceControl({ homePath: s.home }),
    listPullRequests: async () => [],
    ...(drafter ? { commitMessageDrafter: drafter } : {}),
  }));
  return hono;
}
const post = (hono: Hono, body: unknown) => hono.request("/api/studio/source-control/commit-message", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

describe("commit message draft route", () => {
  it("drafts from the diff of exactly the files the commit would take, untracked ones included", async () => {
    const s = setup();
    writeFileSync(join(s.project, "a.ts"), "one\nmore\n");
    writeFileSync(join(s.project, "b.ts"), "two changed\n");
    writeFileSync(join(s.project, "new.ts"), "export const NEW = 1;\n");
    const draft = vi.fn(async () => ({ subject: "fix(a): add more", body: "Adds a line." }));
    const response = await post(app(s, { draft }), { slug: "demo", paths: ["a.ts", "new.ts"] });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(StudioSourceControlCommitMessageResponseSchema.parse(await response.json())).toEqual({ subject: "fix(a): add more", body: "Adds a line." });
    const input = (draft.mock.calls[0] as unknown as [{ diff: string; owner: unknown; projectId?: string; signal: AbortSignal }])[0];
    expect(input.owner).toEqual({ type: "personal", ownerId: "owner-1" });
    expect(input.projectId).toBe("proj_demo");
    expect(input.signal).toBeInstanceOf(AbortSignal);
    expect(input.diff).toContain("+more");
    expect(input.diff).toContain("+export const NEW = 1;");
    expect(input.diff).not.toContain("two changed");
  });

  it("drafts from every changed file when no paths are named", async () => {
    const s = setup();
    writeFileSync(join(s.project, "b.ts"), "two changed\n");
    const draft = vi.fn(async () => ({ subject: "fix(b): change", body: "" }));
    expect((await post(app(s, { draft }), { project: s.project })).status).toBe(200);
    expect((draft.mock.calls[0] as unknown as [{ diff: string }])[0].diff).toContain("+two changed");
  });

  it("answers nothing_to_commit, not_a_repository and too_large without calling the drafter", async () => {
    const s = setup();
    const draft = vi.fn(async () => ({ subject: "x", body: "" }));
    const hono = app(s, { draft });
    expect(await (await post(hono, { slug: "demo" })).json()).toEqual({ error: "nothing_to_commit" });
    // Keep Git writing after the diff pipe fills so the collector must stop it at the cap.
    writeFileSync(join(s.project, "big.ts"), "x".repeat(1024 * 1024));
    const big = await post(hono, { slug: "demo" });
    expect([big.status, await big.json()]).toEqual([413, { error: "too_large" }]);
    rmSync(join(s.project, ".git"), { recursive: true, force: true });
    s.git(s.home, "init", "-q", "-b", "main");
    expect((await post(hono, { slug: "demo" })).status).toBe(409);
    expect(draft).not.toHaveBeenCalled();
  });

  it("maps the drafter's codes and answers unavailable without a drafter, never with provider text", async () => {
    const s = setup();
    writeFileSync(join(s.project, "a.ts"), "changed\n");
    expect([(await post(app(s), { slug: "demo" })).status]).toEqual([503]);
    const failing = (code: string) => ({ draft: async () => { throw Object.assign(new Error(`provider said ${code} with secrets`), { code }); } });
    const notReady = await post(app(s, failing("not_ready")), { slug: "demo" });
    expect([notReady.status, await notReady.json()]).toEqual([409, { error: "not_ready" }]);
    const busy = await post(app(s, failing("unavailable")), { slug: "demo" });
    expect([busy.status, await busy.json()]).toEqual([503, { error: "unavailable" }]);
    const odd = await post(app(s, { draft: async () => { throw new Error("raw provider failure"); } }), { slug: "demo" });
    expect([odd.status, await odd.json()]).toEqual([503, { error: "unavailable" }]);
    const bad = await post(app(s, { draft: async () => ({ subject: "y".repeat(200), body: "" }) }), { slug: "demo" });
    expect(bad.status).toBe(503);
  });
});

// t1jb: the button names the owner's actual default ("Ask claude…") and is disabled with a reason when nothing can
// draft. Faults: a label for a route that can't run, a long or odd label shown as-is, a lookup failure leaking.
describe("commit message draft agent route", () => {
  const get = (hono: Hono) => hono.request("/api/studio/source-control/commit-message/agent?slug=demo");
  const draft = async () => ({ subject: "x", body: "" });

  it("names the default route that would draft, or says nothing can", async () => {
    const s = setup();
    const describe = vi.fn(async () => ({ harness: "claude", label: "claude" }));
    const ready = await get(app(s, { draft, describeDefaultRoute: describe }));
    expect(ready.headers.get("cache-control")).toContain("no-store");
    expect(StudioSourceControlDraftAgentResponseSchema.parse(await ready.json())).toEqual({ ready: true, label: "claude", reason: null, harness: "claude" });
    expect(describe).toHaveBeenCalledWith({ owner: { type: "personal", ownerId: "owner-1" }, projectId: "proj_demo", signal: expect.any(AbortSignal) });
    expect(await (await get(app(s, { draft, describeDefaultRoute: async () => null }))).json()).toEqual({ ready: false, label: null, reason: null, harness: null });
  });

  // WS-5 phase B: the lookup says why nothing can draft, so the hint can't drift from it (t1jb).
  it("passes the not-ready reason and harness through, and reads an unknown reason as unavailable", async () => {
    const s = setup();
    const answer = (route: unknown) => get(app(s, { draft, describeDefaultRoute: async () => route as never })).then((response) => response.json());
    expect(await answer({ ready: false, reason: "sign_in", harness: "claude" })).toEqual({ ready: false, label: null, reason: "sign_in", harness: "claude" });
    expect(await answer({ ready: false, reason: "not_funded" })).toEqual({ ready: false, label: null, reason: "not_funded", harness: null });
    expect(await answer({ ready: false, reason: "provider exploded", harness: "../x" })).toEqual({ ready: false, label: null, reason: "unavailable", harness: null });
    expect(await answer({ ready: true, harness: "codex", label: "codex" })).toEqual({ ready: true, label: "codex", reason: null, harness: "codex" });
  });

  it("falls back to Matrix for a drafter without the lookup or an odd label, and answers 503 without a drafter or on failure", async () => {
    const s = setup();
    expect(await (await get(app(s, { draft }))).json()).toEqual({ ready: true, label: "Matrix", reason: null, harness: null });
    expect(await (await get(app(s, { draft, describeDefaultRoute: async () => ({ harness: "x", label: "a".repeat(80) }) }))).json()).toEqual({ ready: true, label: "Matrix", reason: null, harness: "x" });
    expect((await get(app(s))).status).toBe(503);
    const failing = await get(app(s, { draft, describeDefaultRoute: async () => { throw new Error("provider secret"); } }));
    expect([failing.status, await failing.json()]).toEqual([503, { error: "unavailable" }]);
  });
});

