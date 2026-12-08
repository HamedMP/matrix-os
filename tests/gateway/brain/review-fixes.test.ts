import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveCitations } from "../../../packages/gateway/src/brain/ask/citations.js";
import { rewriteLinks } from "../../../packages/gateway/src/brain/indexer/markdown.js";
import { removeCapture } from "../../../packages/gateway/src/brain/capture-service.js";
import { VaultService } from "../../../packages/gateway/src/brain/vault-service.js";
import { BrainEventBus } from "../../../packages/gateway/src/brain/events.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, createBrainHarness, OWNER } from "./brain-test-support.js";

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

describe("Greptile #4164 fixes", () => {
  it("saves a note whose name is 250 bytes (the temp name is name-independent)", async () => {
    const h = await createBrainHarness();
    try {
      const name = `${"n".repeat(247)}.md`;
      const res = await h.request("/notes", { method: "PUT", body: json({ path: `Inbox/${name}`, content: "long", baseEtag: null }) });
      expect(res.status).toBe(200);
      expect((await readdir(join(h.home, "brain/Inbox"))).filter((entry) => entry.includes(".tmp"))).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("refuses a Files undo token on the Brain restore route without moving the file", async () => {
    const h = await createBrainHarness();
    try {
      await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/A.md", content: "a", baseEtag: null }) });
      const { fileDelete } = await import("../../../packages/gateway/src/trash.js");
      await writeFile(join(h.home, "outside.txt"), "not brain");
      const other = await fileDelete(h.home, "outside.txt", { withUndo: true });
      const res = await h.request("/notes/restore", { method: "POST", body: json({ trashPath: other.trashPath, entryId: other.entryId }) });
      expect(res.status).toBe(400);
      await expect(lstat(join(h.home, "outside.txt"))).rejects.toThrow();
    } finally {
      await h.close();
    }
  });

  it("never sweeps through a symlinked ~/brain", async () => {
    const home = await mkdtemp(join(tmpdir(), "brain-sweep-link-"));
    const elsewhere = join(home, "elsewhere");
    await mkdir(elsewhere);
    const temp = join(elsewhere, ".123e4567-e89b-42d3-a456-426614174000.tmp");
    await writeFile(temp, "x");
    const old = new Date(Date.now() - 60 * 60_000);
    await utimes(temp, old, old);
    await symlink(elsewhere, join(home, "brain"));
    expect(await new VaultService({ homePath: home }).sweepTemps()).toBe(0);
    expect(await readdir(elsewhere)).toEqual([".123e4567-e89b-42d3-a456-426614174000.tmp"]);
  });

  it("publishes concurrent appends in sequence order with no gaps", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const bus = new BrainEventBus({ db: store.db, timers: false });
      const seen: string[] = [];
      await bus.subscribe(OWNER, undefined, { event: (event) => { seen.push(event.seq); return true; }, heartbeat: () => true, resyncRequired: () => undefined, shutdown: () => undefined });
      await Promise.all(Array.from({ length: 20 }, (_, i) => bus.append(OWNER, { type: "brain.note.changed", payload: { path: `Inbox/n${i}.md`, change: "created", etag: null } })));
      const numbers = seen.map(Number);
      expect(numbers).toHaveLength(20);
      expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
      expect(numbers.at(-1)! - numbers[0]!).toBe(19);
      bus.close();
    } finally {
      await store.destroy();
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

  it("stops removing missing notes between batches once paused", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const { VaultIndex } = await import("../../../packages/gateway/src/brain/indexer/vault-index.js");
      const index = new VaultIndex(store.db, OWNER);
      // Seeded in one statement: one-by-one upserts take the per-vault admission lock and are slow.
      const sourceId = await index.sourceId();
      const { sql } = await import("kysely");
      await sql`INSERT INTO brain_items (source_id, scope_id, external_id, kind, path, title, body, occurred_at, content_hash)
        SELECT ${sourceId}, ${OWNER}, 'Inbox/n' || i || '.md', 'note', 'Inbox/n' || i || '.md', 'n' || i, 'x', now(), 'e' || i
        FROM generate_series(0, 1499) AS i`.execute(store.db);
      // Paused after the first batch began: the first 1,000 are removed, the rest wait for resume.
      const removed = await index.removeNotes(Array.from({ length: 1_500 }, (_, i) => `Inbox/n${i}.md`), () => true);
      expect(removed).toBe(1_000);
    } finally {
      await store.destroy();
    }
  });
});

describe("Product events (X-5)", () => {
  it("sends capture, Ask and onboarding events with enums, counts and booleans only", async () => {
    const events: Array<{ event: string; props: Record<string, string | number | boolean> }> = [];
    const h = await createBrainHarness({ answer: null, analytics: (event, props) => { events.push({ event, props }); } });
    try {
      const body = { clientCaptureId: randomUUID(), text: "secret plans for Mia", localDate: "2026-12-08", localTime: "09:00" };
      await h.request("/captures", { method: "POST", body: json(body) });
      await h.request("/captures", { method: "POST", body: json(body) });
      await h.request("/ask", { method: "POST", body: json({ question: "what are my plans?" }) });
      const started = (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
      await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, stage: "life" }) });
      expect(events.map((e) => e.event)).toEqual(["brain_capture_saved", "brain_ask_answered", "brain_onboarding_stage"]);
      expect(events[0]!.props).toEqual({ channel: "overlay", target: "daily" });
      expect(events[1]!.props).toMatchObject({ grounded: false });
      expect(events[2]!.props).toEqual({ stage: "life", noted: 0 });
      const serialized = JSON.stringify(events);
      expect(serialized).not.toMatch(/Mia|secret|plans|Daily\/|[0-9a-f]{8}-[0-9a-f]{4}/);
    } finally {
      await h.close();
    }
  });

  it("keeps working when the analytics sink throws", async () => {
    const h = await createBrainHarness({ analytics: () => { throw new Error("sink down"); } });
    try {
      const res = await h.request("/captures", { method: "POST", body: json({ clientCaptureId: randomUUID(), text: "fine", localDate: "2026-12-08" }) });
      expect(res.status).toBe(200);
    } finally {
      await h.close();
    }
  });
});
