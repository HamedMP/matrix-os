import { collectReviewBatches, reviewBatchReference, verifiedBatchCitation, whitespaceBatchReceipt } from "../../packages/gateway/src/slack/review-batches.js";
import { Hono } from "hono";
import { createHash } from "node:crypto";
import { createIntegrationReadCallRoutes } from "../../packages/gateway/src/integrations/read-call.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { requireRequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { describe, expect, it, vi } from "vitest";
import { SLACK_PR_REVIEW_FILES_PER_PAGE } from "@matrix-os/contracts";
import { createBotIntegrationClient, createLocalIntegrationTransport, type BotIntegrationClient, type BotIntegrationTransport } from "../../packages/gateway/src/bots/integration-client.js";
import { reviewCitesPatch, reviewedPatchResult } from "../../packages/gateway/src/slack/agent-route-jobs.js";
import { mentionsPullReview, parsePilotSlackReviewRequest, parseSlackReviewRequest, readRoutedReviewPatch } from "../../packages/gateway/src/slack/review-patch.js";

const head = "a".repeat(40);
const base = "b".repeat(40);
const repo = { id: 328, full_name: "test/sample", private: true };
const pull = {
  number: 6, changed_files: 1, additions: 1, deletions: 1,
  head: { sha: head, repo }, base: { sha: base, repo }
};
const file = {
  filename: "docs/sample.md", status: "modified", additions: 1, deletions: 1, changes: 2,
  contents_url: 'https://api.github.com/repos/test/sample/contents/docs/sample.md?ref=' + head,
  patch: "@@ -1 +1 @@\n-before\n+after"
};
const scope = { repositoryId: "328", fullName: "test/sample", connectionId: "account-test" };
const url = "https://github.com/test/sample/pull/6";
const text = 'Please review <' + url + '> at ' + head;
const req = { pullNumber: 6, expectedHead: head };

function harness(responses: unknown[], current = async () => true) {
  const transport = vi.fn<BotIntegrationTransport>(async (_, request) => Response.json(request.path === "/"
    ? [{ id: scope.connectionId, service: "github", status: "active", account_label: "dev" }]
    : { data: responses.shift() }));
  const run = (onFile?: (file: { filename: string; patch: string }) => Promise<void>) => readRoutedReviewPatch({
    client: createBotIntegrationClient(transport), ownerId: "owner", scope, request: req,
    current, signal: AbortSignal.timeout(5000), ...(onFile ? { onFile } : {}),
  });
  return { transport, run };
}

it("accepts a single exact-repository review request and optional full head", () => {
  expect(parseSlackReviewRequest(text, scope.fullName)).toEqual(req);
  expect(parseSlackReviewRequest("Please review <" + url + "|the prepared PR>", scope.fullName)).toEqual({ pullNumber: 6 });
  expect(parseSlackReviewRequest("Please review <" + url + "|https://github.com/other/repo/pull/1>", scope.fullName)).toBeNull();
  expect(mentionsPullReview("The review is complete: " + url)).toBe(false);
  expect(parseSlackReviewRequest("<@U123> could you please review " + url, scope.fullName)).toEqual({ pullNumber: 6 });
  expect(parseSlackReviewRequest('Please review ' + url, scope.fullName)).toEqual({ pullNumber: 6 });
  for (const message of ['See ' + url, text.replace('test/sample', 'other/sample'), text + ' ' + url,
  text.replace('/6>', '/6?next=else>'), text.replace('github.com', 'github.com.evil.tld'), text.replace('/6>', '/6/files>')]) {
    expect(parseSlackReviewRequest(message, scope.fullName)).toBeNull();
  }
});

it.each([
  "<@S123> Could someone review <" + url + "|#6>?",
  "*<!subteam^S123> Could someone plz review <" + url + "|#6>: the checks passed.*",
  "Hey <@U123>, I fixed the refresh issue. The checks passed. Could you take another look at <" + url + "|PR #6>?",
  "The checks passed. Could someone review <" + url + "|#6>?",
  "<!subteam^S123|@reviewers> plz review: <" + url + "|PR #6> / <https://linear.app/example/issue/ENG-6|context>",
  "<@U123> <@U456> please review this PR: <" + url + ">",
  "This PR needs review: <" + url + ">",
  "<" + url + "|#6> needs a review.",
  "<@S123> <" + url + "|#6> needs review.",
])("recognizes a direct pilot request with one approved PR in %s", message => {
  expect(parsePilotSlackReviewRequest(message, scope.fullName)).toEqual({ pullNumber: 6 });
});

