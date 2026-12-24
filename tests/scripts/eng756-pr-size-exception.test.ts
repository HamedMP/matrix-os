import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, test } from "vitest";

const source = fileURLToPath(new URL("../../scripts/ci/pr-size-base.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "eng756-size-fixture-"));
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
git("init", "-q");
git("config", "user.name", "CI fixture");
git("config", "user.email", "ci@example.test");
git("config", "commit.gpgsign", "false");
git("commit", "--allow-empty", "-qm", "base");
const base = git("rev-parse", "HEAD");
for (let i = 0; i < 51; i++) writeFileSync(join(root, `file-${i}.txt`), "content\n");
writeFileSync(join(root, "pnpm-lock.yaml"), "fixture\n".repeat(4_000));
git("add", ".");
git("commit", "-qm", "oversized head");
const head = git("rev-parse", "HEAD");
const label = { name: "eng756-area-size-exception" };
const owner = { id: 3755031, type: "User" };
const repo = { id: 1157069949, full_name: "HamedMP/matrix-os" };

writeFileSync(join(root, "gh"), `#!${process.execPath}
const args = process.argv.slice(2);
const endpoint = args.find(arg => arg.startsWith("repos/"));
const fs = require("node:fs");
if (endpoint?.endsWith("/pulls/7")) {
  const afterTimeline = fs.existsSync("timeline-read");
  if (afterTimeline) fs.writeFileSync("final-pull-read", "");
  console.log(afterTimeline && process.env.FINAL_PULL ? process.env.FINAL_PULL : process.env.PULL);
} else if (endpoint?.includes("/issues/7/events?")) {
  fs.writeFileSync("timeline-read", "");
  console.log(fs.existsSync("final-pull-read") && process.env.FINAL_EVENTS ? process.env.FINAL_EVENTS : process.env.EVENTS);
} else if (endpoint?.endsWith("/issues/comments/456")) {
  console.log(process.env.APPROVAL);
} else process.exit(1);
`, { mode: 0o700 });
// Freeze the runner clock without adding a clock override to the policy CLI.
writeFileSync(join(root, "clock.mjs"), `
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [process.env.FIXTURE_NOW])); }
  static now() { return RealDate.parse(process.env.FIXTURE_NOW); }
};
`);

type FixtureResponse = Record<string, unknown>;
interface FixtureOptions {
  grant?: FixtureResponse;
  events?: FixtureResponse;
  pull?: FixtureResponse;
  finalPull?: FixtureResponse;
  env?: Record<string, string>;
  comment?: FixtureResponse;
  approvedPins?: FixtureResponse;
  extra?: FixtureResponse[];
  finalEvents?: FixtureResponse[];
  noPolicy?: boolean;
  duplicate?: boolean;
}

function run({ grant = {}, events = {}, pull = {}, finalPull, env = {}, comment = {}, approvedPins = {}, extra = [],
  finalEvents = [], noPolicy = false, duplicate = false }: FixtureOptions = {}) {
  const output = join(root, "outputs");
  writeFileSync(output, "");
  rmSync(join(root, "timeline-read"), { force: true });
  rmSync(join(root, "final-pull-read"), { force: true });
  const pins = {
    pr: 7, head, base, baseRef: "main", files: 51, additions: 51, labelEventId: 123,
    expiresAt: "2026-12-14T22:59:00Z",
  };
  const approval = { ...pins, approverId: owner.id, approvalCommentId: 456, ...grant };
  const event = { id: 123, event: "labeled", actor: owner, label, created_at: "2026-12-14T19:00:00Z", ...events };
  const live = { number: 7, state: "open", draft: false, labels: [label],
    head: { sha: head, repo }, base: { sha: base, repo, ref: "main" }, ...pull };
  const result = spawnSync(process.execPath, ["--import", join(root, "clock.mjs"), source], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH}`,
      GITHUB_REPOSITORY: repo.full_name, GITHUB_EVENT_NAME: "pull_request",
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(root, "summary"),
      PR_NUMBER: "7", PR_HEAD_SHA: head, REVIEW_BASE_SHA: base,
      ENG756_PR_SIZE_EXCEPTIONS: noPolicy ? "" : JSON.stringify(duplicate ? [approval, approval] : [approval]),
      FIXTURE_NOW: "2026-12-14T20:00:00Z",
      PULL: JSON.stringify(live),
      FINAL_PULL: finalPull ? JSON.stringify({ ...live, ...finalPull }) : "",
      EVENTS: JSON.stringify([[event, ...extra]]),
      FINAL_EVENTS: finalEvents.length ? JSON.stringify([[event, ...finalEvents]]) : "",
      APPROVAL: JSON.stringify({
        id: 456, issue_url: `https://api.github.com/repos/${repo.full_name}/issues/7`, user: owner,
        created_at: "2026-12-14T19:01:00Z", updated_at: "2026-12-14T19:01:00Z",
        body: "ENG-756 PR Size approval\n" + JSON.stringify({ ...pins, ...approvedPins }),
        ...comment,
      }),
      ...env,
    },
  });
  return { ...result, output: readFileSync(output, "utf8") };
}

