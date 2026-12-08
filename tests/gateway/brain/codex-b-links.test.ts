import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rewriteLinks } from "../../../packages/gateway/src/brain/indexer/markdown.js";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Codex review: rename rewrites only links to the moved note (P1-6)", () => {
  it("rewrites bare links and the exact old path, never an explicit path to another folder", () => {
    const content = "[[Launch]] [[Projects/Launch|plan]] [[projects/launch.md#h]] [[Archive/Launch]] [[Archive/Launch|old]] [[Launcher]]";
    expect(rewriteLinks(content, "Projects/Launch.md", "Projects/Go Live.md")).toEqual({
      content: "[[Go Live]] [[Projects/Go Live|plan]] [[Projects/Go Live#h]] [[Archive/Launch]] [[Archive/Launch|old]] [[Launcher]]",
      rewritten: 3,
    });
  });

  it("follows a folder move for explicit paths and leaves bare links alone when the name is unchanged", () => {
    expect(rewriteLinks("[[Launch]] [[Projects/Launch]] [[Archive/Launch]]", "Projects/Launch.md", "Done/Launch.md")).toEqual({
      content: "[[Launch]] [[Done/Launch]] [[Archive/Launch]]", rewritten: 1,
    });
  });

  describe("through the move route", () => {
    let h: BrainHarness;
    beforeEach(async () => { h = await createBrainHarness(); });
    afterEach(async () => { await h.close(); });
    const put = async (path: string, content: string) =>
      (await (await h.request("/notes", { method: "PUT", body: json({ path, content, baseEtag: null }) })).json()) as { etag: string };

    it("keeps [[Archive/Launch]] pointing at the other note", async () => {
      const target = await put("Projects/Launch.md", "# Launch");
      await put("Archive/Launch.md", "# Launch (2025)");
      await put("Inbox/A.md", "New: [[Launch]] and [[Projects/Launch|the plan]]. Old: [[Archive/Launch]].");
      const res = await h.request("/notes/move", { method: "POST", body: json({ from: "Projects/Launch.md", to: "Projects/Go Live.md", baseEtag: target.etag }) });
      expect(await res.json()).toMatchObject({ rewrittenNotes: 1, rewrittenLinks: 1, skippedNotes: ["Inbox/A.md"], ambiguousLinks: [{ path: "Inbox/A.md", target: "launch" }] });
      expect(await readFile(join(h.home, "brain/Inbox/A.md"), "utf8"))
        .toBe("New: [[Launch]] and [[Projects/Go Live|the plan]]. Old: [[Archive/Launch]].");
    });
  });
});
