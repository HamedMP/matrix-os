import { describe, expect, it, vi } from "vitest";
import { createStudioSourceControlGateway } from "../../../packages/client/src/studio/source-control-gateway.js";
import { createGatewaySourceControlPort, SourceControlPortError } from "../../../packages/ui/src/source-control/gateway-source-control-port.js";

const PROJECT = "/home/u/projects/demo/repo";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const STATUS = {
  branch: "main", base: "origin/main", ahead: 1, behind: 0, truncated: false, hasRemote: true,
  files: [{ path: "src/a.ts", status: "M", additions: 2, deletions: 1 }],
};

function port(answer: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const request = vi.fn(async (path: string, init?: RequestInit) => answer(path, init));
  return { request, port: createGatewaySourceControlPort({ gateway: createStudioSourceControlGateway(request), project: PROJECT }) };
}

describe("gateway Source control port", () => {
  // Fault: the views show the fixture (or nothing) instead of the project's real git state.
  it("reads status and a diff for the project", async () => {
    const { request, port: p } = port((path) => (path.startsWith("/api/studio/source-control/status")
      ? json(STATUS)
      : json({ path: "src/a.ts", truncated: false, hunks: [{ header: "@@ -1 +1 @@", lines: [{ kind: "add", oldLine: null, newLine: 1, text: "x" }] }] })));
    expect(await p.getStatus()).toMatchObject({ branch: "main", base: "origin/main", ahead: 1, behind: 0, files: STATUS.files, sync: { push: true, pull: true } });
    const urls = () => request.mock.calls.map(([url]) => url);
    expect(urls()).toContain(`/api/studio/source-control/status?project=${encodeURIComponent(PROJECT)}`);
    expect((await p.getDiff("src/a.ts")).hunks[0]!.lines[0]!.text).toBe("x");
    expect(urls()).toContain(`/api/studio/source-control/diff?project=${encodeURIComponent(PROJECT)}&path=src%2Fa.ts`);
  });

  // Fault: committing "these files" commits everything, or push/pull hit the wrong project.
  it("commits the chosen paths and pushes and pulls the project", async () => {
    const { request, port: p } = port((path) => (path.endsWith("/commit") ? json({ commitId: "abc1234" }) : json({ ok: true })));
    expect(await p.commit("Fix", { paths: ["src/a.ts"] })).toEqual({ commitId: "abc1234" });
    await p.push?.();
    await p.pull?.();
    expect(request.mock.calls.map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body))])).toEqual([
      ["/api/studio/source-control/commit", "POST", { project: PROJECT, message: "Fix", paths: ["src/a.ts"] }],
      ["/api/studio/source-control/push", "POST", { project: PROJECT }],
      ["/api/studio/source-control/pull", "POST", { project: PROJECT }],
    ]);
  });

  // Fault: a server error string (path, git output) reaches the screen, or a known failure reads as "try again".
  it("turns known error codes into fixed copy and anything else into a generic failure", async () => {
    const answers = [json({ error: "identity_missing" }, 409), json({ error: "push_rejected" }, 409), json({ error: "/etc/passwd leaked" }, 500), json({ branch: 7 })];
    const { port: p } = port(() => answers.shift()!);
    await expect(p.commit("x")).rejects.toMatchObject({ copy: "Set your Git name and email on this computer first." });
    await expect(p.push!()).rejects.toMatchObject({ copy: "The push was rejected. Pull first, then push again." });
    const unknown = await p.pull!().catch((error: unknown) => error);
    expect(unknown).toBeInstanceOf(SourceControlPortError);
    expect((unknown as SourceControlPortError).copy).toBeNull();
    await expect(p.getStatus()).rejects.toBeInstanceOf(Error);
  });
});

// Fault: a known failure (no Git identity) reads as a bare "try again".
it("shows a port error's fixed copy for a failed action", async () => {
  const { actionFailureCopy } = await import("../../../packages/ui/src/source-control/use-source-control.js");
  expect(actionFailureCopy(new SourceControlPortError("identity_missing"), "fallback")).toBe("Set your Git name and email on this computer first.");
  expect(actionFailureCopy(new SourceControlPortError(null), "fallback")).toBe("fallback");
  expect(actionFailureCopy(new Error("raw server text"), "fallback")).toBe("fallback");
});

