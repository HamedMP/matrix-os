import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AppFileReadReplySchema, AppFileVersionsListReplySchema, createAppFilesClient, decodeAppFileBase64,
} from "../../../packages/contracts/src/app-files";
import { createHarness, errorCode, installApp, type AppFileHarness } from "./helpers";

let harness: AppFileHarness | null = null;
afterEach(async () => { await harness?.cleanup(); harness = null; });

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8",
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
}).trim();

async function versionedHome(h: AppFileHarness): Promise<string> {
  await mkdir(join(h.home, "docs"), { recursive: true });
  git(h.home, "init", "-q");
  await writeFile(join(h.home, "docs", "plan.md"), "first\n");
  git(h.home, "add", "docs/plan.md");
  git(h.home, "commit", "-q", "-m", "first");
  await writeFile(join(h.home, "docs", "plan.md"), "second\n");
  git(h.home, "commit", "-q", "-am", "second");
  return git(h.home, "rev-list", "--max-parents=0", "HEAD");
}

describe("WS-9 versions on the app file bridge (WS-10 request)", () => {
  it("lists versions and reads an old one, admitted like files.read", async () => {
    harness = await createHarness();
    const first = await versionedHome(harness);
    const listed = AppFileVersionsListReplySchema.parse(await (await harness.post({ kind: "files.versions.list", path: "docs/plan.md" })).json());
    expect(listed.status === "ok" ? listed.versions.map((version) => version.message) : []).toEqual(["second", "first"]);
    const read = AppFileReadReplySchema.parse(await (await harness.post({ kind: "files.versions.read", path: "docs/plan.md", commit: first })).json());
    expect(new TextDecoder().decode(decodeAppFileBase64(read.contentBase64))).toBe("first\n");
    expect(read.mimeType).toBe("text/markdown");
  });

  it("answers no_history for a home without history", async () => {
    harness = await createHarness();
    await mkdir(join(harness.home, "docs"), { recursive: true });
    await writeFile(join(harness.home, "docs", "plan.md"), "x");
    const listed = AppFileVersionsListReplySchema.parse(await (await harness.post({ kind: "files.versions.list", path: "docs/plan.md" })).json());
    expect(listed).toEqual({ status: "no_history", path: "docs/plan.md" });
  });

  it("refuses an app without the files permission and a bad commit", async () => {
    harness = await createHarness({ install: { permissions: [] } });
    await versionedHome(harness);
    expect(await errorCode(await harness.post({ kind: "files.versions.list", path: "docs/plan.md" }))).toBe("forbidden");
    await installApp(harness.home, { slug: "docs2" });
    expect((await harness.post({ kind: "files.versions.read", path: "docs/plan.md", commit: "HEAD~1" }, "docs2")).status).toBe(400);
    expect(await errorCode(await harness.post({ kind: "files.versions.list", path: "../etc/passwd" }, "docs2"))).toBe("invalid_request");
  });

  it("never serves history from an earlier name that the app may not read (a rename out of system/)", async () => {
    harness = await createHarness();
    await mkdir(join(harness.home, "system"), { recursive: true });
    await mkdir(join(harness.home, "docs"), { recursive: true });
    git(harness.home, "init", "-q");
    await writeFile(join(harness.home, "system", "secret.md"), "protected\n");
    git(harness.home, "add", "system/secret.md");
    git(harness.home, "commit", "-q", "-m", "secret");
    const secretCommit = git(harness.home, "rev-parse", "HEAD");
    git(harness.home, "mv", "system/secret.md", "docs/public.md");
    git(harness.home, "commit", "-q", "-m", "move");
    const listed = AppFileVersionsListReplySchema.parse(await (await harness.post({ kind: "files.versions.list", path: "docs/public.md" })).json());
    expect(listed.status === "ok" ? listed.versions.map((version) => version.commit) : []).not.toContain(secretCommit);
    const read = await harness.post({ kind: "files.versions.read", path: "docs/public.md", commit: secretCommit });
    expect(read.status).not.toBe(200);
  });

  it("is reachable through the MatrixOS.files client", async () => {
    harness = await createHarness();
    const first = await versionedHome(harness);
    const h = harness;
    const client = createAppFilesClient(async (input) => (await h.post(input)).json());
    const listed = await client.versions.list("docs/plan.md", { limit: 1 });
    expect(listed.status === "ok" ? listed.versions.length : -1).toBe(1);
    const content = await client.versions.read("docs/plan.md", first);
    expect(new TextDecoder().decode(content.bytes)).toBe("first\n");
  });
});
