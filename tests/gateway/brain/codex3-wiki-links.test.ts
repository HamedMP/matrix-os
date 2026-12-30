import { afterEach, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

let h: BrainHarness;
afterEach(async () => { await h?.close(); });

async function put(path: string, content: string) {
  const response = await h.request("/notes", { method: "PUT", body: JSON.stringify({ path, content, baseEtag: null }) });
  expect(response.status).toBe(200);
  return response.json();
}

it("links a mention to the selected qualified path when the bare name is ambiguous", async () => {
  h = await createBrainHarness({ watchVault: false });
  await put("Projects/Launch.md", "# Launch");
  await put("Archive/Launch.md", "# Older launch");
  const source = await put("Inbox/Plan.md", "Launch begins at dawn.");
  const linked = await h.request("/notes/link-mentions", { method: "POST", body: JSON.stringify({
    sourcePath: source.path, targetPath: "Projects/Launch.md", baseEtag: source.etag,
  }) });
  expect(await linked.json()).toMatchObject({ linked: 1 });
  expect((await h.brain.runtime!.vault.read(source.path)).content).toBe("[[Projects/Launch]] begins at dawn.");
  const older = await h.request("/notes/backlinks?path=Archive%2FLaunch.md");
  expect(await older.json()).toMatchObject({ linked: [] });
});

it("rewrites a unique title link and reports the ambiguous links that need a decision", async () => {
  h = await createBrainHarness({ watchVault: false });
  const target = await put("Projects/Launch.md", "# Release Plan");
  await put("Archive/Launch.md", "# Older launch");
  await put("Archive/Go Live.md", "# Another project");
  const source = await put("Inbox/Plan.md", "[[Release Plan#goals|the plan]] [[Launch]] [[Projects/Launch]] [[Archive/Launch]]");
  const move = await h.request("/notes/move", { method: "POST", body: JSON.stringify({
    from: target.path, to: "Projects/Go Live.md", baseEtag: target.etag,
  }) });
  expect(await move.json()).toMatchObject({ rewrittenLinks: 2, skippedNotes: [source.path],
    ambiguousLinks: [{ path: source.path, target: "launch" }] });
  expect((await h.brain.runtime!.vault.read(source.path)).content)
    .toBe("[[Projects/Go Live#goals|the plan]] [[Launch]] [[Projects/Go Live]] [[Archive/Launch]]");
});
