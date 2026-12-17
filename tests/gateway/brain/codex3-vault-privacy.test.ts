import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

let h: BrainHarness;
afterEach(async () => { await h?.close(); });

async function seed() {
  const complete = vi.fn(async () => "Private [1]");
  h = await createBrainHarness({ watchVault: false, answer: {
    describe: async () => ({ available: true, label: "Test", allowsGoogleData: false }),
    complete,
  } });
  const put = await h.request("/notes", { method: "PUT", body: JSON.stringify({
    path: "Inbox/Private.md", content: "confidential platypus", baseEtag: null,
  }) });
  expect(put.ok).toBe(true);
  const settings = await (await h.request("/settings")).json();
  expect((await h.request("/pause", { method: "POST", body: JSON.stringify({ baseRevision: settings.revision }) })).ok).toBe(true);
  return { complete, etag: (await put.json()).etag };
}

it.each(["remove", "move"] as const)("invalidates a vault %s while paused", async (action) => {
  const { etag } = await seed();
  const vault = h.brain.runtime!.vault;
  if (action === "remove") await vault.remove("Inbox/Private.md");
  else await vault.move("Inbox/Private.md", "Inbox/Moved.md", etag);
  expect(await h.db.selectFrom("brain_items").where("deleted_at", "is", null).where("path", "like", "Inbox/%").select("path").execute()).toEqual([]);
});

it.each(["deleted", "edited"])("does not send an indexed note %s outside Brain", async (change) => {
  const { complete } = await seed();
  const path = join(h.home, "brain/Inbox/Private.md");
  if (change === "deleted") await unlink(path);
  else await writeFile(path, "public");
  const response = await h.request("/ask", { method: "POST", body: JSON.stringify({ question: "platypus" }) });
  expect(await response.json()).toMatchObject({ status: "no_sources", sources: [] });
  expect(complete).not.toHaveBeenCalled();
});