afterAll(() => rmSync(root, { recursive: true, force: true }));

test("the verified label and exact PR, parent and measured size grant only this head", () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^size_exception=true$/m);
});

test("an oversized area that changes CI controls cannot use the grant", () => {
  try {
    mkdirSync(join(root, ".github"));
    git("mv", "file-0.txt", ".github/control.yml");
    git("commit", "-qm", "change CI control path");
    const changedHead = git("rev-parse", "HEAD");
    const result = run({
      grant: { head: changedHead }, pull: { head: { sha: changedHead, repo } },
      env: { PR_HEAD_SHA: changedHead }, approvedPins: { head: changedHead },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.output, /^size_exception=true$/m);
  } finally {
    git("reset", "--hard", head);
  }
});

for (const [name, options] of [
  ["empty policy", { noPolicy: true }],
  ["another PR", { grant: { pr: 8 } }],
  ["new head", { grant: { head: "f".repeat(40) } }],
  ["new parent", { grant: { base: "f".repeat(40) } }],
  ["retargeted parent", { grant: { baseRef: "other-parent" } }],
  ["too many files", { grant: { files: 50 } }],
  ["too many additions", { grant: { additions: 50 } }],
  ["forged approver", { grant: { approverId: 9 }, events: { actor: { id: 9, type: "User" } } }],
  ["bot", { events: { actor: { id: owner.id, type: "Bot" } } }],
  ["active label missing", { pull: { labels: [] } }],
  ["wrong label event", { grant: { labelEventId: 124 } }],
  ["the existing label and comment after a registry ceiling change", { grant: { files: 500 } }],
  ["a valid label without exact comment contents", { comment: { body: "approved" } }],
  ["edited approval comment", { comment: { updated_at: "2026-12-14T19:02:00Z" } }],
  ["different approval comment author", { comment: { user: { id: 2, type: "User" } } }],
  ["approval comment from a different PR", { comment: { issue_url: `https://api.github.com/repos/${repo.full_name}/issues/8` } }],
  ["duplicate approvals", { duplicate: true }],
  ["later relabel", { extra: [{ id: 124, event: "labeled", label, actor: owner, created_at: "2026-12-14T19:30:00Z" }] }],
  ["later removal", { extra: [{ id: 124, event: "unlabeled", label, actor: owner, created_at: "2026-12-14T19:30:00Z" }] }],
  ["fork", { pull: { head: { sha: head, repo: { id: 7 } } } }],
  ["head change during approval lookup", { finalPull: { head: { sha: base, repo } } }],
  ["base change during approval lookup", { finalPull: { base: { sha: head, repo, ref: "main" } } }],
  ["label removal during approval lookup", { finalPull: { labels: [] } }],
  ["label removed and reapplied before the final decision", { finalEvents: [
    { id: 124, event: "unlabeled", label, actor: owner, created_at: "2026-12-14T19:31:00Z" },
    { id: 125, event: "labeled", label, actor: owner, created_at: "2026-12-14T19:32:00Z" },
  ] }],
  ["expired", { env: { FIXTURE_NOW: "2026-12-14T22:59:00Z" } }],
  ["after program cutoff", { grant: { expiresAt: "2026-12-14T23:00:00Z" } }],
  ["future-dated label", { events: { created_at: "2026-12-14T21:00:00Z" } }],
  ["non-PR event", { env: { GITHUB_EVENT_NAME: "push" } }],
  ["malformed policy", { env: { ENG756_PR_SIZE_EXCEPTIONS: "not JSON" } }],
  ["stale workflow parent", { env: { REVIEW_BASE_SHA: head } }],
  ["stale workflow head", { env: { PR_HEAD_SHA: base } }],
] satisfies [string, FixtureOptions][]) {
  test(`the exception refuses ${name}`, () => {
    assert.doesNotMatch(run(options).output, /^size_exception=true$/m);
  });
}
