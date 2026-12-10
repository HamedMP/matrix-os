import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The repo store against the gateway's source-control routes (fetch faked at the boundary):
 * which phase a reply puts the panel in, what Commit sends, and that a failed commit keeps the message.
 */
vi.mock("@/platform/client", () => ({ currentBearer: async () => "token", useClient: () => null }));
vi.mock("@/features/terminals/events", () => ({ computerBase: async () => "" }));

const { commitRepo, failureCopy, loadRepo, repoKey, useSourceControl } = await import("./store");

const repo = { computer: "primary", id: "proj_demo", slug: "sc-demo", name: "sc-demo", path: "/h/projects/sc-demo/repo" };
const client = {} as never;
const STATUS = {
  branch: "main", base: "origin/main", ahead: 1, behind: 0, truncated: false, hasRemote: true,
  files: [{ path: "README.md", status: "M", additions: 1, deletions: 0 }, { path: "src/a.ts", status: "U", additions: 9, deletions: 0 }],
};

type Reply = { status: number; body: unknown };
let replies: Record<string, Reply>;
let calls: Array<{ url: string; method: string; body: unknown }>;

beforeEach(() => {
  calls = [];
  replies = {};
  useSourceControl.setState({ repos: {}, diffs: {}, messages: {}, excluded: {}, viewed: {}, selected: {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined });
    const path = url.split("?")[0]!;
    const reply = replies[`${init.method ?? "GET"} ${path}`] ?? { status: 404, body: "404 Not Found" };
    return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("loading a repo", () => {
  it("asks by slug and shows the files", async () => {
    replies["GET /api/studio/source-control/status"] = { status: 200, body: STATUS };
    replies["GET /api/projects/sc-demo/prs"] = { status: 200, body: { prs: [] } };
    await loadRepo(client, repo);
    const entry = useSourceControl.getState().repos[repoKey(repo)]!;
    expect(calls[0]!.url).toBe("/api/studio/source-control/status?slug=sc-demo");
    expect(entry.phase).toBe("ready");
    expect(entry.status?.files.map((file) => file.status)).toEqual(["M", "U"]);
    expect(useSourceControl.getState().selected[repoKey(repo)]).toBe("README.md");
  });

  it("says 'not a git repository' on not_a_repository", async () => {
    replies["GET /api/studio/source-control/status"] = { status: 409, body: { error: "not_a_repository" } };
    await loadRepo(client, repo);
    expect(useSourceControl.getState().repos[repoKey(repo)]!.phase).toBe("not-git");
  });

  it("falls back to code-metadata when the computer has no source-control route", async () => {
    replies["GET /api/projects/sc-demo/code-metadata"] = { status: 200, body: { isGitRepository: true, branch: "fix-ci", clean: false, ahead: 2, behind: 0, hasUpstream: true } };
    await loadRepo(client, repo);
    const entry = useSourceControl.getState().repos[repoKey(repo)]!;
    expect(entry.phase).toBe("needs-update");
    expect(entry.meta?.branch).toBe("fix-ci");
  });

  it("is an error, not 'no changes', when the computer doesn't answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    await loadRepo(client, repo);
    const entry = useSourceControl.getState().repos[repoKey(repo)]!;
    expect(entry.phase).toBe("error");
    expect(entry.error).toBe("unreachable");
  });
});

describe("commit", () => {
  beforeEach(async () => {
    replies["GET /api/studio/source-control/status"] = { status: 200, body: STATUS };
    replies["GET /api/projects/sc-demo/prs"] = { status: 200, body: { prs: [] } };
    await loadRepo(client, repo);
    useSourceControl.getState().setMessage(repoKey(repo), "  docs: note  ");
  });

  it("sends only the switched-on files, then clears the message", async () => {
    replies["POST /api/studio/source-control/commit"] = { status: 200, body: { commitId: "46f1f612ad2a204880aba9124e187bf9a05174a2" } };
    useSourceControl.getState().toggleIncluded(repoKey(repo), "src/a.ts");
    const result = await commitRepo(client, repo);
    expect(result).toEqual({ ok: true, detail: "46f1f61" });
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ slug: "sc-demo", message: "docs: note", paths: ["README.md"] });
    expect(useSourceControl.getState().messages[repoKey(repo)]).toBe("");
  });

  it("keeps a left-out file left out after the commit, so the next Commit can't sweep it in", async () => {
    replies["POST /api/studio/source-control/commit"] = { status: 200, body: { commitId: "46f1f612ad2a204880aba9124e187bf9a05174a2" } };
    useSourceControl.getState().toggleIncluded(repoKey(repo), "src/a.ts");
    await commitRepo(client, repo);
    expect(useSourceControl.getState().excluded[repoKey(repo)]).toEqual(["src/a.ts"]);
  });

  it("omits paths when every file is on", async () => {
    replies["POST /api/studio/source-control/commit"] = { status: 200, body: { commitId: "abcdef1" } };
    await commitRepo(client, repo);
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ slug: "sc-demo", message: "docs: note" });
  });

  it("keeps the message and names the reason when git refuses", async () => {
    replies["POST /api/studio/source-control/commit"] = { status: 409, body: { error: "identity_missing" } };
    const result = await commitRepo(client, repo);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(failureCopy(result.kind, result.code)).toBe("Set your git name and email on this computer first.");
    expect(useSourceControl.getState().messages[repoKey(repo)]).toBe("  docs: note  ");
  });

  it("never sends an empty message", async () => {
    useSourceControl.getState().setMessage(repoKey(repo), "   ");
    const result = await commitRepo(client, repo);
    expect(result.ok).toBe(false);
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });
});
