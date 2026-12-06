import { expect, it, vi } from "vitest";
import { SLACK_PR_REVIEW_FILES_PER_PAGE, SLACK_PR_REVIEW_MAX_PATCH_BYTES } from "@matrix-os/contracts";
import { createGithubDeveloperReviewClient } from "../../../packages/gateway/src/bots/github-developer-review.js";
import type { GithubDeveloperCommand } from "../../../packages/gateway/src/bots/github-developer-service.js";
import { readRoutedReviewPatch } from "../../../packages/gateway/src/slack/review-patch.js";

const account = { id: 42, login: "owner-dev" };
const repository = { repositoryId: "328", fullName: "owner/review" };
const head = "a".repeat(40);
const base = "b".repeat(40);
const repo = { id: 328, full_name: repository.fullName, private: true, permissions: { pull: true } };
const pull = {
  number: 6, changed_files: 1, additions: 1, deletions: 1,
  head: { sha: head, repo }, base: { sha: base, repo },
};
const file = {
  filename: "docs/sample.md", status: "modified", additions: 1, deletions: 1, changes: 2,
  contents_url: "https://api.github.com/repos/owner/review/contents/docs/sample.md?ref=" + head,
  patch: "@@ -1 +1 @@\n-before\n+after",
};
const connectionId = "github-developer:42";
const getPr = {
  service: "github", action: "get_pr", read: true, connectionId, label: account.login,
  params: { repo: repository.fullName, pullNumber: 6 },
};
const listRepos = { ...getPr, action: "list_repos", params: { page: 1, per_page: 30 } };
const commandPrefix = ["api", "--method", "GET", "--hostname", "github.com"];
const fixtureToken = "gho_owner_review_fixture";
const tokenArgs = ["auth", "token", "--hostname", "github.com", "--user", account.login];
const filesEndpoint = "repositories/328/pulls/6/files?page=1&per_page=" + SLACK_PR_REVIEW_FILES_PER_PAGE;
const secondPageEndpoint = "repositories/328/pulls/6/files?page=2&per_page=" + SLACK_PR_REVIEW_FILES_PER_PAGE;

function harness(responses: Record<string, unknown> = {}) {
  const payloads: Record<string, unknown> = {
    user: account,
    "repositories/328": repo,
    "repositories/328/pulls/6": pull,
    [filesEndpoint]: [file],
    ...responses,
  };
  const status = vi.fn(async () => ({ ready: true, user: account.login }));
  const run = vi.fn<GithubDeveloperCommand>(async (command, args, options) => {
    expect(command).toBe("gh");
    if (args[0] === "auth") {
      expect(args).toEqual(tokenArgs);
      expect(options.env).not.toHaveProperty("GH_TOKEN");
      return { stdout: fixtureToken + "\n", stderr: "" };
    }
    expect(args.slice(0, -1)).toEqual(commandPrefix);
    const endpoint = args.at(-1)!;
    expect(endpoint).toBeOneOf(Object.keys(payloads));
    const payload = payloads[endpoint];
    if (payload instanceof Error) throw payload;
    return { stdout: JSON.stringify(payload), stderr: "" };
  });
  const client = createGithubDeveloperReviewClient({ homePath: "/owner/home", ownerId: "owner", repository, status, run });
  return {
    client, payloads, status, run,
    endpoints: () => run.mock.calls.filter(([, args]) => args[0] === "api").map(([, args]) => args.at(-1)),
  };
}

it("provides a bounded exact-head patch using only the authenticated GitHub Developer GET transport", async () => {
  const { client, endpoints, run, status } = harness();
  await expect(readRoutedReviewPatch({
    client, ownerId: "owner", scope: { ...repository, connectionId }, request: { pullNumber: 6, expectedHead: head },
    current: async () => true, signal: AbortSignal.timeout(5000),
  })).resolves.toMatchObject({ head, base, files: [{ filename: file.filename, patch: file.patch }] });
  expect(endpoints().filter(endpoint => endpoint !== "user")).toEqual([
    "repositories/328/pulls/6", filesEndpoint, "repositories/328/pulls/6",
  ]);
  expect(status).toHaveBeenCalledTimes(1);
  for (const [, args, options] of run.mock.calls) {
    expect(options).toMatchObject({
      cwd: "/owner/home",
      env: { GH_HOST: "github.com", GH_CONFIG_DIR: "/owner/home/.config/gh", GH_PROMPT_DISABLED: "1" },
    });
    const expectedMaxBuffer = args.at(-1) === filesEndpoint ? 256 * 1024 : 64 * 1024;
    expect(options.maxBuffer).toBeLessThanOrEqual(expectedMaxBuffer);
    if (args[0] === "auth") expect(options.env).not.toHaveProperty("GH_TOKEN");
    if (args.at(-1)?.startsWith("repositories/")) expect(options.env.GH_TOKEN).toBe(fixtureToken);
    expect(options.env).not.toHaveProperty("GITHUB_TOKEN");
  }
});