const multiplePageFiles = Array.from({ length: SLACK_PR_REVIEW_FILES_PER_PAGE + 1 }, (_, index) => {
  const filename = `docs/sample-${index}.md`;
  return {
    ...file, filename, patch: file.patch + "-" + index,
    contents_url: "https://api.github.com/repos/test/sample/contents/" + filename + "?ref=" + head,
  };
});
const firstPage = multiplePageFiles.slice(0, SLACK_PR_REVIEW_FILES_PER_PAGE);
const lastPage = multiplePageFiles.slice(SLACK_PR_REVIEW_FILES_PER_PAGE);
const multiplePagePull = {
  ...pull, changed_files: multiplePageFiles.length, additions: multiplePageFiles.length, deletions: multiplePageFiles.length,
};

it("collects every verified patch across GitHub pages for a review above the old 50-file cap", async () => {
  const { transport, run } = harness([multiplePagePull, firstPage, lastPage, multiplePagePull]);
  const files = multiplePageFiles.map(({ filename, patch }) => ({ filename, patch }));
  await expect(run()).resolves.toMatchObject({
    head, base, url, files, digest: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
  });
  expect(transport.mock.calls.map(([, r]) => [r.body?.action, (r.body?.params as { page?: number } | undefined)?.page]))
    .toEqual([[undefined, undefined], ["get_pr", undefined], ["list_pr_files", 1], ["list_pr_files", 2], ["get_pr", undefined]]);
});

it("stages each verified file in order before requesting more and retains only source proof", async () => {
  const { transport, run } = harness([multiplePagePull, firstPage, lastPage, multiplePagePull]);
  const files = multiplePageFiles.map(({ filename, patch }) => ({ filename, patch }));
  const staged: typeof files = [];
  let stagedBeforeSecondPage: typeof files | undefined;
  const source = transport.getMockImplementation()!;
  transport.mockImplementation(async (ownerId, request) => {
    const page = (request.body?.params as { page?: number } | undefined)?.page;
    if (page === 2) stagedBeforeSecondPage = staged.slice();
    return source(ownerId, request);
  });
  const result = await run(async entry => {
    await new Promise<void>(resolve => setImmediate(resolve));
    staged.push(entry);
  });
  expect(staged).toEqual(files);
  expect(stagedBeforeSecondPage).toEqual(files.slice(0, SLACK_PR_REVIEW_FILES_PER_PAGE));
  expect(result).toEqual({
    repositoryId: scope.repositoryId, head, base, url, files: [],
    digest: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
  });
});

it("withholds complete source proof if the final GitHub metadata drifts after verified files were staged", async () => {
  const drifted = { ...multiplePagePull, base: { sha: "c".repeat(40), repo } };
  const { run } = harness([multiplePagePull, firstPage, lastPage, drifted]);
  const stage = vi.fn(async () => undefined);
  await expect(run(stage)).rejects.toThrow("A complete patch");
  expect(stage).toHaveBeenCalledTimes(multiplePageFiles.length);
});

it("reads an aggregate and a complete individual file larger than one model reference across GitHub pages", async () => {
  const largeFile = { ...lastPage[0]!, patch: lastPage[0]!.patch + "変".repeat(51 * 1024) };
  const { transport, run } = harness([multiplePagePull, firstPage, [largeFile], multiplePagePull]);
  const files = [...firstPage, largeFile].map(({ filename, patch }) => ({ filename, patch }));
  await expect(run()).resolves.toMatchObject({
    files, head, base, digest: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
  });
  expect(transport.mock.calls.map(([, r]) => r.body?.action))
    .toEqual([undefined, "get_pr", "list_pr_files", "list_pr_files", "get_pr"]);
});

it.each([
  ["a duplicate across pages", [firstPage[0]]],
  ["a missing final page", []],
  ["a truncated hunk on the final page", [{ ...lastPage[0], patch: "@@ -1,2 +1,2 @@\n-before\n+after" }]],
  ["an unpinned file on the final page", [{ ...lastPage[0]!, contents_url: lastPage[0]!.contents_url.replace(head, base) }]],
])("refuses a complete review for %s", async (_, finalPage) => {
  const { transport, run } = harness([multiplePagePull, firstPage, finalPage, multiplePagePull]);
  await expect(run()).rejects.toThrow("A complete patch");
  expect(transport.mock.calls.map(([, r]) => r.body?.action))
    .toEqual([undefined, "get_pr", "list_pr_files", "list_pr_files"]);
});

