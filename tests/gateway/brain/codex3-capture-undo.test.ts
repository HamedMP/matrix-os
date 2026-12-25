import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const path = "Inbox/Original.md";
const moved = "Projects/Renamed.md";
const text = "a capture that can be undone";
let h: BrainHarness;
afterEach(async () => { await h?.close(); });

async function save() {
  h = await createBrainHarness({ watchVault: false });
  const result = await h.request("/captures", { method: "POST", body: JSON.stringify({
    clientCaptureId: randomUUID(), text, target: { kind: "note", path },
  }) });
  expect(result.ok).toBe(true);
  return { saved: await result.json(), vault: h.brain.runtime!.vault };
}

it("undoes the capture from the moved note and can replay that undo", async () => {
  const { saved, vault } = await save();
  await vault.move(path, moved, (await vault.read(path)).etag);
  const undo = () => h.request(`/captures/${saved.id}/undo`, { method: "POST" });
  expect(await (await undo()).json()).toMatchObject({ status: "undone", targetPath: moved });
  expect((await vault.read(moved)).content).not.toContain(text);
  expect(await (await undo()).json()).toMatchObject({ status: "undone", replayed: true });
});

it("keeps the capture saved and returns conflict when its block cannot be verified", async () => {
  const { saved, vault } = await save();
  const note = await vault.read(path);
  await vault.write({ path, content: note.content.replace(/ <!-- capture:[^>]+ -->/, ""), baseEtag: note.etag });
  expect((await h.request(`/captures/${saved.id}/undo`, { method: "POST" })).status).toBe(409);
  expect(await h.db.selectFrom("brain_captures").select("status").where("id", "=", saved.id).executeTakeFirst()).toEqual({ status: "saved" });
  expect((await vault.read(path)).content).toContain(text);
});
