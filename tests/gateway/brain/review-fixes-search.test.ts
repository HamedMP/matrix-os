import { randomUUID } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveCitations } from "../../../packages/gateway/src/brain/ask/citations.js";
import { rewriteLinks } from "../../../packages/gateway/src/brain/indexer/markdown.js";
import { removeCapture } from "../../../packages/gateway/src/brain/capture-service.js";
import { createBrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Greptile #4165 fixes", () => {
  it("removes citation markers of any length outside the sources", () => {
    expect(resolveCitations("A [1] and [1000] and [2, 12345].", 2)).toEqual({ text: "A [1] and and [2].", cited: [1, 2], removed: 2 });
  });

  it("rewrites links in prose only, leaving code and frontmatter as written", () => {
    const content = "---\nsee: \"[[Old]]\"\n---\nGo to [[Old]].\n\n```\n[[Old]] example\n```\nAnd `[[Old]]` inline.";
    expect(rewriteLinks(content, "Old", "New")).toEqual({
      content: "---\nsee: \"[[Old]]\"\n---\nGo to [[New]].\n\n```\n[[Old]] example\n```\nAnd `[[Old]]` inline.", rewritten: 1,
    });
  });

  it("refuses to remove a capture whose bullet the person edited", () => {
    const edited = "# Day\nMy paragraph.\nfixed the bullet <!-- capture:abc -->\n";
    expect(removeCapture(edited, "abc")).toEqual({ content: edited, removed: false });
    const intact = "# Day\n- 09:00 line one\n  line two <!-- capture:abc -->\nafter";
    expect(removeCapture(intact, "abc")).toEqual({ content: "# Day\nafter", removed: true });
  });

  it("answers 409 to undo after the bullet was edited, and 413 when a capture would overflow the note", async () => {
    const h = await createBrainHarness();
    try {
      const saved = await (await h.request("/captures", { method: "POST", body: json({ clientCaptureId: randomUUID(), text: "keep", localDate: "2026-12-08", localTime: "09:00" }) })).json();
      const path = join(h.home, "brain/Daily/2026-12-08.md");
      await writeFile(path, (await readFile(path, "utf8")).replace("- 09:00 keep", "I rewrote this: keep"));
      expect((await h.request(`/captures/${saved.id}/undo`, { method: "POST" })).status).toBe(409);
      expect(await readFile(path, "utf8")).toContain("I rewrote this");
      const big = await (await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Big.md", content: "x".repeat(1024 * 1024 - 10), baseEtag: null }) })).json();
      expect(big.etag).toBeTruthy();
      const overflow = await h.request("/captures", { method: "POST", body: json({ clientCaptureId: randomUUID(), text: "one more line", target: { kind: "note", path: "Inbox/Big.md" }, localDate: "2026-12-08" }) });
      expect(overflow.status).toBe(413);
      expect((await lstat(join(h.home, "brain/Inbox/Big.md"))).size).toBe(1024 * 1024 - 10);
    } finally {
      await h.close();
    }
  });

  it("rewrites self-links when a note is renamed", async () => {
    const h = await createBrainHarness();
    try {
      const saved = await (await h.request("/notes", { method: "PUT", body: json({ path: "Projects/Old.md", content: "# Launch\nBack to [[Old]].", baseEtag: null }) })).json();
      const moved = await (await h.request("/notes/move", { method: "POST", body: json({ from: "Projects/Old.md", to: "Projects/New.md", baseEtag: saved.etag }) })).json();
      expect(moved).toMatchObject({ rewrittenNotes: 1, rewrittenLinks: 1 });
      expect(await readFile(join(h.home, "brain/Projects/New.md"), "utf8")).toBe("# Launch\nBack to [[New]].");
    } finally {
      await h.close();
    }
  });

  it("does not index saves while the ingest kill switch is on", async () => {
    const h = await createBrainHarness({ env: { MATRIX_BRAIN_INGEST_KILL: "1" } });
    try {
      await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/K.md", content: "wombat", baseEtag: null }) });
      expect((await (await h.request("/search?q=wombat")).json()).groups).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("Greptile #4165 second review", () => {
  it("never re-appends a capture that was undone while a replay was in flight", async () => {
    const h = await createBrainHarness();
    try {
      const body = { clientCaptureId: randomUUID(), text: "only once", localDate: "2026-12-08", localTime: "09:00" };
      const saved = await (await h.request("/captures", { method: "POST", body: json(body) })).json();
      await h.db.updateTable("brain_captures").set({ status: "pending" }).where("id", "=", saved.id).execute();
      const [replay, undo] = await Promise.all([
        h.request("/captures", { method: "POST", body: json(body) }),
        h.request(`/captures/${saved.id}/undo`, { method: "POST" }),
      ]);
      expect(replay.status).toBe(200);
      expect(undo.status).toBe(200);
      const content = await readFile(join(h.home, "brain/Daily/2026-12-08.md"), "utf8");
      const row = await h.db.selectFrom("brain_captures").select("status").where("id", "=", saved.id).executeTakeFirstOrThrow();
      // Whatever order they ran in, the note agrees with the row: undone means the text is gone.
      expect(row.status).toBe("undone");
      expect(content).not.toContain("only once");
    } finally {
      await h.close();
    }
  });
});