it("does not request page two when authority is revoked after the first page", async () => {
  let allowed = true;
  const { transport, run } = harness([multiplePagePull, firstPage, lastPage, multiplePagePull], async () => allowed);
  const receive = transport.getMockImplementation()!;
  transport.mockImplementation(async (ownerId, request) => {
    const response = await receive(ownerId, request);
    if (request.body?.action === "list_pr_files") allowed = false;
    return response;
  });
  await expect(run()).rejects.toThrow("A complete patch");
  expect(transport.mock.calls.map(([, r]) => r.body?.action)).toEqual([undefined, "get_pr", "list_pr_files"]);
});

it("refuses to promise coverage when GitHub documents fewer available files than the PR declares", async () => {
  const { transport, run } = harness([{ ...pull, changed_files: 3001 }]);
  await expect(run()).rejects.toMatchObject({ reason: "provider_file_coverage" });
  expect(transport.mock.calls.map(([, r]) => r.body?.action)).toEqual([undefined, "get_pr"]);
});

it("refuses an oversized normalized UTF-8 provider page even after its transport admits it", async () => {
  const patch = "@@ -1 +1 @@\n-before\n+" + "新".repeat(Math.floor(256 * 1024 / 6));
  const files = ["first", "second"].map(name => ({
    ...file, filename: "docs/" + name + ".md", patch,
    contents_url: "https://api.github.com/repos/test/sample/contents/docs/" + name + ".md?ref=" + head,
  }));
  const inventory = async () => [{ connectionId: scope.connectionId, service: "github", label: "dev" }];
  const call = vi.fn<BotIntegrationClient["call"]>(async (_ownerId, input) => ({ data: input.action === "get_pr"
    ? { ...pull, changed_files: 2, additions: 2, deletions: 2 } : files }));
  await expect(readRoutedReviewPatch({
    client: { inventory, call }, ownerId: "owner", scope, request: req, signal: AbortSignal.timeout(5_000),
    current: async () => true,
  })).rejects.toThrow("A complete patch");
  expect(call.mock.calls.map(([, input]) => input.action)).toEqual(["get_pr", "list_pr_files"]);
});

it("recognizes a pinned pilot request while keeping the existing mapped-channel parser strict", () => {
  const message = "Could someone review <" + url + "|#6> at " + head + "? <https://linear.app/example/issue/ENG-6|context>";
  expect(parsePilotSlackReviewRequest(message, scope.fullName)).toEqual(req);
  expect(parseSlackReviewRequest(message, scope.fullName)).toBeNull();
});

it.each([
  "The review is complete: <" + url + ">",
  "Do not review <" + url + ">",
  "Do not review this. Could you take another look at <" + url + ">?",
  "The checks passed. Could you take another look at <" + url + ">? Actually, do not review this yet.",
  "The checks passed. Could you take another look at <https://github.com/other/sample/pull/6>?",
  "The checks passed. Could you take another look at the logs? The PR is <" + url + ">.",
  "> The checks passed. Could you take another look at <" + url + ">?",
  "&gt; The checks passed. Could you take another look at <" + url + ">?",
  "A coworker wrote: “The checks passed. Could you take another look at <" + url + ">?”",
  "A coworker wrote: 'The checks passed. Could you take another look at <" + url + ">?'",
  "```\nThe checks passed. Could you take another look at <" + url + ">?\n```",
  "Could someone review the design document? The implementation is <" + url + ">.",
  "Please review <" + url + "> and <https://github.com/test/sample/pull/7>",
  "Please review <" + url + "> and <https://github.com/other/sample/pull/7>",
  "Please review <" + url + "> and github.com/test/sample/pull/7",
  "Please review <" + url + "> and <https://github.com/test/sample/%70ull/7>",
  "Please review <" + url + "/files>",
  "Please review <" + url + "?revision=bb>",
  "Please review <" + url + "|https://github.com/other/sample/pull/7>",
  "Please review <" + url + "|PR #7>",
  "Please review <https://github.com.evil.example/test/sample/pull/6>",
  "Please review <" + url + "> at " + head + " or " + base,
])("rejects nonrequests or ambiguous pilot targets in %s", message => {
  expect(parsePilotSlackReviewRequest(message, scope.fullName)).toBeNull();
});

