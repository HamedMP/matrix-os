import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { withOwnerFileMutation } from "../../../packages/gateway/src/owner-file-mutations.js";
import { brainMoveIdentity } from "../../../packages/gateway/src/brain/file-moves.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

let h: BrainHarness;
beforeEach(async () => { h = await createBrainHarness({ watchVault: false }); });
afterEach(async () => { await h.close(); });

async function prepare(from: string, to: string) {
  const identity = brainMoveIdentity(await lstat(join(h.home, "brain", from), { bigint: true }));
  const plan = await h.brain.fileMovesPort!.prepare(OWNER, [{ from: `brain/${from}`, to: `brain/${to}`, identity }]);
  expect(plan.kind).toBe("tracked");
}

it("preserves the live replacement and Trash undo token until a pending move can be proved", async () => {
  const vault = h.brain.runtime!.vault;
  const from = "Inbox/Original.md", to = "Inbox/Moved.md";
  const disk = (path: string) => join(h.home, "brain", path);
  await vault.write({ path: from, content: "previous trashed note", baseEtag: null });
  const undo = await vault.remove(from);
  const capture = await h.brain.capturePort!.capture(OWNER, { clientCaptureId: randomUUID(), text: "tracked",
    channel: "overlay", target: { kind: "note", path: from } });
  await withOwnerFileMutation(h.home, async () => {
    await prepare(from, to);
    await rename(disk(from), disk(to));
    await rename(disk(to), disk("parked.md"));
    await writeFile(disk(to), "owner replacement", { flag: "wx" });
  });
  const edit = { path: to, content: "owner draft", baseEtag: (await vault.read(to)).etag };
  await expect(vault.write(edit)).rejects.toMatchObject({ code: "conflict" });
  await expect(vault.remove(to)).rejects.toMatchObject({ code: "conflict" });
  await expect(vault.restore(undo)).rejects.toMatchObject({ code: "conflict" });
  await expect(lstat(disk(from))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(disk(to), "utf8")).toBe("owner replacement");
  await vault.write({ path: "Projects/Unrelated.md", baseEtag: null, content: "unrelated" });

  await rename(disk(to), disk("replacement.md"));
  await rename(disk("parked.md"), disk(to));
  const moved = await vault.read(to);
  await vault.write({ path: to, content: moved.content + "\nowner draft", baseEtag: moved.etag });
  expect(await h.db.selectFrom("brain_captures").select("target_path").where("id", "=", capture.id).executeTakeFirstOrThrow())
    .toMatchObject({ target_path: to });
  await vault.restore(undo);
  expect((await vault.read(from)).content).toBe("previous trashed note");
  expect((await vault.read("replacement.md")).content).toBe("owner replacement");
});

it("refuses a stale capture before staging recreates its moved folder", async () => {
  const vault = h.brain.runtime!.vault;
  const from = "Inbox/Original", to = "Inbox/Renamed";
  const path = `${from}/Capture.md`;
  const capture = await h.brain.capturePort!.capture(OWNER, { clientCaptureId: randomUUID(), text: "keep me",
    channel: "overlay", target: { kind: "note", path } });
  const editor = await vault.read(path);
  await withOwnerFileMutation(h.home, async () => {
    await prepare(from, to);
    await rename(join(h.home, "brain", from), join(h.home, "brain", to));
  });
  const atOriginal = async () => (await h.db.selectFrom("brain_captures").select("target_path")
    .where("id", "=", capture.id).executeTakeFirstOrThrow()).target_path === path;
  await expect(vault.write({ path, content: "stale append", baseEtag: null }, atOriginal)).rejects.toMatchObject({ code: "conflict" });
  await expect(vault.write({ path, content: "unsaved draft", baseEtag: editor.etag })).rejects.toMatchObject({ code: "conflict", current: null });
  await expect(lstat(join(h.home, "brain", from))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await vault.read(`${to}/Capture.md`)).content).toContain("keep me");
});

it("keeps a missing default folder untouched while its move is ambiguous during an unrelated save", async () => {
  const vault = h.brain.runtime!.vault;
  await h.brain.capturePort!.capture(OWNER, { clientCaptureId: randomUUID(), text: "keep me",
    channel: "overlay", target: { kind: "note", path: "Templates/Capture.md" } });
  const source = join(h.home, "brain", "Templates");
  const renamed = join(h.home, "brain", "Renamed");
  await withOwnerFileMutation(h.home, async () => {
    await prepare("Templates", "Renamed");
    await rename(source, renamed);
    await rename(renamed, join(h.home, "brain", "parked"));
    await mkdir(renamed);
  });
  await vault.write({ path: "Projects/My note.md", baseEtag: null, content: "editable" });
  await expect(lstat(source)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await vault.read("Projects/My note.md")).content).toBe("editable");
});
