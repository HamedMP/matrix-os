import { chmod, mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { filesChannels } from "@mos/client/host";
import { filesLimits, ReadTextResult, type FileResult } from "@mos/contracts";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { registerFileHandlers } from "./handlers.ts";
import { createHome, type Home } from "./paths.ts";
import { isTrustedSender, type SenderEvent } from "./sender.ts";
import { createMediaTokens } from "./tokens.ts";

type Listener = (event: SenderEvent, raw: unknown) => Promise<FileResult<unknown>>;

let root: string;
let home: Home;
const listeners = new Map<string, Listener>();
const opened: string[] = [];
const appUrl = (url: string) => url.startsWith("app://matrix/");
const mainFrame = { url: "app://matrix/" };
const trusted: SenderEvent = { senderFrame: mainFrame, sender: { mainFrame } };

const call = async (channel: string, raw: unknown, event: SenderEvent = trusted) => {
  const listener = listeners.get(channel);
  if (!listener) throw new Error(`no handler for ${channel}`);
  return listener(event, raw);
};

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mos-handlers-"));
  await writeFile(path.join(root, "notes.md"), "# Notes");
  await writeFile(path.join(root, "photo.png"), "png");
  await writeFile(path.join(root, "blob.bin"), Buffer.from([1, 0, 2]));
  await writeFile(path.join(root, "run.sh"), "echo hi");
  await chmod(path.join(root, "run.sh"), 0o755);
  await writeFile(path.join(root, "huge.txt"), "");
  await truncate(path.join(root, "huge.txt"), filesLimits.textBytes + 1);
  home = await createHome(root);
  registerFileHandlers({
    ipc: { handle: (channel, listener) => listeners.set(channel, listener) },
    home,
    tokens: createMediaTokens(),
    isTrusted: (event) => isTrustedSender(event, appUrl),
    openPath: async (real) => {
      opened.push(real);
      return "";
    },
    platform: "linux",
    trashItem: async () => {},
    showItemInFolder: () => {},
    chooseSaveTarget: async () => null,
  });
});

afterAll(() => rm(root, { recursive: true, force: true }));

it("only answers the app's own main frame", async () => {
  const child = { url: "app://matrix/" };
  const subframe: SenderEvent = { senderFrame: child, sender: { mainFrame } };
  const foreign: SenderEvent = { senderFrame: { url: "https://evil.example/" }, sender: { mainFrame: null } };
  const gone: SenderEvent = { senderFrame: null, sender: { mainFrame } };
  for (const event of [subframe, foreign, gone]) {
    expect(await call(filesChannels.list, { path: "~" }, event)).toEqual({ ok: false, error: "not-allowed" });
  }
  expect((await call(filesChannels.list, { path: "~" })).ok).toBe(true);
});

it("validates input with the contract", async () => {
  expect(await call(filesChannels.list, { path: "" })).toEqual({ ok: false, error: "invalid" });
  expect(await call(filesChannels.list, { path: "~/a\0b" })).toEqual({ ok: false, error: "invalid" });
  expect(await call(filesChannels.list, { path: "x".repeat(filesLimits.pathChars + 1) })).toEqual({
    ok: false,
    error: "invalid",
  });
  expect(await call(filesChannels.stat, { path: "~/../etc" })).toEqual({ ok: false, error: "not-allowed" });
});

it("caps text reads and refuses binary files", async () => {
  expect(await call(filesChannels.readText, { path: "~/huge.txt" })).toEqual({ ok: false, error: "too-large" });
  expect(await call(filesChannels.readText, { path: "~/blob.bin" })).toEqual({ ok: false, error: "not-text" });
  const read = await call(filesChannels.readText, { path: "~/notes.md" });
  expect(read.ok && read.value).toMatchObject({ text: "# Notes", entry: { mime: "text/markdown" } });
});

it("writes atomically and refuses stale versions", async () => {
  const read = await call(filesChannels.readText, { path: "~/notes.md" });
  if (!read.ok) throw new Error("read failed");
  const { version } = ReadTextResult.parse(read.value);
  const saved = await call(filesChannels.writeText, { path: "~/notes.md", text: "# Edited", expected: version });
  expect(saved.ok).toBe(true);
  expect(await readFile(path.join(root, "notes.md"), "utf8")).toBe("# Edited");
  const stale = await call(filesChannels.writeText, { path: "~/notes.md", text: "# Lost", expected: version });
  expect(stale).toEqual({ ok: false, error: "conflict" });
  expect(await readFile(path.join(root, "notes.md"), "utf8")).toBe("# Edited");
  expect((await readdir(root)).some((name) => name.endsWith(".mos-tmp"))).toBe(false);
  const binary = await call(filesChannels.writeText, { path: "~/photo.png", text: "x", expected: version });
  expect(binary).toEqual({ ok: false, error: "not-text" });
});

it("issues media URLs only for streamable files", async () => {
  const media = await call(filesChannels.mediaUrl, { path: "~/photo.png" });
  expect(media.ok && media.value).toMatchObject({ url: expect.stringMatching(/^mos-file:\/\/media\/[\w-]{32}\//) });
  expect(await call(filesChannels.mediaUrl, { path: "~/blob.bin" })).toEqual({ ok: false, error: "not-allowed" });
  expect(await call(filesChannels.mediaUrl, { path: "~" })).toEqual({ ok: false, error: "not-a-file" });
});

it("opens documents with the system app but never runs programs", async () => {
  expect(await call(filesChannels.openWithSystem, { path: "~/run.sh" })).toEqual({ ok: false, error: "not-allowed" });
  expect(await call(filesChannels.openWithSystem, { path: "~/notes.md" })).toEqual({
    ok: true,
    value: { opened: true },
  });
  expect(opened).toEqual([path.join(home.real, "notes.md")]);
});