it("reads all 38 files of a large same-head PR without trimming the patch", async () => {
  const modifiedLines = 17;
  const updatedFiles = Array.from({ length: 38 }, (_, fileIndex) => {
    const filename = "src/feature-" + fileIndex + ".ts";
    const width = fileIndex === 0 ? 485 : 86;
    const before = Array.from({ length: modifiedLines }, (_, line) => "-old_" + line + " " + "a".repeat(width));
    const after = Array.from({ length: modifiedLines }, (_, line) => "+new_" + line + " " + "b".repeat(width));
    return {
      ...file, filename, additions: modifiedLines, deletions: modifiedLines, changes: 2 * modifiedLines,
      contents_url: "https://api.github.com/repos/owner/review/contents/" + filename + "?ref=" + head,
      patch: ["@@ -1,17 +1,17 @@", ...before, ...after].join("\n"),
    };
  });
  const updatedPull = { ...pull, changed_files: updatedFiles.length, additions: updatedFiles.length * modifiedLines,
    deletions: updatedFiles.length * modifiedLines };
  const { client, endpoints, run } = harness({
    "repositories/328/pulls/6": updatedPull,
    [filesEndpoint]: updatedFiles,
  });
  const expectedFiles = updatedFiles.map(({ filename, patch }) => ({ filename, patch }));
  const result = await readRoutedReviewPatch({
    client, ownerId: "owner", scope: { ...repository, connectionId }, request: { pullNumber: 6, expectedHead: head },
    current: async () => true, signal: AbortSignal.timeout(5000),
  });
  const patchBytes = Buffer.byteLength(JSON.stringify(expectedFiles));
  expect(patchBytes).toBeGreaterThan(130 * 1024);
  expect(patchBytes).toBeLessThan(SLACK_PR_REVIEW_MAX_PATCH_BYTES);
  expect(result).toMatchObject({ head, base, files: expectedFiles });
  expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(endpoints().filter(endpoint => endpoint !== "user")).toEqual([
    "repositories/328/pulls/6", filesEndpoint, "repositories/328/pulls/6",
  ]);
  expect(run.mock.calls.find(([, args]) => args.at(-1) === filesEndpoint)?.[2].maxBuffer).toBe(256 * 1024);
});

it("passes the next page only to the granted immutable repository under the selected credential", async () => {
  const { client, endpoints, run } = harness({ [secondPageEndpoint]: [file] });
  await expect(client.call("owner", {
    ...getPr, action: "list_pr_files",
    params: { ...getPr.params, page: 2, perPage: SLACK_PR_REVIEW_FILES_PER_PAGE },
  })).resolves.toEqual({ data: [file] });
  expect(endpoints()).toEqual(["user", "user", secondPageEndpoint, "user"]);
  const pageRead = run.mock.calls.find(([, args]) => args.at(-1) === secondPageEndpoint);
  expect(pageRead?.[2]).toMatchObject({ env: { GH_TOKEN: fixtureToken }, maxBuffer: 256 * 1024 });
});

