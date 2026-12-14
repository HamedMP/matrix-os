import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { filesChannels } from "@mos/client/host";
import { filesLimits, type FileResult } from "@mos/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vite-plus/test";

import { registerFileHandlers } from "./handlers.ts";
import { createHome } from "./paths.ts";
import type { SenderEvent } from "./sender.ts";
import { createMediaTokens } from "./tokens.ts";

type Listener = (event: SenderEvent, raw: unknown) => Promise<FileResult<unknown>>;

let root: string;
let homeDir: string;
let outside: string;
const listeners = new Map<string, Listener>();
const trashed: string[] = [];
const revealed: string[] = [];
let saveTarget: string | null = null;
const mainFrame = { url: "app://matrix/" };
const trusted: SenderEvent = { senderFrame: mainFrame, sender: { mainFrame } };

const call = async (channel: string, raw: unknown) => {
  const listener = listeners.get(channel);
  if (!listener) throw new Error(`no handler for ${channel}`);
  return listener(trusted, raw);
};
const at = (...parts: string[]) => path.join(homeDir, ...parts);
const names = async (...parts: string[]) => (await readdir(at(...parts))).toSorted();

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mos-ops-"));
  homeDir = path.join(root, "home");
  outside = path.join(root, "outside");
  await mkdir(homeDir);
  await mkdir(outside);
  await writeFile(path.join(outside, "secret.txt"), "secret");
  registerFileHandlers({
    ipc: { handle: (channel, listener) => listeners.set(channel, listener) },
    home: await createHome(homeDir),
    tokens: createMediaTokens(),
    isTrusted: () => true,
    openPath: async () => "",
    platform: "linux",
    trashItem: async (real) => {
      trashed.push(real);
      await rm(real, { recursive: true });
    },
    showItemInFolder: (real) => revealed.push(real),
    chooseSaveTarget: async () => saveTarget,
  });
});

beforeEach(async () => {
  for (const name of await readdir(homeDir)) await rm(at(name), { recursive: true, force: true });
  trashed.length = 0;
  revealed.length = 0;
  await mkdir(at("docs"));
  await writeFile(at("docs", "a.md"), "# A");
  await writeFile(at("b.txt"), "b");
  await symlink(outside, at("escape"));
  await symlink(path.join(outside, "secret.txt"), at("secret-link.txt"));
});

afterAll(() => rm(root, { recursive: true, force: true }));

it("creates files and folders without overwriting", async () => {
  const file = await call(filesChannels.create, { folder: "~/docs", name: "new.md", kind: "file" });
  expect(file.ok && file.value).toMatchObject({ path: "~/docs/new.md", kind: "file", size: 0 });
  expect(await call(filesChannels.create, { folder: "~/docs", name: "a.md", kind: "file" })).toEqual({
    ok: false,
    error: "exists",
  });
  expect(await readFile(at("docs", "a.md"), "utf8")).toBe("# A");
  expect(await call(filesChannels.create, { folder: "~", name: "docs", kind: "folder" })).toEqual({
    ok: false,
    error: "exists",
  });
  for (const name of ["..", ".", "a/b", ""]) {
    expect(await call(filesChannels.create, { folder: "~", name, kind: "file" })).toEqual({
      ok: false,
      error: "invalid",
    });
  }
});

it("never writes outside home, even through a symlinked folder", async () => {
  expect(await call(filesChannels.create, { folder: "~/escape", name: "x.txt", kind: "file" })).toEqual({
    ok: false,
    error: "not-allowed",
  });
  expect(await call(filesChannels.create, { folder: "~/../outside", name: "x", kind: "file" })).toEqual({
    ok: false,
    error: "not-allowed",
  });
  expect(await call(filesChannels.rename, { path: "~/escape/secret.txt", name: "x.txt" })).toEqual({
    ok: false,
    error: "not-allowed",
  });
  const into = await call(filesChannels.transfer, { paths: ["~/b.txt"], folder: "~/escape", mode: "move" });
  expect(into).toEqual({ ok: false, error: "not-allowed" });
  const upload = await call(filesChannels.upload, { folder: "~/escape", name: "u.txt", bytes: new Uint8Array([1]) });
  expect(upload).toEqual({ ok: false, error: "not-allowed" });
  expect(await readdir(outside)).toEqual(["secret.txt"]);
  expect(await call(filesChannels.trash, { paths: ["~"] })).toEqual({ ok: false, error: "not-allowed" });
});