it("reads the actual full patch on the selected general integration account at the exact tested head", async () => {
  const { transport, run } = harness([pull, [file], pull]);
  const result = await run();
  expect(result).toMatchObject({ head, base, url, files: [{ filename: file.filename, patch: file.patch }], digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(transport.mock.calls.map(([actor, r]) => [actor, r.path, r.body?.action])).toEqual([
    ["owner", "/", undefined], ["owner", "/read-call", "get_pr"], ["owner", "/read-call", "list_pr_files"], ["owner", "/read-call", "get_pr"]]);
  expect(transport.mock.calls.slice(1).every(([, r]) => r.body?.connectionId === scope.connectionId && r.readScope)).toBe(true);
});

const removedFile = {
  filename: "docs/obsolete.md", status: "removed", additions: 0, deletions: 2, changes: 2,
  contents_url: `https://api.github.com/repos/test/sample/contents/docs%2Fobsolete.md?ref=${base}`,
  patch: "@@ -1,2 +0,0 @@\n-old title\n-old text",
};
const renamedFile = {
  filename: "docs/current.md", previous_filename: file.filename, status: "renamed", additions: 1, deletions: 1, changes: 2,
  contents_url: `https://api.github.com/repos/test/sample/contents/docs%2Fcurrent.md?ref=${head}`,
  patch: "@@ -1,2 +1,2 @@\n Existing title\n-old text\n+new text",
};
const removedPull = { ...pull, additions: 0, deletions: 2 };
const unchangedRename = {
  filename: renamedFile.filename, previous_filename: renamedFile.previous_filename, status: "renamed",
  additions: 0, deletions: 0, changes: 0, contents_url: renamedFile.contents_url,
};

it("grounds a rename-only review in both verified paths at the pinned head", async () => {
  const metadata = { ...pull, additions: 0, deletions: 0 };
  const { run } = harness([metadata, [unchangedRename], metadata]);
  const proof = await run();
  expect(reviewedPatchResult(proof, 'Renamed `docs/sample.md` to `docs/current.md` without text changes.')).toContain(head);
  expect(reviewedPatchResult(proof, 'Renamed `docs/other.md` to `docs/current.md` without text changes.')).toBeNull();
  expect(reviewedPatchResult(proof, 'Renamed `docs/current.md` without text changes.')).toBeNull();
});

it("includes a verified unchanged rename alongside every textual patch in the exact-head proof", async () => {
  const changedFile = { ...file, filename: "src/code.ts", contents_url: file.contents_url.replace(file.filename, "src/code.ts") };
  const metadata = { ...pull, changed_files: 2 };
  const { run } = harness([metadata, [unchangedRename, changedFile], metadata]);
  const files = [
    { filename: unchangedRename.filename, patch: "", previousFilename: unchangedRename.previous_filename },
    { filename: changedFile.filename, patch: changedFile.patch },
  ];
  const stage = vi.fn(async () => undefined);
  await expect(run(stage)).resolves.toEqual({
    repositoryId: scope.repositoryId, head, base, url, files: [],
    digest: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
  });
  expect(stage.mock.calls).toEqual(files.map(entry => [entry]));
});

it.each([
  ["deleted", removedFile, removedPull],
  ["renamed", renamedFile, pull],
] as const)("preserves the complete patch and source proof for a %s file", async (_, changedFile, metadata) => {
  const { run } = harness([metadata, [changedFile], metadata]);
  const files = [{ filename: changedFile.filename, patch: changedFile.patch }];
  await expect(run()).resolves.toEqual({
    repositoryId: scope.repositoryId, head, base, url, files,
    digest: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
  });
});

it.each([
  ["deleted file pinned to the head", { ...removedFile, contents_url: removedFile.contents_url.replace(base, head) }, removedPull],
  ["deleted file from another repository", { ...removedFile, contents_url: removedFile.contents_url.replace("test/sample", "other/sample") }, removedPull],
  ["truncated deletion", { ...removedFile, patch: "@@ -1,2 +0,0 @@\n-old title" }, removedPull],
  ["deleted file with an addition", { ...file, status: "removed", contents_url: file.contents_url.replace(head, base) }, pull],
  ["renamed file pinned to its previous path", { ...renamedFile, contents_url: file.contents_url }, pull],
  ["renamed file pinned to the base", { ...renamedFile, contents_url: renamedFile.contents_url.replace(head, base) }, pull],
  ["renamed file with no text patch", { ...renamedFile, patch: undefined }, pull],
  ["unchanged rename with no previous path", { ...unchangedRename, previous_filename: undefined }, { ...pull, additions: 0, deletions: 0 }],
  ["unchanged rename to its own path", { ...unchangedRename, previous_filename: unchangedRename.filename }, { ...pull, additions: 0, deletions: 0 }],
  ["unchanged rename with an invalid previous path", { ...unchangedRename, previous_filename: "../sample.md" }, { ...pull, additions: 0, deletions: 0 }],
  ["unchanged rename unpinned from the head", { ...unchangedRename, contents_url: unchangedRename.contents_url.replace(head, base) }, { ...pull, additions: 0, deletions: 0 }],
  ["unchanged rename with inconsistent change count", { ...unchangedRename, changes: 1 }, { ...pull, additions: 0, deletions: 0 }],
  ["unchanged non-rename with no patch", { ...unchangedRename, status: "modified" }, { ...pull, additions: 0, deletions: 0 }],
] as const)("declines a %s before staging model input", async (_, changedFile, metadata) => {
  const { run } = harness([metadata, [changedFile], metadata]);
  const stage = vi.fn(async () => undefined);
  await expect(run(stage)).rejects.toThrow("A complete patch");
  expect(stage).not.toHaveBeenCalled();
});

it.each([
  ["missing patch", [pull, [{ ...file, patch: undefined }]]],
  ["incomplete hunk", [pull, [{ ...file, patch: "@@ -1,2 +1,2 @@\n-before\n+after" }]]],
  ["missing changed file", [{ ...pull, changed_files: 2 }, [file]]],
  ["unproven file head", [pull, [{ ...file, contents_url: file.contents_url.replace(head, base) }]]],
  ["foreign file contents", [pull, [{ ...file, contents_url: file.contents_url.replace("test/sample", "other/sample") }]]],
  ["repository replaced", [{ ...pull, base: { sha: base, repo: { ...repo, id: 22 } } }]],
  ["fork", [{ ...pull, head: { sha: head, repo: { ...repo, full_name: "someone/sample" } } }]],
  ["inconsistent repository visibility", [{ ...pull, head: { sha: head, repo: { ...repo, private: false } } }]],
  ["wrong head", [{ ...pull, head: { sha: base, repo } }]],
  ["retarget during read", [pull, [file], { ...pull, base: { sha: head, repo } }]],
  ["line count changed", [pull, [{ ...file, additions: 2 }]]],
] as const)("declines %s before returning any model input", async (_, responses) => {
  await expect(harness([...responses]).run()).rejects.toThrow();
});

it("rechecks local authority before every external access and stops immediately on revoke", async () => {
  let count = 0;
  const { transport, run } = harness([pull, [file], pull], async () => ++count < 3);
  await expect(run()).rejects.toThrow();
  expect(transport.mock.calls.map(([, r]) => r.body?.action)).toEqual([undefined, "get_pr"]);
});


it("uses the general read-call registry to fetch both pages on the assigned provider account", async () => {
  const account = { id: scope.connectionId, service: "github", account_label: "dev", status: "active", pipedream_account_id: "provider-account" };
  const proxyGet = vi.fn<PipedreamConnectClient["proxyGet"]>(async ({ url, params }) => {
    if (!url.endsWith("/files")) return multiplePagePull;
    if (params?.page === "1") return firstPage;
    if (params?.page === "2") return lastPage;
    throw new Error("Unexpected provider page");
  });
  const db = {
    listConnectedServices: async () => [account], getUserById: async () => ({ pipedream_external_id: "provider-owner" }),
    touchServiceUsage: async () => undefined
  };
  const api = new Hono();
  api.get("/", c => c.json([account]));
  api.route("/", createIntegrationReadCallRoutes({
    db: db as unknown as PlatformDb, pipedream: { proxyGet } as unknown as PipedreamConnectClient,
    resolveUserId: async c => requireRequestPrincipal(c).userId
  }));
  const result = await readRoutedReviewPatch({
    client: createBotIntegrationClient(createLocalIntegrationTransport(api)), ownerId: "user_owner",
    scope, request: req, signal: AbortSignal.timeout(5000), current: async () => true
  });
  expect(result.files).toEqual(multiplePageFiles.map(({ filename, patch }) => ({ filename, patch })));
  const pageSize = String(SLACK_PR_REVIEW_FILES_PER_PAGE);
  expect(proxyGet.mock.calls.map(([request]) => [request.accountId, request.url, request.params])).toEqual([
    ["provider-account", "https://api.github.com/repos/test/sample/pulls/6", undefined],
    ["provider-account", "https://api.github.com/repos/test/sample/pulls/6/files", { page: "1", per_page: pageSize }],
    ["provider-account", "https://api.github.com/repos/test/sample/pulls/6/files", { page: "2", per_page: pageSize }],
    ["provider-account", "https://api.github.com/repos/test/sample/pulls/6", undefined],
  ]);
});

it("accepts an explicitly assigned public repository with the same immutable identity checks", async () => {
  const publicRepo = { ...repo, private: false };
  const publicPull = { ...pull, head: { sha:head, repo:publicRepo }, base:{ sha:base, repo:publicRepo } };
  const {run} = harness([publicPull,[file],publicPull]);
  await expect(run()).resolves.toMatchObject({repositoryId:String(repo.id), head, files:[{filename:file.filename,patch:file.patch}]});
});


it("preserves a complete unified patch including its optional final newline", async () => {
  const patch = file.patch + "\n";
  await expect(harness([pull, [{...file, patch}], pull]).run()).resolves.toMatchObject({ files:[{filename:file.filename,patch}] });
});

it.each([
  ["one-digit values", "1", "2"],
  ["two-character punctuation", ");", "};"],
])("requires exact quoted changed text in a verdict about %s", async (_, before, after) => {
  const patch = `@@ -1,2 +1,2 @@\n idle\n-${before}\n+${after}`;
  const proof = await harness([pull, [{ ...file, patch }], pull]).run();
  const verdict = `Changed ${file.filename} from \`${before}\` to \`${after}\`.`;
  expect(reviewedPatchResult(proof, verdict)).toBe(`${verdict}\n\n[Reviewed pull request](${url}) · \`${head}\``);
  expect(reviewedPatchResult(proof, `Changed ${file.filename} to ${after}.`)).toBeNull();
  expect(reviewedPatchResult(proof, `Changed ${file.filename} to \`x${after}\`.`)).toBeNull();
  expect(reviewedPatchResult(proof, `Quoted unchanged \`idle\` in ${file.filename}.`)).toBeNull();
  expect(reviewedPatchResult(proof, `Changed docs/other.md to \`${after}\`.`)).toBeNull();
});

it("accepts a file-specific verdict quoting part of a long changed line, withholding unrelated quotations", async () => {
  const patch = "@@ -1 +1 @@\n-The old behavior was silent.\n+When workspace access expires, reopen the owner consent flow before retrying the job.";
  const proof = await harness([pull, [{ ...file, patch }], pull]).run();
  expect(reviewedPatchResult(proof, 'docs/sample.md now says "reopen the owner consent flow". This addresses the expired-access case.')).toContain(head);
  expect(reviewedPatchResult(proof, 'docs/sample.md now says "publish all records".')).toBeNull();
});

it("only accepts an unchanged rename batch with both verified paths", async () => {
  const metadata = { ...pull, additions: 0, deletions: 0 };
  const proof = await harness([metadata, [unchangedRename], metadata]).run();
  const verdict = 'Renamed `docs/sample.md` to `docs/current.md` with no text changes.';
  expect(reviewCitesPatch(proof.files, verdict, true)).toBe(true);
  expect(reviewCitesPatch(proof.files, 'Renamed `another/sample.md` to `docs/current.md`.', true)).toBe(false);
  expect(reviewCitesPatch(proof.files, 'The rename creates `docs/current.md`.', true)).toBe(false);
});

it("still requires textual evidence when the PR mixes an unchanged rename and actual edits", async () => {
  const metadata = { ...pull, changed_files: 2 };
  const proof = await harness([metadata, [unchangedRename, file], metadata]).run();
  const renameOnly = 'Renamed `docs/sample.md` to `docs/current.md` with no text changes.';
  expect(reviewedPatchResult(proof, renameOnly)).toBeNull();
  expect(reviewedPatchResult(proof, renameOnly + ' The text in docs/sample.md now says "after".')).toContain(head);
});

it("requires a changed line when a batch has one and allows exact short code quotes", () => {
  const filename = "src/flags.ts";
  const files = [{ filename, patch: "@@ -1,2 +1,2 @@\n this stays the same\n-0\n+1" }];
  expect(reviewCitesPatch(files, 'src/flags.ts now contains "1".', true)).toBe(true);
  expect(reviewCitesPatch(files, 'src/flags.ts looks good because "this stays the same".', true)).toBe(false);
  expect(reviewCitesPatch([{ filename, patch: " this stays the same" }],
    'src/flags.ts continues with "this stays the same".', true)).toBe(true);
});

describe("complete Slack review batches", () => {
  const metadata = {
    url: "https://github.com/example/project/pull/42", repositoryId: "42",
    head: "a".repeat(40), base: "b".repeat(40), digest: "c".repeat(64),
  };

  it("recognizes a whitespace hunk with a GitHub context label", () => {
    expect(whitespaceBatchReceipt([{ filename: "settings.ts", patch: "@@ -1 +1 @@ function configure()\n- \n+  " }]))
      .toBe("Verified whitespace-only patch segment.");
  });

  it("offers textual evidence when unchanged renames appear first", () => {
    const files = Array.from({ length: 4 }, (_, i) => ({ filename: `old${i}.md`, previousFilename: `before${i}.md`, patch: "" }));
    const patchFiles = [...files, { filename: "changed.md", patch: "+new evidence" }];
    const citation = verifiedBatchCitation(patchFiles, "changed.md contains the relevant change [E1].");
    expect(citation).toContain("new evidence");
    expect(verifiedBatchCitation(patchFiles, "old0.md contains the relevant change [E1].")).toBeNull();
  });

  it("retains the one-call path for a small verified diff", async () => {
    const write = vi.fn();
    const collector = collectReviewBatches(write);
    const file = { filename: "src/a.ts", patch: "+changed" };
    await collector.add(file);
    await expect(collector.finish(metadata)).resolves.toEqual({ patch: { ...metadata, files: [file] } });
    expect(write).not.toHaveBeenCalled();
  });

  it("fits the 32K-context worker while preserving the full Unicode and escaped patch", async () => {
    const files = [
      { filename: "src/a.ts", patch: '+const x = "🌐";\n'.repeat(9500) },
      { filename: "src/b.ts", patch: "+second change\n".repeat(1200) },
      { filename: "src/escaped.txt", patch: "+" + "\\".repeat(20_000) + "🌐\n" },
    ];
    const batches: Array<typeof files> = [];
    const collector = collectReviewBatches(async (source, position) => { batches[position] = source; });
    for (const file of files) await collector.add(file);
    expect(batches.length).toBeGreaterThan(0);
    await expect(collector.finish(metadata)).resolves.toMatchObject({ fileCount: files.length });
    expect(batches.length).toBeGreaterThan(1);
    const reconstructed: Record<string, string> = {};
    for (const [index, batch] of batches.entries()) {
      const reference = reviewBatchReference(metadata, batch, index, batches.length);
      // The worker admits 48 KiB on the 32K route. Leave 16 KiB for its trusted envelope.
      expect(Buffer.byteLength(JSON.stringify(reference))).toBeLessThanOrEqual(32 * 1024);
      const payload = JSON.parse(reference.slice(reference.indexOf("\n") + 1));
      expect(payload).toMatchObject({ head: metadata.head, batch: index + 1, count: batches.length });
      for (const file of payload.files) {
        reconstructed[file.filename] = (reconstructed[file.filename] ?? "") + file.patch;
      }
    }
    expect(reconstructed).toEqual(Object.fromEntries(files.map(file => [file.filename, file.patch])));

    const continuedEscape = batches.find(batch => batch.every(file => file.filename === "src/escaped.txt")
      && batch.some(file => file.patch.startsWith("\\")));
    expect(continuedEscape).toBeDefined();
    expect(reviewCitesPatch(continuedEscape!, 'src/escaped.txt contains "' + "\\".repeat(12) + '".', true)).toBe(true);
    expect(reviewCitesPatch([{ filename: "src/escaped.txt", patch: "\\ No newline at end of file" }],
      'src/escaped.txt says "No newline at end of file".', true)).toBe(false);
  });
});
