import { lstat, mkdir, readFile, readdir, symlink, writeFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrainEventSchema } from "@matrix-os/contracts/brain";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";
import * as trash from "../../../packages/gateway/src/trash.js";

const json = (body: unknown) => JSON.stringify(body);

it.each([
  ["primary", "Main computer"],
  ["studio-preview", "This computer"],
])("shows a display label for an unnamed %s runtime in status and privacy", async (slot, expected) => {
  const h = await createBrainHarness({ env: { MATRIX_COMPUTER_NAME: undefined, MATRIX_HANDLE: "studio-dev", MATRIX_RUNTIME_SLOT: slot } });
  try {
    for (const route of ["/status", "/privacy"]) {
      expect(await (await h.request(route)).json()).toMatchObject({ computerName: expected });
    }
  } finally {
    await h.close();
  }
});

describe("Brain vault routes", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { await h.close(); });

  async function create(path: string, content: string) {
    const res = await h.request("/notes", { method: "PUT", body: json({ path, content, baseEtag: null }) });
    expect(res.status).toBe(200);
    return (await res.json()) as { etag: string; created: boolean };
  }

  it("creates the vault lazily and saves a note to ~/brain as a Markdown file", async () => {
    const status = await (await h.request("/status")).json();
    expect(status).toMatchObject({ enabled: true, state: "ready", initialized: false, noteCount: 0, computerName: "Test Mac" });
    const saved = await create("Projects/Launch.md", "# Launch\n");
    expect(saved.created).toBe(true);
    expect(await readFile(join(h.home, "brain/Projects/Launch.md"), "utf8")).toBe("# Launch\n");
    expect((await readdir(join(h.home, "brain"))).sort()).toEqual(["Areas", "Daily", "Inbox", "People", "Projects", "Templates"]);
    const read = await (await h.request("/notes?path=Projects%2FLaunch.md")).json();
    expect(read).toMatchObject({ path: "Projects/Launch.md", content: "# Launch\n", etag: saved.etag });
    const after = await (await h.request("/status")).json();
    expect(after).toMatchObject({ initialized: true, noteCount: 3 }); // the note + two templates
  });

  it("answers 409 with the current note when baseEtag is stale, and never overwrites", async () => {
    const first = await create("Inbox/a.md", "one");
    const second = await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/a.md", content: "two", baseEtag: first.etag }) });
    expect(second.status).toBe(200);
    const stale = await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/a.md", content: "three", baseEtag: first.etag }) });
    expect(stale.status).toBe(409);
    const body = await stale.json();
    expect(body).toMatchObject({ code: "conflict", current: { content: "two" } });
    expect(JSON.stringify(body)).not.toContain(h.home);
    expect(await readFile(join(h.home, "brain/Inbox/a.md"), "utf8")).toBe("two");
    const duplicate = await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/a.md", content: "x", baseEtag: null }) });
    expect(duplicate.status).toBe(409);
  });

  it("rejects traversal, absolute, hidden, non-Markdown and symlinked paths", async () => {
    await create("Inbox/ok.md", "ok");
    for (const path of ["../escape.md", "/etc/passwd.md", "Inbox/../../x.md", ".hidden/x.md", "Inbox/x.txt", "Inbox\\x.md", "a//b.md"]) {
      const put = await h.request("/notes", { method: "PUT", body: json({ path, content: "x", baseEtag: null }) });
      expect(put.status, path).toBe(400);
      const get = await h.request(`/notes?path=${encodeURIComponent(path)}`);
      expect(get.status, path).toBe(400);
    }
    await mkdir(join(h.home, "outside"));
    await symlink(join(h.home, "outside"), join(h.home, "brain/Linked"));
    const viaLink = await h.request("/notes", { method: "PUT", body: json({ path: "Linked/x.md", content: "x", baseEtag: null }) });
    expect(viaLink.status).toBe(400);
    expect(await readdir(join(h.home, "outside"))).toEqual([]);
    await writeFile(join(h.home, "secret.md"), "secret");
    await symlink(join(h.home, "secret.md"), join(h.home, "brain/Inbox/link.md"));
    expect((await h.request("/notes?path=Inbox%2Flink.md")).status).toBe(400);
    const tree = await (await h.request("/vault/tree?dir=Inbox")).json();
    expect(tree.entries.map((entry: { name: string }) => entry.name)).toEqual(["ok.md"]);
  });

  it("refuses a foreign principal and the dev-default principal", async () => {
    expect((await h.request("/status", { as: "someone_else" })).status).toBe(403);
    // Without auth in a test runtime the request resolves to dev-default, which Brain refuses.
    expect((await h.request("/status", { as: null })).status).toBe(403);
  });

  it("answers 503 unavailable when the flag is off, before reading anything", async () => {
    h.flags.set(false);
    const res = await h.request("/status");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Brain request failed", code: "unavailable" });
  });

  it("limits bodies: an oversized PUT gets 413 and a DELETE still passes bodyLimit", async () => {
    const huge = "x".repeat(1_200_000);
    const res = await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/big.md", content: huge, baseEtag: null }) });
    expect(res.status).toBe(413);
    await create("Inbox/gone.md", "bye");
    const del = await h.request("/notes?path=Inbox%2Fgone.md", { method: "DELETE" });
    expect(del.status).toBe(200);
    const bigDelete = await h.request("/notes?path=Inbox%2Fgone.md", { method: "DELETE", body: "x".repeat(4096) });
    expect(bigDelete.status).toBe(413);
  });

  it("deletes to ~/.trash and restores with the undo token", async () => {
    await create("Inbox/undo.md", "keep me");
    const deleted = await (await h.request("/notes?path=Inbox%2Fundo.md", { method: "DELETE" })).json();
    expect(deleted).toMatchObject({ path: "Inbox/undo.md" });
    expect(Date.parse(deleted.undoUntil) - Date.now()).toBeGreaterThan(3_000);
    await expect(lstat(join(h.home, "brain/Inbox/undo.md"))).rejects.toThrow();
    const restored = await h.request("/notes/restore", { method: "POST", body: json({ trashPath: deleted.trashPath, entryId: deleted.entryId }) });
    expect(restored.status).toBe(200);
    expect(await readFile(join(h.home, "brain/Inbox/undo.md"), "utf8")).toBe("keep me");
  });

  it("reports a retryable Trash failure and restores with the same token on retry", async () => {
    await create("Inbox/undo.md", "keep me");
    const deleted = await (await h.request("/notes?path=Inbox%2Fundo.md", { method: "DELETE" })).json();
    const restore = () => h.request("/notes/restore", {
      method: "POST", body: json({ trashPath: deleted.trashPath, entryId: deleted.entryId }),
    });
    const helper = vi.spyOn(trash, "trashRestore").mockResolvedValueOnce({ ok: false, status: 503, error: "Trash is unavailable" });
    try {
      const busy = await restore();
      expect(busy.status).toBe(503);
      expect(await busy.json()).toMatchObject({ code: "unavailable" });
      expect((await restore()).status).toBe(200);
      expect(await readFile(join(h.home, "brain/Inbox/undo.md"), "utf8")).toBe("keep me");
    } finally {
      helper.mockRestore();
    }
  });

  it("pages the tree at most 500 entries with folders first and per-folder note counts", async () => {
    await create("Inbox/a.md", "a");
    for (let i = 0; i < 520; i++) await writeFile(join(h.home, "brain/Areas", `n${String(i).padStart(3, "0")}.md`), "x");
    const root = await (await h.request("/vault/tree")).json();
    expect(root.entries.find((entry: { name: string }) => entry.name === "Areas")).toMatchObject({ kind: "folder", noteCount: 520 });
    const first = await (await h.request("/vault/tree?dir=Areas")).json();
    expect(first.entries).toHaveLength(500);
    const second = await (await h.request(`/vault/tree?dir=Areas&cursor=${first.nextCursor}`)).json();
    expect(second.entries).toHaveLength(20);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.entries, ...second.entries].map((entry: { path: string }) => entry.path)).size).toBe(520);
  });

  it("streams note changes in order and resumes from a cursor", async () => {
    await create("Inbox/one.md", "1");
    await create("Inbox/two.md", "2");
    const rows = await h.db.selectFrom("brain_events").selectAll().where("owner_id", "=", OWNER).orderBy("seq").execute();
    expect(rows.map((row) => (row.payload as { path: string }).path)).toEqual(["Inbox/one.md", "Inbox/two.md"]);
    const res = await h.request(`/events?after=${rows[0]!.seq}`);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("Inbox/two.md")) text += (await reader.read()).value ?? "";
    const frame = text.split("\n\n").find((chunk) => chunk.startsWith("event: brain"))!;
    const event = BrainEventSchema.parse(JSON.parse(frame.split("data: ")[1]!));
    expect(event).toMatchObject({ type: "brain.note.changed", payload: { path: "Inbox/two.md", change: "created" } });
    await reader.cancel();
  });

  it("removes stray save temps older than 10 minutes at boot, skipping symlinks", async () => {
    await create("Inbox/a.md", "a");
    const stale = join(h.home, "brain/Inbox/.a.md.tmp-123e4567-e89b-42d3-a456-426614174000");
    const fresh = join(h.home, "brain/Inbox/.a.md.tmp-223e4567-e89b-42d3-a456-426614174000");
    await writeFile(stale, "half");
    await writeFile(fresh, "half");
    const old = new Date(Date.now() - 20 * 60_000);
    await utimes(stale, old, old);
    await symlink(join(h.home, "secret"), join(h.home, "brain/Inbox/.b.md.tmp-323e4567-e89b-42d3-a456-426614174000"));
    expect(await h.brain.runtime!.vault.sweepTemps()).toBe(1);
    expect((await readdir(join(h.home, "brain/Inbox"))).sort()).toEqual([
      ".a.md.tmp-223e4567-e89b-42d3-a456-426614174000", ".b.md.tmp-323e4567-e89b-42d3-a456-426614174000", "a.md",
    ]);
  });
});