it("renames without replacing an existing entry", async () => {
  await writeFile(at("docs", "taken.md"), "keep");
  expect(await call(filesChannels.rename, { path: "~/docs/a.md", name: "taken.md" })).toEqual({
    ok: false,
    error: "exists",
  });
  expect(await readFile(at("docs", "taken.md"), "utf8")).toBe("keep");
  expect(await call(filesChannels.rename, { path: "~/docs", name: "b.txt" })).toEqual({ ok: false, error: "exists" });
  const renamed = await call(filesChannels.rename, { path: "~/docs/a.md", name: "notes.md" });
  expect(renamed.ok && renamed.value).toMatchObject({ path: "~/docs/notes.md", name: "notes.md" });
  expect(await names("docs")).toEqual(["notes.md", "taken.md"]);
});

it("trashes the link itself, never its target", async () => {
  expect(await call(filesChannels.trash, { paths: ["~/secret-link.txt", "~/docs"] })).toEqual({
    ok: true,
    value: { trashed: 2 },
  });
  expect(trashed).toEqual([at("secret-link.txt"), at("docs")]);
  expect(await readFile(path.join(outside, "secret.txt"), "utf8")).toBe("secret");
  expect(await call(filesChannels.trash, { paths: ["~/missing.txt"] })).toEqual({ ok: false, error: "not-found" });
});

it("copies and moves with keep-both names and refuses folder loops", async () => {
  const copied = await call(filesChannels.transfer, { paths: ["~/b.txt"], folder: "~/docs", mode: "copy" });
  expect(copied.ok && copied.value).toMatchObject({ entries: [{ path: "~/docs/b.txt" }] });
  const again = await call(filesChannels.transfer, { paths: ["~/b.txt"], folder: "~/docs", mode: "move" });
  expect(again.ok && again.value).toMatchObject({ entries: [{ path: "~/docs/b 2.txt" }] });
  expect(await names("docs")).toEqual(["a.md", "b 2.txt", "b.txt"]);
  expect(await call(filesChannels.transfer, { paths: ["~/docs"], folder: "~/docs", mode: "move" })).toEqual({
    ok: false,
    error: "invalid",
  });
  const link = await call(filesChannels.transfer, { paths: ["~/secret-link.txt"], folder: "~/docs", mode: "copy" });
  expect(link.ok).toBe(true);
  expect(await readlink(at("docs", "secret-link.txt"))).toBe(path.join(outside, "secret.txt"));
});

it("duplicates beside the original", async () => {
  const first = await call(filesChannels.duplicate, { path: "~/docs/a.md" });
  const second = await call(filesChannels.duplicate, { path: "~/docs/a.md" });
  const folder = await call(filesChannels.duplicate, { path: "~/docs" });
  expect([first, second, folder].map((result) => result.ok && Reflect.get(Object(result.value), "path"))).toEqual([
    "~/docs/a copy.md",
    "~/docs/a copy 2.md",
    "~/docs copy",
  ]);
  expect(await names("docs copy")).toEqual(["a copy 2.md", "a copy.md", "a.md"]);
});

it("uploads bytes under a free name and caps the size", async () => {
  const bytes = new TextEncoder().encode("hello");
  const one = await call(filesChannels.upload, { folder: "~", name: "b.txt", bytes });
  expect(one.ok && one.value).toMatchObject({ path: "~/b 2.txt", size: 5 });
  expect(await readFile(at("b.txt"), "utf8")).toBe("b");
  const huge = { folder: "~", name: "huge.bin", bytes: new Uint8Array(filesLimits.uploadBytes + 1) };
  expect(await call(filesChannels.upload, huge)).toEqual({ ok: false, error: "invalid" });
  expect(await call(filesChannels.upload, { folder: "~", name: "x", bytes: "text" })).toEqual({
    ok: false,
    error: "invalid",
  });
});

it("downloads only to a place the person chose and never follows links out of home", async () => {
  saveTarget = null;
  expect(await call(filesChannels.download, { path: "~/b.txt" })).toEqual({ ok: true, value: { saved: false } });
  saveTarget = path.join(outside, "saved.txt");
  expect(await call(filesChannels.download, { path: "~/b.txt" })).toEqual({ ok: true, value: { saved: true } });
  expect(await readFile(saveTarget, "utf8")).toBe("b");
  expect(await call(filesChannels.download, { path: "~/secret-link.txt" })).toEqual({
    ok: false,
    error: "not-allowed",
  });
});

it("reveals entries and refuses requests for other computers", async () => {
  expect(await call(filesChannels.reveal, { path: "~/docs/a.md" })).toEqual({ ok: true, value: { opened: true } });
  expect(revealed).toEqual([at("docs", "a.md")]);
  const remote = { computerId: "cmp_build-server", folder: "~", name: "x", kind: "file" };
  expect(await call(filesChannels.create, remote)).toEqual({ ok: false, error: "unavailable" });
  expect((await lstat(at("docs"))).isDirectory()).toBe(true);
});
