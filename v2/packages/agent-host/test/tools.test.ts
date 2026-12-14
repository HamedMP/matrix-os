import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { AttachmentId, SendMessage, StartChat } from "../src/chat.ts";
import { Attachments, sniffImage } from "../src/tools/attachments.ts";
import { expandFolder, FolderError, resolveFolder } from "../src/tools/cwd.ts";
import { readDiff } from "../src/tools/diff.ts";
import { searchFiles } from "../src/tools/files.ts";
import { planClaudeSkillDispatch } from "../src/tools/skill-mentions.ts";

const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "mos-tools-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const selection = { harness: "codex", model: "m", effort: null, accountId: "acc_local" };
const start = { computerId: "cmp_local", selection, text: "hi" };

test("messages need text or an image, and paths must be absolute or home-relative", () => {
  const image = AttachmentId.parse("att_1");
  expect(StartChat.safeParse({ ...start, text: "", attachments: [image] }).success).toBe(true);
  expect(StartChat.safeParse({ ...start, text: " ", attachments: [] }).success).toBe(false);
  expect(StartChat.safeParse({ ...start, attachments: Array(9).fill(image) }).success).toBe(false);
  expect(StartChat.safeParse({ ...start, cwd: "relative/path" }).success).toBe(false);
  expect(StartChat.safeParse({ ...start, cwd: "~/code", forkFrom: "ses_parent" }).success).toBe(true);
  expect(SendMessage.safeParse({ sessionId: "ses_a", text: "", attachments: [] }).success).toBe(false);
});

test("folders resolve inside the home folder and must exist", async () => {
  const home = temp();
  mkdirSync(join(home, "code"));
  expect(expandFolder(null, home)).toBe(home);
  expect(expandFolder("~/code/../code", home)).toBe(join(home, "code"));
  await expect(resolveFolder("~/code", home)).resolves.toBe(join(home, "code"));
  await expect(resolveFolder("~/missing", home)).rejects.toBeInstanceOf(FolderError);
  writeFileSync(join(home, "file"), "");
  await expect(resolveFolder(join(home, "file"), home)).rejects.toBeInstanceOf(FolderError);
});

test("an upload is stored privately only when its bytes match its image type", async () => {
  const store = new Attachments(temp());
  expect(sniffImage(png)).toBe("image/png");
  const data = png.toString("base64");
  await expect(store.save({ name: "x.jpg", mimeType: "image/jpeg", data })).rejects.toThrow();
  await expect(
    store.save({ name: "x.png", mimeType: "image/png", data: Buffer.from("<svg/>").toString("base64") }),
  ).rejects.toThrow();
  const saved = await store.save({ name: "x.png", mimeType: "image/png", data });
  expect(statSync(store.path(saved.id)).mode & 0o777).toBe(0o600);
  expect(await store.read(saved.id)).toEqual({ mimeType: "image/png", data });
  await expect(store.meta(AttachmentId.parse("att_missing"))).rejects.toThrow("Unknown attachment.");
});

test("file search ranks names and the diff shows tracked and new files", async () => {
  const repo = temp();
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  run("init", "-q");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "composer.tsx"), "a\n");
  writeFileSync(join(repo, "readme.md"), "one\n");
  run("add", ".");
  run("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "init");
  writeFileSync(join(repo, "readme.md"), "one\ntwo\n");
  writeFileSync(join(repo, "new.txt"), "hello\n");
  const found = await searchFiles(repo, "compo");
  expect(found.entries[0]).toEqual({ path: "src/composer.tsx", kind: "file" });
  const diff = await readDiff(repo);
  if (diff.kind !== "repo") throw new Error("not a repo");
  expect(diff.files).toEqual([
    { path: "readme.md", status: "modified", additions: 1, deletions: 0 },
    { path: "new.txt", status: "untracked", additions: 1, deletions: 0 },
  ]);
  expect(diff.patch).toContain("+hello");
  expect(await readDiff(temp())).toEqual({ kind: "not-repo" });
});

test("a $skill mention becomes the slash command Claude expands", () => {
  const known = (name: string) => name === "review";
  expect(planClaudeSkillDispatch("$review this PR", known)).toEqual({
    leadingText: undefined,
    commandText: "/review this PR",
  });
  expect(planClaudeSkillDispatch("please $review.", known)?.commandText).toBe("/review .");
  expect(planClaudeSkillDispatch("costs $5 and $unknown", known)).toBeUndefined();
});
