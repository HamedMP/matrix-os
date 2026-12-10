import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrainCaptureSchema, BrainDailyResponseSchema } from "@matrix-os/contracts/brain";
import { appendCapture, removeCapture } from "../../../packages/gateway/src/brain/capture-service.js";
import { detectCapture } from "../../../packages/gateway/src/brain/detect.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Brain capture and daily notes", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { await h.close(); });

  const capture = async (body: Record<string, unknown>) => h.request("/captures", { method: "POST", body: json({ localDate: "2026-12-08", localTime: "09:15", ...body }) });

  it("appends a capture to today's daily note exactly once, even when replayed", async () => {
    const id = randomUUID();
    const first = BrainCaptureSchema.parse(await (await capture({ clientCaptureId: id, text: "Call the dentist #health" })).json());
    expect(first).toMatchObject({ targetPath: "Daily/2026-12-08.md", status: "saved", replayed: false });
    const replay = BrainCaptureSchema.parse(await (await capture({ clientCaptureId: id, text: "Call the dentist #health" })).json());
    expect(replay).toMatchObject({ id: first.id, replayed: true });
    const note = await readFile(join(h.home, "brain/Daily/2026-12-08.md"), "utf8");
    expect(note.match(/Call the dentist/g)).toHaveLength(1);
    expect(note).toContain("# 2026-12-08");
    expect(note).toMatch(/## Captured today\n- 09:15 Call the dentist #health <!-- capture:/);
    const daily = BrainDailyResponseSchema.parse(await (await h.request("/daily/2026-12-08")).json());
    expect(daily.captured.map((entry) => entry.text)).toEqual(["Call the dentist #health"]);
    expect(daily.unavailablePanels).toEqual(["calendar", "tasks", "brief"]);
  });

  it("undoes a capture within the window and keeps the person's own text", async () => {
    await mkdir(join(h.home, "brain/Daily"), { recursive: true });
    await writeFile(join(h.home, "brain/Daily/2026-12-08.md"), "# 2026-12-08\n\nMy own line.\n\n## Captured today\n");
    await h.request("/notes?path=Daily%2F2026-12-08.md"); // ensure the vault exists
    const text = Array.from({ length: 256 }, (_, line) => `task ${line}`).join("\r\n");
    const saved = BrainCaptureSchema.parse(await (await capture({ clientCaptureId: randomUUID(), text })).json());
    const undo = await h.request(`/captures/${saved.id}/undo`, { method: "POST" });
    expect(await undo.json()).toMatchObject({ status: "undone" });
    const note = await readFile(join(h.home, "brain/Daily/2026-12-08.md"), "utf8");
    expect(note).toContain("My own line.");
    expect(note).not.toContain("task ");
  });

  it("preserves an edited capture when the owner asks to undo it", async () => {
    const saved = BrainCaptureSchema.parse(await (await capture({ clientCaptureId: randomUUID(), text: "first line\nsecond line" })).json());
    const path = join(h.home, "brain", saved.targetPath);
    const edited = (await readFile(path, "utf8")).replace("  second line", "  my own words");
    await writeFile(path, edited);
    const undo = await h.request(`/captures/${saved.id}/undo`, { method: "POST" });
    expect(undo.status).toBe(409);
    expect(await readFile(path, "utf8")).toBe(edited);
  });

  it("can retry Undo when the capture file returns to its original path", async () => {
    const saved = BrainCaptureSchema.parse(await (await capture({ clientCaptureId: randomUUID(), text: "call the clinic" })).json());
    const original = join(h.home, "brain", saved.targetPath);
    const moved = join(h.home, "brain", "Daily", "Moved.md");
    const content = await readFile(original, "utf8");
    await rename(original, moved);

    const undo = () => h.request(`/captures/${saved.id}/undo`, { method: "POST" });
    expect((await undo()).status).toBe(409);
    expect(await readFile(moved, "utf8")).toBe(content);

    await rename(moved, original);
    const restored = await undo();
    expect(restored.status).toBe(200);
    expect(BrainCaptureSchema.parse(await restored.json()).status).toBe("undone");
    expect(await readFile(original, "utf8")).not.toContain("call the clinic");
    expect(BrainCaptureSchema.parse(await (await undo()).json())).toMatchObject({ status: "undone", replayed: true });
  });

  it("captures into a named note and rejects oversized or malformed input", async () => {
    const res = await capture({ clientCaptureId: randomUUID(), text: "idea", target: { kind: "note", path: "Inbox/Ideas.md" } });
    expect(await res.json()).toMatchObject({ targetPath: "Inbox/Ideas.md" });
    expect(await readFile(join(h.home, "brain/Inbox/Ideas.md"), "utf8")).toContain("idea");
    expect((await capture({ clientCaptureId: "not-a-uuid", text: "x" })).status).toBe(400);
    expect((await capture({ clientCaptureId: randomUUID(), text: "x".repeat(9000) })).status).toBe(400);
    expect((await capture({ clientCaptureId: randomUUID(), text: "x", target: { kind: "note", path: "../x.md" } })).status).toBe(400);
  });

  it("rate-limits captures per owner and answers capacity", async () => {
    const results: number[] = [];
    let limited: Response | null = null;
    for (let i = 0; i < 200 && !limited; i++) {
      const res = await capture({ clientCaptureId: randomUUID(), text: `n${i}`, target: { kind: "note", path: "Inbox/Burst.md" } });
      results.push(res.status);
      if (res.status === 429) limited = res;
    }
    expect(results.filter((status) => status === 200).length).toBeGreaterThanOrEqual(120);
    expect(await limited!.json()).toEqual({ error: "Brain request failed", code: "capacity" });
    // A refused capture leaves no row behind, so a later retry with the same id still lands once.
    expect(await (h.brain.runtime!.capture.captures.count(OWNER))).toBe(results.filter((status) => status === 200).length);
  }, 60_000);

  it("opens the daily note from the template once", async () => {
    await h.request("/notes", { method: "PUT", body: json({ path: "Templates/Daily.md", content: "# {{date}}\nPlan:\n", baseEtag: null }) }).then(async (res) => {
      if (res.status === 409) {
        const current = (await res.json()).current;
        await h.request("/notes", { method: "PUT", body: json({ path: "Templates/Daily.md", content: "# {{date}}\nPlan:\n", baseEtag: current.etag }) });
      }
    });
    const opened = BrainDailyResponseSchema.parse(await (await h.request("/daily/2026-12-09", { method: "POST" })).json());
    expect(opened.note?.content).toBe("# 2026-12-09\nPlan:\n");
    const again = BrainDailyResponseSchema.parse(await (await h.request("/daily/2026-12-09", { method: "POST" })).json());
    expect(again.note?.etag).toBe(opened.note?.etag);
    expect((await h.request("/daily/2026-13-01")).status).toBe(400);
    expect(OWNER).toBeTruthy();
  });
});