describe("Brain startup failure", () => {
  it("keeps the gateway up and answers 503 unavailable when the database is missing", async () => {
    const h = await createBrainHarness({ db: "none" });
    try {
      const status = await h.request("/status");
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({ state: "unavailable" });
      const tree = await h.request("/vault/tree");
      expect(tree.status).toBe(503);
      expect(await tree.json()).toEqual({ error: "Brain request failed", code: "unavailable" });
    } finally {
      await h.close();
    }
  });
});

describe("Brain periodic temp sweep", () => {
  it("removes a temp that was too young at boot once it ages, and clears its timer on shutdown", async () => {
    const { vi } = await import("vitest");
    const { utimes: setTimes, writeFile: write, readdir: list, mkdir: makeDir } = await import("node:fs/promises");
    const { BRAIN_TEMP_SWEEP_INTERVAL_MS } = await import("../../../packages/gateway/src/startup/brain.js");
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const home = await mkdtemp(join(tmpdir(), "brain-sweep-"));
    await makeDir(join(home, "brain/Inbox"), { recursive: true });
    const temp = join(home, "brain/Inbox/.a.md.tmp-423e4567-e89b-42d3-a456-426614174000");
    await write(temp, "half");
    const twoMinutesAgo = new Date(Date.now() - 2 * 60_000);
    await setTimes(temp, twoMinutesAgo, twoMinutesAgo);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { startBrain } = await import("../../../packages/gateway/src/startup/brain.js");
    const { Hono } = await import("hono");
    const { createBrainDb } = await import("./brain-test-support.js");
    const store = await createBrainDb();
    const brain = await startBrain({ app: new Hono(), homePath: home, db: store.db, ownerIds: ["user_owner"], flags: { isEnabled: async () => true }, env: {} });
    try {
      expect(await list(join(home, "brain/Inbox"))).toContain(".a.md.tmp-423e4567-e89b-42d3-a456-426614174000");
      const old = new Date(Date.now() - 11 * 60_000);
      await setTimes(temp, old, old);
      vi.advanceTimersByTime(BRAIN_TEMP_SWEEP_INTERVAL_MS);
      vi.useRealTimers();
      const deadline = Date.now() + 2_000;
      while ((await list(join(home, "brain/Inbox"))).length > 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));
      expect(await list(join(home, "brain/Inbox"))).toEqual([]);
    } finally {
      vi.useRealTimers();
      await brain.close();
      await store.destroy();
    }
  });
});