it("says whether the repo can push (a remote) and pull (an upstream)", async () => {
  const statuses = [STATUS, { ...STATUS, base: null }, { ...STATUS, base: null, hasRemote: false }];
  const { port: p } = port((path) => (path.includes("/pull-request") ? json({ pullRequest: null, canOpen: false }) : json(statuses.shift()!)));
  expect((await p.getStatus()).sync).toMatchObject({ push: true, pull: true });
  expect((await p.getStatus()).sync).toMatchObject({ push: true, pull: false });
  expect((await p.getStatus()).sync).toMatchObject({ push: false, pull: false });
});

describe("gateway port: pull requests", () => {
  // Fault: the PR row stays empty for a branch with an open PR, or a GitHub hiccup breaks the whole Changes view.
  it("reads the branch's PR with the status, and survives a failed PR read", async () => {
    const pr = { pullRequest: { number: 9, title: "Fix CI", url: "https://github.com/o/r/pull/9" }, canOpen: true };
    const { port: p } = port((path) => (path.includes("/pull-request") ? json(pr) : json(STATUS)));
    expect(await p.getStatus()).toMatchObject({ pullRequest: pr.pullRequest, sync: { push: true, pull: true, pullRequest: true } });
    const { port: q } = port((path) => (path.includes("/pull-request") ? json({ error: "unavailable" }, 503) : json(STATUS)));
    expect(await q.getStatus()).toMatchObject({ files: STATUS.files, pullRequest: null, sync: { pullRequest: false } });
  });

  it("opens a draft PR and names a known failure", async () => {
    const answers = [json({ pullRequest: { number: 7, title: "Fix", url: "https://github.com/o/r/pull/7", draft: true } }), json({ error: "github_unavailable" }, 409)];
    const { request, port: p } = port(() => answers.shift()!);
    expect(await p.createDraftPullRequest!()).toEqual({ number: 7, title: "Fix", url: "https://github.com/o/r/pull/7", draft: true });
    expect(request.mock.calls[0]![0]).toBe("/api/studio/source-control/pull-request");
    expect(JSON.parse(String(request.mock.calls[0]![1]?.body))).toEqual({ project: PROJECT });
    await expect(p.createDraftPullRequest!()).rejects.toMatchObject({ copy: "Sign in to GitHub on this computer first." });
  });

  // 3h.1 "Ask claude to write the message": the draft covers the chosen files and fills subject + body.
  it("asks the gateway for a draft of the chosen files and gives fixed copy when no AI route is ready", async () => {
    const { request, port: p } = port((path) => (path.endsWith("/commit-message")
      ? json({ subject: "fix(a): handle close", body: "Wait for the socket to close." })
      : json(STATUS)));
    const controller = new AbortController();
    expect(await p.suggestCommitMessage?.({ paths: ["src/a.ts"], signal: controller.signal })).toBe("fix(a): handle close\n\nWait for the socket to close.");
    const [path, init] = request.mock.calls.at(-1)!;
    expect([path, init?.method, JSON.parse(String(init?.body))]).toEqual(["/api/studio/source-control/commit-message", "POST", { project: PROJECT, paths: ["src/a.ts"] }]);
    const { port: notReady } = port(() => json({ error: "not_ready" }, 409));
    await expect(notReady.suggestCommitMessage?.()).rejects.toMatchObject({ code: "not_ready", copy: "Set a Matrix AI default in Settings to draft messages." });
    const { port: big } = port(() => json({ error: "too_large" }, 413));
    await expect(big.suggestCommitMessage?.()).rejects.toMatchObject({ code: "too_large", copy: "These changes are too large to draft a message from." });
  });

  it("asks who would draft the message", async () => {
    const { request, port: p } = port(() => json({ ready: true, label: "claude", reason: null, harness: "claude" }));
    expect(await p.getDraftAgent?.()).toEqual({ ready: true, label: "claude", reason: null, harness: "claude" });
    expect(request.mock.calls[0]![0]).toBe(`/api/studio/source-control/commit-message/agent?project=${encodeURIComponent(PROJECT)}`);
  });
});