describe("Brain rate limiter", () => {
  it("allows the per-minute budget, refills over time and caps its keys", async () => {
    const { BrainRateLimiter } = await import("../../../packages/gateway/src/brain/rate-limit.js");
    let now = 0;
    const limiter = new BrainRateLimiter(120, 3, () => now);
    let allowed = 0;
    for (let i = 0; i < 130; i++) if (limiter.take("a")) allowed++;
    expect(allowed).toBe(120);
    now += 1_000;
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(false);
    for (const key of ["b", "c", "d", "e"]) limiter.take(key);
    expect(limiter.size).toBe(3);
  });
});

describe("capture text helpers", () => {
  it("inserts under Captured today before the next section and removes by marker only", () => {
    const base = "# Day\n\n## Captured today\n- 08:00 earlier <!-- capture:a -->\n\n## Later\ntext\n";
    const appended = appendCapture(base, "b", "09:00", "new");
    expect(appended).toBe("# Day\n\n## Captured today\n- 08:00 earlier <!-- capture:a -->\n- 09:00 new <!-- capture:b -->\n\n## Later\ntext\n");
    expect(appendCapture(appended, "b", "09:00", "new")).toBe(appended);
    expect(removeCapture(appended, "b").content).toBe(base);
  });

  it("detects tags, dates and known people without a model", () => {
    const result = detectCapture("Lunch with Sara Kim tomorrow #food, then @Tom on friday and 2026-12-24", "2026-12-08", ["Sara Kim"]);
    expect(result.tags).toEqual(["food"]);
    expect(result.people).toEqual(expect.arrayContaining(["Sara Kim", "Tom"]));
    expect(result.dates).toEqual(expect.arrayContaining([{ text: "tomorrow", date: "2026-12-09" }, { text: "friday", date: "2026-12-11" }, { text: "2026-12-24", date: "2026-12-24" }]));
    expect(result.suggestedTarget).toEqual({ kind: "note", path: "People/Sara Kim.md" });
    expect(detectCapture("plain", "2026-12-08", []).suggestedTarget).toEqual({ kind: "daily" });
  });
});