const finerThirdPage = "repositories/328/pulls/6/files?page=3&per_page=25";
const finerFourthPage = "repositories/328/pulls/6/files?page=4&per_page=25";
const multiPageFiles = Array.from({ length: 76 }, (_, index) => {
  const filename = `docs/sample-${index}.md`;
  return { ...file, filename, contents_url: "https://api.github.com/repos/owner/review/contents/" + filename + "?ref=" + head };
});
const multiPagePull = { ...pull, changed_files: multiPageFiles.length, additions: multiPageFiles.length, deletions: multiPageFiles.length };
const overflow = Object.assign(new Error("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });

function widePageHarness(secondPage: unknown, thirdPage: unknown = multiPageFiles.slice(50, 75)) {
  const { client, endpoints } = harness({
    "repositories/328/pulls/6": multiPagePull,
    [filesEndpoint]: multiPageFiles.slice(0, 50), [secondPageEndpoint]: secondPage,
    [finerThirdPage]: thirdPage, [finerFourthPage]: multiPageFiles.slice(75),
  });
  const run = () => readRoutedReviewPatch({
    client, ownerId: "owner", scope: { ...repository, connectionId }, request: { pullNumber: 6, expectedHead: head },
    current: async () => true, signal: AbortSignal.timeout(5000),
  });
  return { run, repositoryCalls: () => endpoints().filter(endpoint => endpoint?.startsWith("repositories/")) };
}

it("splits an explicitly oversized second Developer page without losing or reading the completed prefix again", async () => {
  const { run, repositoryCalls } = widePageHarness(overflow);
  await expect(run()).resolves.toMatchObject({ head, base, files: multiPageFiles.map(({ filename, patch }) => ({ filename, patch })) });
  expect(repositoryCalls()).toEqual([
    "repositories/328/pulls/6", filesEndpoint, secondPageEndpoint, finerThirdPage, finerFourthPage, "repositories/328/pulls/6",
  ]);
});

it("rejects a changed head during the smaller-page retry", async () => {
  const changedPage = multiPageFiles.slice(50, 75).map(entry => ({ ...entry, contents_url: entry.contents_url.replace(head, base) }));
  const { run, repositoryCalls } = widePageHarness(overflow, changedPage);
  await expect(run()).rejects.toThrow("A complete patch");
  expect(repositoryCalls()).toEqual(["repositories/328/pulls/6", filesEndpoint, secondPageEndpoint, finerThirdPage]);
});

it.each([
  new Error("could not reach GitHub"),
  Object.assign(new Error("stderr maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }),
])("does not translate an ordinary file command failure into additional page reads: %s", async error => {
  const { run, repositoryCalls } = widePageHarness(error);
  await expect(run()).rejects.toMatchObject({ code: "unavailable" });
  expect(repositoryCalls()).toEqual(["repositories/328/pulls/6", filesEndpoint, secondPageEndpoint]);
});

it("rejects an oversized provider file response before returning its contents", async () => {
  const { client } = harness({ [filesEndpoint]: "x".repeat(256 * 1024) });
  await expect(client.call("owner", {
    ...getPr, action: "list_pr_files",
    params: { ...getPr.params, page: 1, perPage: SLACK_PR_REVIEW_FILES_PER_PAGE },
  })).rejects.toMatchObject({ code: "unavailable" });
});

it("publishes only the pinned repository in discovery and refuses a changed repository ID", async () => {
  const { client, payloads, endpoints } = harness();
  await expect(client.call("owner", listRepos)).resolves.toEqual({ data: [repo] });
  expect(endpoints()).toEqual(["user", "user", "repositories/328", "user"]);
  payloads["repositories/328"] = { ...repo, id: 999 };
  await expect(client.call("owner", listRepos)).rejects.toMatchObject({ code: "denied" });
});

it("does not discover an unready developer account or leak inventory to another owner", async () => {
  const { client, status, run, payloads } = harness();
  await expect(client.inventory("other")).rejects.toMatchObject({ code: "denied" });
  await expect(client.inventory("owner", AbortSignal.abort())).rejects.toMatchObject({ code: "unavailable" });
  expect(status).not.toHaveBeenCalled();
  status.mockResolvedValueOnce({ ready: false, user: account.login });
  await expect(client.inventory("owner")).resolves.toEqual([]);
  expect(run).not.toHaveBeenCalled();
  payloads.user = { ...account, login: "switched-account" };
  await expect(client.inventory("owner")).resolves.toEqual([]);
});

it("refuses wrong owners, legacy OAuth IDs, mutable scopes, and writes before any provider operation", async () => {
  const { client, run } = harness();
  for (const input of [
    { ...getPr, read: false },
    { ...getPr, service: "other-service" },
    { ...getPr, action: "post_comment" },
    { ...getPr, connectionId: "legacy-oauth" },
    { ...getPr, params: { repo: "other/review", pullNumber: 6 } },
    { ...getPr, params: { repo: "https://github.com/owner/review", pullNumber: 6 } },
    { ...getPr, params: { repo: repository.fullName, pullNumber: 2147483648 } },
    { ...getPr, params: { ...getPr.params, redirect: "https://example.test" } },
    { ...getPr, action: "list_pr_files", params: { ...getPr.params, page: 2, perPage: 10 } },
    { ...getPr, action: "list_pr_files", params: { ...getPr.params, page: 0, perPage: SLACK_PR_REVIEW_FILES_PER_PAGE } },
    { ...getPr, action: "list_pr_files", params: { ...getPr.params, page: 2.5, perPage: SLACK_PR_REVIEW_FILES_PER_PAGE } },
    { ...getPr, action: "list_pr_files", params: { ...getPr.params, page: 61, perPage: SLACK_PR_REVIEW_FILES_PER_PAGE } },
    { ...getPr, action: "list_pr_files", params: { ...getPr.params, page: 1, perPage: 100 } },
  ]) await expect(client.call("owner", input)).rejects.toBeInstanceOf(Error);
  await expect(client.call("other", getPr)).rejects.toMatchObject({ code: "denied" });
  expect(run).not.toHaveBeenCalled();
});

it("checks the active account before accessing repository data and withholds results if it changes at completion", async () => {
  const before = harness({ user: { ...account, id: 43 } });
  await expect(before.client.call("owner", getPr)).rejects.toMatchObject({ code: "denied" });
  expect(before.endpoints()).toEqual(["user"]);
  const after = harness();
  after.run
    .mockResolvedValueOnce({ stdout: JSON.stringify(account), stderr: "" })
    .mockResolvedValueOnce({ stdout: fixtureToken + "\n", stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(account), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(pull), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify({ ...account, id: 43 }), stderr: "" });
  await expect(after.client.call("owner", getPr)).rejects.toMatchObject({ code: "denied" });
  expect(after.endpoints()).toEqual(["user", "user", "repositories/328/pulls/6", "user"]);
});

it("uses the approved credential if the default account switches for the repository request and switches back", async () => {
  const { client, run } = harness();
  const otherPull = { ...pull, head: { ...pull.head, sha: "c".repeat(40) } };
  run.mockImplementation(async (_command, args, options) => {
    if (args[0] === "auth") {
      expect(args).toEqual(tokenArgs);
      expect(options.env).not.toHaveProperty("GH_TOKEN");
      return { stdout: fixtureToken + "\n", stderr: "" };
    }
    if (args.at(-1) === "user") return { stdout: JSON.stringify(account), stderr: "" };
    const data = options.env.GH_TOKEN === fixtureToken ? pull : otherPull;
    return { stdout: JSON.stringify(data), stderr: "" };
  });

  await expect(client.call("owner", getPr)).resolves.toEqual({ data: pull });
  expect(run.mock.calls.map(([, args, { env }]) => [args.at(-1), env.GH_TOKEN])).toEqual([
    ["user", undefined],
    [account.login, undefined],
    ["user", fixtureToken],
    ["repositories/328/pulls/6", fixtureToken],
    ["user", undefined],
  ]);
});

it("denies a different account returned with the pinned credential and rejects malformed credential output", async () => {
  const different = harness();
  different.run
    .mockResolvedValueOnce({ stdout: JSON.stringify(account), stderr: "" })
    .mockResolvedValueOnce({ stdout: fixtureToken + "\n", stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify({ ...account, id: 43 }), stderr: "" });
  await expect(different.client.call("owner", getPr)).rejects.toMatchObject({ code: "denied" });
  expect(different.endpoints()).toEqual(["user", "user"]);

  const malformed = harness();
  malformed.run
    .mockResolvedValueOnce({ stdout: JSON.stringify(account), stderr: "" })
    .mockResolvedValueOnce({ stdout: fixtureToken + "\nextra-line\n", stderr: "" });
  await expect(malformed.client.call("owner", getPr)).rejects.toMatchObject({ code: "unavailable" });
  expect(malformed.endpoints()).toEqual(["user"]);
});

it("returns a bounded generic error for command failures, invalid JSON, oversized output, and cancellation", async () => {
  const { client, run } = harness();
  run.mockRejectedValueOnce(new Error("private credential and checkout path"));
  await expect(client.call("owner", getPr)).rejects.toThrow("Integration request failed: unavailable");
  run.mockResolvedValueOnce({ stdout: "invalid JSON", stderr: "" });
  await expect(client.call("owner", getPr)).rejects.toMatchObject({ code: "unavailable" });
  run.mockResolvedValueOnce({ stdout: JSON.stringify({ ...account, huge: "x".repeat(64 * 1024) }), stderr: "" });
  await expect(client.call("owner", getPr)).rejects.toMatchObject({ code: "unavailable" });
  run.mockClear();
  await expect(client.call("owner", getPr, AbortSignal.abort())).rejects.toMatchObject({ code: "unavailable" });
  expect(run).not.toHaveBeenCalled();
});
