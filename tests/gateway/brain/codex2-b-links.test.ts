import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrainGraphSchema } from "@matrix-os/contracts/brain";
import { linkTargetsFor, normalizeTarget, parseNote } from "../../../packages/gateway/src/brain/indexer/markdown.js";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Codex round 2: a qualified wiki link names one note (P1-5)", () => {
  it("keeps the folder of a qualified target and treats a bare one as a name", () => {
    expect(normalizeTarget("Projects/Launch.md|the plan")).toBe("projects/launch");
    expect(normalizeTarget("/Projects/Launch#goals")).toBe("projects/launch");
    expect(normalizeTarget("Launch|the launch")).toBe("launch");
    expect(parseNote("Inbox/A.md", "[[Projects/Launch]] [[Launch]] [[projects/launch.md|again]]").links).toEqual(["projects/launch", "launch"]);
  });

  it("resolves a note by its path, its file name and its title, never by a title that looks like a path", () => {
    expect(linkTargetsFor("Projects/Launch.md", "Go live")).toEqual(["projects/launch", "launch", "go live"]);
    expect(linkTargetsFor("Launch.md", "Launch")).toEqual(["./launch", "launch"]);
    expect(linkTargetsFor("Notes/X.md", "Projects/Launch")).toEqual(["notes/x", "x"]);
  });

  describe("through the index", () => {
    let h: BrainHarness;
    beforeEach(async () => {
      h = await createBrainHarness();
      await put("Projects/Launch.md", "# Launch\nThe launch plan.");
      await put("Archive/Launch.md", "# Launch\nThe launch of 2025.");
      await put("Inbox/A.md", "# A\nSee [[Projects/Launch]] for the launch.");
    });
    afterEach(async () => { await h.close(); });
    const put = (path: string, content: string) => h.request("/notes", { method: "PUT", body: json({ path, content, baseEtag: null }) });
    const linked = async (path: string) =>
      ((await (await h.request(`/notes/backlinks?path=${encodeURIComponent(path)}`)).json()) as { linked: Array<{ path: string; mentions: number }> }).linked;

    it("Graph draws the edge to the named note only", async () => {
      const graph = BrainGraphSchema.parse(await (await h.request("/graph?orphans=false")).json());
      const paths = new Map(graph.nodes.map((node) => [node.id, node.path]));
      expect(graph.edges.map((edge) => `${paths.get(edge.source)} > ${paths.get(edge.target)}`)).toEqual(["Inbox/A.md > Projects/Launch.md"]);
      expect([...paths.values()].sort()).toEqual(["Inbox/A.md", "Projects/Launch.md"]);
    });

    it("Backlinks lists the link under the named note only", async () => {
      expect(await linked("Projects/Launch.md")).toEqual([expect.objectContaining({ path: "Inbox/A.md", mentions: 1 })]);
      expect(await linked("Archive/Launch.md")).toEqual([]);
    });

    it("note-scoped Ask reads the named note, not its namesake", async () => {
      const outgoing = await h.request("/ask/sources", { method: "POST", body: json({ question: "launch", scope: { kind: "note", path: "Inbox/A.md" } }) });
      const fromA = (await outgoing.json()) as { sources: Array<{ path: string }> };
      expect(fromA.sources.map((source) => source.path).sort()).toEqual(["Inbox/A.md", "Projects/Launch.md"]);
      const incoming = await h.request("/ask/sources", { method: "POST", body: json({ question: "launch", scope: { kind: "note", path: "Archive/Launch.md" } }) });
      const fromArchive = (await incoming.json()) as { sources: Array<{ path: string }> };
      expect(fromArchive.sources.map((source) => source.path)).toEqual(["Archive/Launch.md"]);
    });

    it("a bare link still reaches every note of that name", async () => {
      await put("Inbox/B.md", "# B\nSee [[Launch]].");
      expect((await linked("Projects/Launch.md")).map((entry) => entry.path).sort()).toEqual(["Inbox/A.md", "Inbox/B.md"]);
      expect((await linked("Archive/Launch.md")).map((entry) => entry.path)).toEqual(["Inbox/B.md"]);
    });

    it("rename follows the qualified link and leaves the namesake's links alone", async () => {
      await put("Inbox/C.md", "# C\nOld: [[Archive/Launch]].");
      const target = (await (await h.request("/notes?path=Projects%2FLaunch.md")).json()) as { etag: string };
      const res = await h.request("/notes/move", { method: "POST", body: json({ from: "Projects/Launch.md", to: "Projects/Go Live.md", baseEtag: target.etag }) });
      expect(await res.json()).toMatchObject({ rewrittenNotes: 1, rewrittenLinks: 1, skippedNotes: [] });
      expect(await linked("Projects/Go Live.md")).toEqual([expect.objectContaining({ path: "Inbox/A.md" })]);
      expect((await linked("Archive/Launch.md")).map((entry) => entry.path)).toEqual(["Inbox/C.md"]);
    });
  });
});