describe("Capture into Todo (A-6)", () => {
  it("adds one task per capture (replay-safe) with a detected due date, and logs it in today's note", async () => {
    const { sql } = await import("kysely");
    const h = await createBrainHarness();
    try {
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS todo`).execute(h.db);
      await sql.raw(`CREATE TABLE todo.tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, text text, notes text, due timestamptz, priority text, project text, category text, status text, done boolean, recur text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`).execute(h.db);
      const body = { clientCaptureId: randomUUID(), text: "Call the dentist tomorrow", target: { kind: "todo" }, localDate: "2026-12-08", localTime: "08:00" };
      const first = await h.request("/captures", { method: "POST", body: json(body) });
      expect(first.status).toBe(200);
      await h.request("/captures", { method: "POST", body: json(body) });
      const tasks = await sql<{ title: string; status: string; due: Date }>`SELECT title, status, due FROM todo.tasks`.execute(h.db);
      expect(tasks.rows).toHaveLength(1);
      expect(tasks.rows[0]).toMatchObject({ title: "Call the dentist tomorrow", status: "open" });
      expect(new Date(tasks.rows[0]!.due).toISOString().slice(0, 10)).toBe("2026-12-09");
      expect(await readFile(join(h.home, "brain/Daily/2026-12-08.md"), "utf8")).toContain("- 08:00 ☐ Call the dentist tomorrow");
    } finally {
      await h.close();
    }
  });

  it("refuses a Todo capture when Todo has no table yet, leaving no capture behind", async () => {
    const h = await createBrainHarness();
    try {
      const res = await h.request("/captures", { method: "POST", body: json({ clientCaptureId: randomUUID(), text: "x", target: { kind: "todo" }, localDate: "2026-12-08" }) });
      expect(res.status).toBe(503);
      expect(await h.brain.runtime!.capture.captures.count(OWNER)).toBe(0);
    } finally {
      await h.close();
    }
  });
});

describe("Capture into Todo with source columns (7C-L4)", () => {
  it("links the task back through source columns, with no marker in the notes", async () => {
    const { sql } = await import("kysely");
    const h = await createBrainHarness();
    try {
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS todo`).execute(h.db);
      await sql.raw(`CREATE TABLE todo.tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, notes text, due timestamptz, priority text, status text, source_kind text, source_ref text, linked_note_path text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`).execute(h.db);
      const body = { clientCaptureId: randomUUID(), text: "Buy plants\nfor the balcony", target: { kind: "todo" }, localDate: "2026-12-08", localTime: "08:00" };
      await h.request("/captures", { method: "POST", body: json(body) });
      await h.request("/captures", { method: "POST", body: json(body) });
      const rows = await sql<{ title: string; notes: string; source_kind: string; source_ref: string; linked_note_path: string }>`SELECT title, notes, source_kind, source_ref, linked_note_path FROM todo.tasks`.execute(h.db);
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0]).toMatchObject({ title: "Buy plants", notes: "for the balcony", source_kind: "brain_capture", linked_note_path: "Daily/2026-12-08.md" });
      expect(rows.rows[0]!.notes).not.toContain("brain-capture:");
    } finally {
      await h.close();
    }
  });
});
